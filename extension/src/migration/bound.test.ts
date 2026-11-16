import { describe, expect, it } from 'vitest';
import { boundHere, storedHostToConfirm } from './bound';
import { newMigrationSession, type MigrationSession } from './session';

const URL_A = 'https://pw.example';
const bound = (over: Partial<MigrationSession> = {}): MigrationSession => ({ ...newMigrationSession(), binding: 'ok', backendUrl: URL_A, oauth: { identifier: 'c1', secret: 's' }, ...over });

describe('boundHere (m70: one predicate for the done page’s banner and dialog)', () => {
    it('only this session’s passed binding check for exactly this address and client', () => {
        expect(boundHere(bound(), URL_A, 'c1')).toBe(true);
        expect(boundHere(bound(), URL_A, 'c2')).toBe(false);
        expect(boundHere(bound(), 'https://other.example', 'c1')).toBe(false);
        expect(boundHere(bound({ binding: undefined }), URL_A, 'c1')).toBe(false);
        expect(boundHere(newMigrationSession(), URL_A, 'c1')).toBe(false);
    });
});

describe('storedHostToConfirm', () => {
    it('the host of a stored address this session did not bind, with the same rule as the dialog', () => {
        expect(storedHostToConfirm(bound(), URL_A, 'c1')).toBeNull();
        // Same address, another client (another tab): the dialog asks, so the banner shows the host too.
        expect(storedHostToConfirm(bound(), URL_A, 'c2')).toBe('pw.example');
        expect(storedHostToConfirm(newMigrationSession(), 'https://evil.example:8443/x', 'c1')).toBe('evil.example:8443');
        expect(storedHostToConfirm(newMigrationSession(), 'not a url', undefined)).toBe('not a url');
        expect(storedHostToConfirm(newMigrationSession(), undefined, undefined)).toBeNull();
    });
});
