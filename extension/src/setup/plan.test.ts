import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SetupDone } from '../backend/api';
import type { AccessV2 } from '../model/schemas';
import { nextStep, staleOAuthClient, type SetupFacts } from './plan';
import { findCreated, newSession, type SetupSession } from './session';

const access = (over: Partial<AccessV2> = {}): AccessV2 =>
    ({ schema: 2, revision: 1, groups: { users: { groupId: 10, createdBySetup: true }, admins: { groupId: 11, createdBySetup: true } }, machineClients: [], ...over }) as AccessV2;

const facts = (over: Partial<SetupFacts> = {}): SetupFacts => ({
    operator: { operator: true, superAdmin: true, missing: [] },
    categories: { settings: true, access: true, encryptionSettings: true, passwordStore: true },
    publicKey: true,
    access: access(),
    existingGroupIds: [10, 11],
    groupRightsOk: true,
    existingPersonIds: [20],
    settings: { oauthClientId: 'old-client' },
    ...over,
});

const session = (over: Partial<SetupSession> = {}): SetupSession => ({ ...newSession(), backendUrl: 'https://b.example.church.tools', ...over });
const setupDone = { instanceUrl: 'https://your.church.tools', oauthClientId: 'new', version: '1.0', tests: [], cleanupToken: 't' } as unknown as SetupDone;
const full = (over: Partial<SetupSession> = {}): SetupSession =>
    session({ oauth: { identifier: 'new', secret: 's' }, password: 'p', ...over });
const withService = access({ serviceUser: { personId: 20, createdBySetup: true } });

describe('nextStep', () => {
    it('fresh instance starts at requirements', () => {
        const fresh = facts({
            operator: { operator: false, superAdmin: false, missing: ['view'] },
            categories: { settings: false, access: false, encryptionSettings: false, passwordStore: false },
            publicKey: false,
            access: null,
            existingGroupIds: [],
            existingPersonIds: [],
            settings: null,
        });
        expect(nextStep(fresh, newSession())).toBe('requirements');
    });

    it('a non-operator stays at requirements', () => {
        expect(nextStep(facts({ operator: { operator: false, superAdmin: true, missing: ['create custom category'] } }), full())).toBe('requirements');
    });

    it('an operator without a backend url goes to backend', () => {
        expect(nextStep(facts(), newSession())).toBe('backend');
    });

    it('missing categories lead to categories; existing ones skip to key', () => {
        const some = facts({ categories: { settings: true, access: false, encryptionSettings: true, passwordStore: true }, publicKey: false });
        expect(nextStep(some, session())).toBe('categories');
        expect(nextStep(facts({ categories: { settings: true, access: true, encryptionSettings: true, passwordStore: true }, publicKey: false, access: null }), session())).toBe('key');
    });

    it('an existing publicKey skips key', () => {
        expect(nextStep(facts({ access: null }), session())).toBe('groups');
    });

    it('after reload with groups stored the next step is serviceUser', () => {
        expect(nextStep(facts(), session())).toBe('serviceUser');
    });

    it('a stored group that is gone is created again', () => {
        // Ruling W19: stored groups whose rights didn't read back are granted again (the groups page reuses them).
        expect(nextStep(facts({ groupRightsOk: false }), full())).toBe('groups');
        expect(nextStep(facts({ existingGroupIds: [10] }), full())).toBe('groups');
        expect(nextStep(facts({ existingGroupIds: [11] }), full())).toBe('groups');
    });

    it('a stored service user that is gone leads back to serviceUser', () => {
        expect(nextStep(facts({ access: withService, existingPersonIds: [] }), full())).toBe('serviceUser');
    });

    it('without the service password in memory the service user step repeats', () => {
        expect(nextStep(facts({ access: withService }), session({ oauth: { identifier: 'x', secret: 's' } }))).toBe('serviceUser');
    });

    it('without the oauth secret in memory connect isn\'t reached', () => {
        expect(nextStep(facts({ access: withService }), session({ password: 'p' }))).toBe('oauth');
        expect(nextStep(facts({ access: withService }), session({ password: 'p', done: setupDone, binding: 'ok' }))).toBe('oauth');
    });

    it('with both secrets in memory the next step is connect, then binding, then done', () => {
        const f = facts({ access: withService });
        expect(nextStep(f, full())).toBe('connect');
        expect(nextStep(f, full({ done: setupDone }))).toBe('binding');
        expect(nextStep(f, full({ done: setupDone, binding: 'ok' }))).toBe('done');
    });

    it('binding failure never reaches done', () => {
        expect(nextStep(facts({ access: withService }), full({ done: setupDone, binding: 'failed' }))).toBe('binding');
    });

    it('reconnect starts at backend and skips key and groups', () => {
        const f = facts({ access: withService, publicKey: true, existingGroupIds: [] });
        expect(nextStep(f, newSession(), 'reconnect')).toBe('backend');
        expect(nextStep(f, session(), 'reconnect')).toBe('serviceUser');
        expect(nextStep(f, session({ password: 'p' }), 'reconnect')).toBe('oauth');
        expect(nextStep(f, full(), 'reconnect')).toBe('connect');
        expect(nextStep(facts({ categories: { settings: false, access: false, encryptionSettings: false, passwordStore: false }, publicKey: false }), session(), 'reconnect')).toBe('serviceUser');
    });

    it('reconnect still needs an operator', () => {
        expect(nextStep(facts({ operator: { operator: false, superAdmin: false, missing: [] } }), full(), 'reconnect')).toBe('requirements');
    });
});

