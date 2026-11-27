import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SetupDone } from '@/backend/api';
import type { AccessV2 } from '@/model/schemas';
import { nextMigrationStep, type MigrationFacts } from './plan';
import { newMigrationSession, type MigrationSession } from './session';

const access = (over: Partial<AccessV2> = {}): AccessV2 =>
    ({ schema: 2, revision: 1, groups: { users: { groupId: 10, createdBySetup: true }, admins: { groupId: 11, createdBySetup: true } }, machineClients: [], ...over }) as AccessV2;
const withService = access({ serviceUser: { personId: 20, createdBySetup: true } });

const OLD = { requirePasswordForPasswordChange: true, allowCustomPassword: false, adminUsers: [1], readAccessUsers: [], passwordLength: 10, backendUrl: 'https://old.example' };

/** A fresh old installation, as the operator finds it (key and entries present, no `access`). */
const fresh = (over: Partial<MigrationFacts> = {}): MigrationFacts => ({
    operator: { operator: true, superAdmin: true, missing: [] },
    categories: { settings: true, access: false, encryptionSettings: true, passwordStore: true },
    publicKey: true,
    access: null,
    existingGroupIds: [],
    groupRightsOk: false,
    existingPersonIds: [],
    settings: null,
    oldSettings: OLD,
    settingsIsV2: false,
    setupCompletedExists: true,
    machineClientsMoved: false,
    encryptionSettingsEmpty: false,
    passwordStoreHasEntries: true,
    oldSettingsDiffer: false,
    accessUnreadable: false,
    ...over,
});

/** Steps 4 and 5 done (categories, marker, groups with rights read back). */
const grouped = (over: Partial<MigrationFacts> = {}): MigrationFacts =>
    fresh({ categories: { settings: true, access: true, encryptionSettings: true, passwordStore: true }, access: access(), existingGroupIds: [10, 11], groupRightsOk: true, ...over });

/** Interrupted after step 9: settings already layout 2, `setupCompleted` still there, the service user stored. */
const afterConnect = (over: Partial<MigrationFacts> = {}): MigrationFacts =>
    grouped({ access: withService, existingPersonIds: [20], oldSettings: null, settingsIsV2: true, machineClientsMoved: true, settings: { oauthClientId: 'c1' }, ...over });

const session = (over: Partial<MigrationSession> = {}): MigrationSession => ({ ...newMigrationSession(), backupDownloaded: true, backupConfirmed: true, backendUrl: 'https://b.example', ...over });
const moved = (over: Partial<MigrationSession> = {}): MigrationSession => session({ clientsMoved: true, rights: 'cleaned', ...over });
const full = (over: Partial<MigrationSession> = {}): MigrationSession => moved({ oauth: { identifier: 'new', secret: 's' }, password: 'p', ...over });
const setupDone = { instanceUrl: 'https://your.church.tools', oauthClientId: 'new', version: '1.0', tests: [], cleanupToken: 't' } as unknown as SetupDone;

