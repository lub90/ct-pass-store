import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Cleanup } from './cleanup';
import { CtSession } from './ct-session';
import { adminSession, createTempOAuthClient, deleteOAuthClient, grantLoginRight, type TempOAuthClient } from './instance';
import { exchangeCode, fetchOAuthCode } from './oauth-code';
import { redactBody } from './redact';
import { contractEnv } from './setup';

/**
 * What the incident steps after a backend host takeover rely on (operator guide, „If you suspect that someone took over
 * the host“; threat model #78): deleting the backend's OAuth client revokes every token issued for it, the access
 * token and the refresh token an attacker may have kept. Also that a refresh rotates the refresh token.
 *
 * - A temporary confidential OAuth client of its own (named `TEMP_NAME`, like the backend file's: `createTempOAuthClient`
 *   removes stale clients of that name first, so this file must not share a run with another temporary client; the
 *   files run one at a time). The normal test user gets „login to external system“ for it only; both are removed in
 *   `afterAll`. The case deletes the client itself; the cleanup then finds it gone.
 * - No password is touched: an admin password reset doesn't revoke the tokens (measured once, 2026-12-12, see
 *   docs/reference/churchtools-platform.md), but checking that here would change the normal test user's password on
 *   every run.
 * - Tokens are never printed: assertion messages carry only `redactBody` of an answer.
 */
vi.setConfig({ testTimeout: 300_000, hookTimeout: 900_000 });

const env = contractEnv();
const cleanup = new Cleanup();
let admin: CtSession;
let client: TempOAuthClient;

beforeAll(async () => {
    admin = await adminSession(env);
    try {
        client = await createTempOAuthClient(env, admin, cleanup, env.normal);
        await grantLoginRight(env, admin, cleanup, env.normal, client);
    } catch (e) {
        await cleanup.runAll().catch(() => undefined);
        throw e;
    }
});

afterAll(async () => {
    await cleanup.runAll();
});

interface Tokens {
    access: string;
    refresh: string;
}

function tokensOf(answer: { status: number; text: string; json: unknown }): Tokens {
    expect(answer.status, redactBody(answer.text)).toBe(200);
    const body = answer.json as { access_token?: unknown; refresh_token?: unknown };
    if (typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string') throw new Error(`no access and refresh token in ${redactBody(answer.text)}`);
    return { access: body.access_token, refresh: body.refresh_token };
}

/** `POST /oauth/access_token` with `grant_type=refresh_token`, as a confidential client. */
const refresh = (refreshToken: string) =>
    new CtSession(env).request('POST', `${env.root}/oauth/access_token`, {
        form: { grant_type: 'refresh_token', client_id: client.identifier, client_secret: client.secret, refresh_token: refreshToken },
    });

const whoami = (accessToken: string) => new CtSession(env).request('GET', '/whoami', { headers: { Authorization: `Bearer ${accessToken}` } });

describe('ChurchTools OAuth token revocation, measured on the test instance', () => {
    it('a refresh rotates the refresh token, and deleting the client revokes the access and the refresh token', async () => {
        const first = tokensOf(await exchangeCode(env, client.identifier, client.secret, client.redirectUri, await fetchOAuthCode(env, env.normal, client.identifier, client.redirectUri)));
        const second = tokensOf(await refresh(first.refresh));

        // Rotation: the used refresh token is spent.
        const reused = await refresh(first.refresh);
        expect(reused.status, redactBody(reused.text)).toBe(400);
        expect((reused.json as { error?: unknown }).error, redactBody(reused.text)).toBe('invalid_grant');

        // Before the deletion the access token works and names the user, so the 401 below is the deletion's doing.
        const before = await whoami(second.access);
        expect(before.status, redactBody(before.text)).toBe(200);
        expect((before.json as { data?: { id?: unknown } }).data?.id).toBe(env.normal.id);

        await deleteOAuthClient(admin, client.identifier);

        const after = await whoami(second.access);
        expect(after.status, redactBody(after.text)).toBe(401);
        const original = await whoami(first.access);
        expect(original.status, redactBody(original.text)).toBe(401);
        const refreshed = await refresh(second.refresh);
        expect(refreshed.status, redactBody(refreshed.text)).toBeGreaterThanOrEqual(400);
        expect(refreshed.status, redactBody(refreshed.text)).toBeLessThan(500);
        expect((refreshed.json as { access_token?: unknown } | undefined)?.access_token).toBeUndefined();
    });
});