describe('staleOAuthClient', () => {
    it('marks the stored client when the secret is lost: before creating in setup, after the binding check in reconnect', () => {
        expect(staleOAuthClient(facts(), session(), 'setup')).toEqual({ identifier: 'old-client', deleteWhen: 'beforeCreate' });
        expect(staleOAuthClient(facts(), session(), 'reconnect')).toEqual({ identifier: 'old-client', deleteWhen: 'afterBinding' });
    });

    it('uses the identifier kept in the session once settings point at the new client', () => {
        const s = full({ staleOAuthIdentifier: 'old-client' });
        expect(staleOAuthClient(facts({ settings: { oauthClientId: 'new' } }), s, 'reconnect')).toEqual({ identifier: 'old-client', deleteWhen: 'afterBinding' });
    });

    it('still names the old client after the new one exists while settings name the old one (reconnect)', () => {
        expect(staleOAuthClient(facts(), full(), 'reconnect')).toEqual({ identifier: 'old-client', deleteWhen: 'afterBinding' });
    });

    it('never deletes before creating when settings has a backendUrl (a working installation)', () => {
        const live = facts({ settings: { oauthClientId: 'old-client', backendUrl: 'https://b.example.church.tools' } });
        expect(staleOAuthClient(live, session(), 'setup')).toEqual({ identifier: 'old-client', deleteWhen: 'afterBinding' });
    });

    it('marks nothing when there is no old client or the stored one is ours', () => {
        expect(staleOAuthClient(facts({ settings: null }), session(), 'setup')).toBeNull();
        expect(staleOAuthClient(facts({ settings: {} }), session(), 'setup')).toBeNull();
        expect(staleOAuthClient(facts({ settings: { oauthClientId: 'new' } }), full(), 'setup')).toBeNull();
    });
});

describe('session', () => {
    it('is never serialised: no toJSON, no JSON.stringify in the module', () => {
        const s = newSession();
        expect('toJSON' in s).toBe(false);
        const source = readFileSync('src/setup/session.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        expect(source).not.toMatch(/JSON\.stringify|toJSON|Storage/);
    });

    it('finds created objects by type and name', () => {
        const s = newSession();
        s.created.push({ type: 'group', name: 'CtPassStore Nutzer', id: 10 });
        expect(findCreated(s, 'group', 'CtPassStore Nutzer')?.id).toBe(10);
        expect(findCreated(s, 'person', 'CtPassStore Nutzer')).toBeUndefined();
    });
});