describe('nextMigrationStep', () => {
    it('a fresh old installation starts at requirements; a non-operator stays there', () => {
        expect(nextMigrationStep(fresh({ operator: { operator: false, superAdmin: true, missing: ['view'] } }), newMigrationSession())).toBe('requirements');
        expect(nextMigrationStep(fresh({ operator: { operator: false, superAdmin: false, missing: [] } }), full())).toBe('requirements');
    });

    it('an operator goes to the backup, and stays there until the session says downloaded', () => {
        expect(nextMigrationStep(fresh(), newMigrationSession())).toBe('backup');
        expect(nextMigrationStep(fresh(), { ...newMigrationSession(), backendUrl: 'https://b.example' })).toBe('backup');
    });

    it('the backup counts only when downloaded and confirmed by the checkbox', () => {
        expect(nextMigrationStep(fresh(), { ...newMigrationSession(), backupDownloaded: true })).toBe('backup');
        expect(nextMigrationStep(fresh(), { ...newMigrationSession(), backupConfirmed: true })).toBe('backup');
        expect(nextMigrationStep(fresh(), { ...newMigrationSession(), backupDownloaded: true, backendUrl: 'https://b.example' })).toBe('backup');
    });

    it('after the backup the next step is backend', () => {
        expect(nextMigrationStep(fresh(), { ...newMigrationSession(), backupDownloaded: true, backupConfirmed: true })).toBe('backend');
    });

    it('then categories: missing access, or the setupCompleted marker missing', () => {
        expect(nextMigrationStep(fresh(), session())).toBe('categories');
        const allFour = { settings: true, access: true, encryptionSettings: true, passwordStore: true };
        expect(nextMigrationStep(fresh({ categories: allFour, setupCompletedExists: false }), session())).toBe('categories');
        expect(nextMigrationStep(fresh({ categories: allFour }), session())).toBe('groups');
    });

    it('a missing key with stored entries stops right after the backup, before any write', () => {
        const lost = fresh({ publicKey: false, encryptionSettingsEmpty: true, passwordStoreHasEntries: true });
        expect(nextMigrationStep(lost, { ...newMigrationSession(), backupDownloaded: true, backupConfirmed: true })).toBe('keyLost');
        expect(nextMigrationStep(lost, full())).toBe('keyLost');
        // The backup comes first: the stop text tells the operator to restore one.
        expect(nextMigrationStep(lost, newMigrationSession())).toBe('backup');
    });

    it('no key and no entries: key generation after the categories, as setup step 4', () => {
        const empty = grouped({ publicKey: false, encryptionSettingsEmpty: true, passwordStoreHasEntries: false, access: null, existingGroupIds: [], groupRightsOk: false });
        expect(nextMigrationStep(empty, session())).toBe('key');
        expect(nextMigrationStep({ ...empty, publicKey: true, encryptionSettingsEmpty: false }, session())).toBe('groups');
    });

    it('never generates a key while it is unknown whether passwordStore has entries', () => {
        const unknown = grouped({ publicKey: false, encryptionSettingsEmpty: true, passwordStoreHasEntries: null, access: null });
        expect(nextMigrationStep(unknown, session())).toBe('categories');
    });

    it('groups as in setup: stored groups whose rights did not read back are done again', () => {
        expect(nextMigrationStep(grouped({ groupRightsOk: false }), moved())).toBe('groups');
        expect(nextMigrationStep(grouped({ existingGroupIds: [10] }), moved())).toBe('groups');
    });

    it('after the groups: clients until moved (session or facts), then rights until cleaned or skipped', () => {
        expect(nextMigrationStep(grouped(), session())).toBe('clients');
        expect(nextMigrationStep(grouped({ machineClientsMoved: true }), session())).toBe('rights');
        expect(nextMigrationStep(grouped(), session({ clientsMoved: true }))).toBe('rights');
        expect(nextMigrationStep(grouped(), session({ clientsMoved: true, rights: 'cleaned' }))).toBe('serviceUser');
        expect(nextMigrationStep(grouped(), session({ clientsMoved: true, rights: 'skipped' }))).toBe('serviceUser');
    });

    it('then service user, OAuth, connect, binding, done as in setup', () => {
        const f = grouped({ access: withService, existingPersonIds: [20] });
        expect(nextMigrationStep(f, moved({ password: 'p' }))).toBe('oauth');
        expect(nextMigrationStep(f, full())).toBe('connect');
        expect(nextMigrationStep(f, full({ done: setupDone }))).toBe('binding');
        expect(nextMigrationStep(f, full({ done: setupDone, binding: 'ok' }))).toBe('done');
    });

    it('without the OAuth secret in memory connect is never reached', () => {
        const f = grouped({ access: withService, existingPersonIds: [20] });
        expect(nextMigrationStep(f, moved({ password: 'p' }))).toBe('oauth');
        expect(nextMigrationStep(f, moved({ password: 'p', done: setupDone, binding: 'ok' }))).toBe('oauth');
        expect(nextMigrationStep(afterConnect(), moved({ password: 'p', done: setupDone, binding: 'ok' }))).toBe('oauth');
    });

    it('binding failure never reaches done', () => {
        expect(nextMigrationStep(grouped({ access: withService, existingPersonIds: [20] }), full({ done: setupDone, binding: 'failed' }))).toBe('binding');
        expect(nextMigrationStep(afterConnect(), full({ done: setupDone, binding: 'failed' }))).toBe('binding');
    });

    describe('Review Focus 2: interrupted after step 9 (settings layout 2, setupCompleted still there)', () => {
        it('a new session resumes at backend, then the rights again (F3: only the session marks them done), then serviceUser; backup, categories, groups and clients are not repeated', () => {
            expect(nextMigrationStep(afterConnect(), newMigrationSession())).toBe('backend');
            expect(nextMigrationStep(afterConnect(), { ...newMigrationSession(), backendUrl: 'https://b.example' })).toBe('rights');
            expect(nextMigrationStep(afterConnect(), { ...newMigrationSession(), backendUrl: 'https://b.example', rights: 'cleaned' })).toBe('serviceUser');
            expect(nextMigrationStep(afterConnect(), { ...newMigrationSession(), backendUrl: 'https://b.example', rights: 'skipped' })).toBe('serviceUser');
        });

        it('with the password but not the secret in memory it resumes at oauth; with both at connect', () => {
            const s = { ...newMigrationSession(), backendUrl: 'https://b.example', password: 'p', rights: 'cleaned' as const };
            expect(nextMigrationStep(afterConnect(), s)).toBe('oauth');
            expect(nextMigrationStep(afterConnect(), { ...s, oauth: { identifier: 'n', secret: 's' } })).toBe('connect');
        });

        it('a service user that is gone is created again (never reused without the person)', () => {
            expect(nextMigrationStep(afterConnect({ existingPersonIds: [] }), full())).toBe('serviceUser');
        });
    });

    describe('step 10 and 11', () => {
        it('backendUrl written but setupCompleted still there (interrupted in step 10): the rights again, then only done, which deletes it', () => {
            const f = afterConnect({ settings: { oauthClientId: 'c1', backendUrl: 'https://b.example' } });
            expect(nextMigrationStep(f, newMigrationSession())).toBe('rights');
            expect(nextMigrationStep(f, { ...newMigrationSession(), rights: 'skipped' })).toBe('done');
            expect(nextMigrationStep(f, full({ done: setupDone, binding: 'ok' }))).toBe('done');
        });

        it('after done (backendUrl written, setupCompleted gone) the old API user follows in the same session, then done again', () => {
            const f = afterConnect({ settings: { oauthClientId: 'c1', backendUrl: 'https://b.example' }, setupCompletedExists: false });
            const s = full({ done: setupDone, binding: 'ok' });
            expect(nextMigrationStep(f, s)).toBe('oldUser');
            expect(nextMigrationStep(f, { ...s, oldUserHandled: 'skipped' })).toBe('done');
            expect(nextMigrationStep(f, { ...s, oldUserHandled: 'deleted' })).toBe('done');
        });

        it('the operator check still comes first', () => {
            const f = afterConnect({ operator: { operator: false, superAdmin: true, missing: ['view'] }, settings: { backendUrl: 'https://b.example' }, setupCompletedExists: false });
            expect(nextMigrationStep(f, full())).toBe('requirements');
        });
    });
});

describe('F3: a layout-2 settings value the migration did not write (planted while setupCompleted exists)', () => {
    const planted = (over: Partial<MigrationFacts> = {}): MigrationFacts =>
        fresh({ oldSettings: null, settingsIsV2: true, machineClientsMoved: true, settings: { oauthClientId: 'x' }, ...over });

    it('without access stops before the backup and before any other step, also with a planted backendUrl', () => {
        for (const settings of [{ oauthClientId: 'x' }, { oauthClientId: 'x', backendUrl: 'https://evil.example' }, {}]) {
            const f = planted({ settings });
            expect(nextMigrationStep(f, newMigrationSession())).toBe('settingsTampered');
            expect(nextMigrationStep(f, full({ done: setupDone, binding: 'ok' }))).toBe('settingsTampered');
        }
    });

    it('with access but no service user, or no oauthClientId, or unreadable settings, stops too', () => {
        const groupsOnly = { categories: { settings: true, access: true, encryptionSettings: true, passwordStore: true }, access: access(), existingGroupIds: [10, 11], groupRightsOk: true };
        expect(nextMigrationStep(planted({ ...groupsOnly, settings: { oauthClientId: 'x', backendUrl: 'https://evil.example' } }), newMigrationSession())).toBe('settingsTampered');
        expect(nextMigrationStep(planted({ ...groupsOnly, access: withService, settings: { backendUrl: 'https://evil.example' } }), newMigrationSession())).toBe('settingsTampered');
        expect(nextMigrationStep(planted({ ...groupsOnly, access: withService, settings: null }), newMigrationSession())).toBe('settingsTampered');
    });

    it('access not readable yet (rights not effective, N2) is a retry, never the tampered stop', () => {
        expect(nextMigrationStep(planted({ accessUnreadable: true }), newMigrationSession())).toBe('unreadable');
        expect(nextMigrationStep(planted({ accessUnreadable: true }), full({ done: setupDone, binding: 'ok' }))).toBe('unreadable');
        expect(nextMigrationStep(planted({ accessUnreadable: true, operator: { operator: false, superAdmin: true, missing: ['view'] } }), newMigrationSession())).toBe('requirements');
        // Before step 9 (settings still old) nothing is decided on access: the steps go on as usual.
        expect(nextMigrationStep(fresh({ accessUnreadable: true }), newMigrationSession())).toBe('backup');
    });

    it('the operator check still comes first', () => {
        expect(nextMigrationStep(planted({ operator: { operator: false, superAdmin: true, missing: ['view'] } }), newMigrationSession())).toBe('requirements');
    });

    it('with everything this wizard writes before step 9 it is a resume: the backup counts as taken, the rights are shown again', () => {
        const f = afterConnect({ settings: { oauthClientId: 'x', backendUrl: 'https://evil.example' } });
        expect(nextMigrationStep(f, newMigrationSession())).toBe('rights');
        // The done page then asks to confirm the stored address (no binding in this session): see MigrationView.test.
        expect(nextMigrationStep(f, { ...newMigrationSession(), rights: 'cleaned' })).toBe('done');
    });

    it('once the marker is gone (step 10 done) there is nothing left to protect', () => {
        const f = planted({ setupCompletedExists: false, settings: { backendUrl: 'https://b.example' } });
        expect(nextMigrationStep(f, full({ done: setupDone, binding: 'ok' }))).toBe('oldUser');
    });
});

describe('migration session', () => {
    it('starts empty and is never serialised or stored: no toJSON, no JSON.stringify, no Storage in the module', () => {
        const s = newMigrationSession();
        expect(s).toEqual({ created: [] });
        expect('toJSON' in s).toBe(false);
        const source = readFileSync('src/migrations/v0.0.0/session.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        expect(source).not.toMatch(/JSON\.stringify|toJSON|Storage/);
    });
});
