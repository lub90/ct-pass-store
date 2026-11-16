// @vitest-environment node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sandboxSetupEnv } from './backend-sandbox';
import { BACKEND_DIR } from './setup';

/**
 * `sandbox/router.php` with a dummy configuration: no ChurchTools, no network, no credentials. (The override class
 * itself, SandboxChurchTools, is tested in the backend: backend/tests/Unit/Sandbox.) It needs PHP and the backend's
 * `vendor/` with dev packages (`composer install`); without them (as in the extension's CI job) it is skipped.
 */
const phpReady = spawnSync('php', ['-v'], { stdio: 'ignore' }).status === 0 && fs.existsSync(path.join(BACKEND_DIR, 'vendor/autoload.php'));

const KEY = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
const CLIENT = { id: 'ct-radius-test', name: 'ct-radius contract test', publicKeys: [KEY], permissions: ['entries:read'], createdAt: '2026-11-15' };
const BAD_KEY_CLIENT = { ...CLIENT, id: 'bad-key', publicKeys: ['not-a-key'] };
const machineClients = (list: unknown): Record<string, string> => ({ CPS_SANDBOX_MACHINE_CLIENTS: JSON.stringify(list) });

/** How long the built-in server may take to start and answer (generous: the unit suite runs many workers at once). */
const ROUTER_READY_MS = 20_000;

/**
 * `sandbox/router.php` on PHP's built-in server with a dummy configuration; the status of an unknown route. The
 * server binds port 0 (a free port the system picks) and names it in its start line, so no other process can take
 * the port between choosing and binding it.
 */
async function routerStatus(extraEnv: Record<string, string>, options: { setupMode?: boolean; path?: string; stderr?: { text: string } } = {}): Promise<number> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-router-unit-'));
    fs.mkdirSync(path.join(dir, 'cache'));
    fs.mkdirSync(path.join(dir, 'logs'));
    fs.mkdirSync(path.join(dir, 'config'));
    const child = spawn('php', ['-S', '127.0.0.1:0', path.join(import.meta.dirname, 'sandbox/router.php')], {
        cwd: path.join(BACKEND_DIR, 'public'),
        stdio: ['ignore', 'ignore', 'pipe'],
        env: options.setupMode ? { ...sandboxSetupEnv(path.join(dir, 'cache'), path.join(dir, 'config')), ...extraEnv } : {
            PATH: process.env.PATH,
            CPS_SANDBOX_BACKEND_DIR: BACKEND_DIR,
            CPS_SANDBOX_CACHE_DIR: path.join(dir, 'cache'),
            // Dummy values: `.invalid` never resolves, and an unknown route never reaches ChurchTools.
            CPS_SANDBOX_CT_API_URL: 'https://ct.invalid/api',
            CPS_SANDBOX_CT_API_TOKEN: 'dummy-token',
            CPS_SANDBOX_CORS_ORIGIN: 'https://ct.invalid',
            CPS_SANDBOX_OAUTH_CLIENT_ID: 'dummy-client',
            CPS_SANDBOX_OAUTH_CLIENT_SECRET: 'dummy-secret',
            CPS_SANDBOX_JWT_SECRET: 'x'.repeat(64),
            ...extraEnv,
        },
    });
    try {
        const port = await new Promise<number>((resolve, reject) => {
            let log = '';
            const timer = setTimeout(() => reject(new Error(`the router did not start within ${ROUTER_READY_MS} ms: ${log}`)), ROUTER_READY_MS);
            child.stderr.setEncoding('utf8');
            child.stderr.on('data', (chunk: string) => {
                log += chunk;
                if (options.stderr) options.stderr.text = log;
                const started = /Development Server \(http:\/\/127\.0\.0\.1:(\d+)\) started/.exec(log);
                if (started) {
                    clearTimeout(timer);
                    resolve(Number(started[1]));
                }
            });
            child.once('exit', (code) => {
                clearTimeout(timer);
                reject(new Error(`the router exited (${code}) before it started: ${log}`));
            });
        });
        const deadline = Date.now() + ROUTER_READY_MS;
        for (;;) {
            try {
                return (await fetch(`http://127.0.0.1:${port}${options.path ?? '/v1/no-such-route'}`)).status;
            } catch (e) {
                if (Date.now() > deadline) throw new Error(`the router did not answer within ${ROUTER_READY_MS} ms`, { cause: e });
                await new Promise((r) => setTimeout(r, 100));
            }
        }
    } finally {
        child.kill('SIGKILL');
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe.skipIf(!phpReady)('the backend sandbox router (sandbox/router.php)', () => {
    it('starts the backend with a well-formed override (an unknown route is 404), and refuses a malformed one with 500', async () => {
        const settings = { CPS_SANDBOX_SETTINGS: '{"allowCustomPassword":false}', CPS_SANDBOX_SETTINGS_CATEGORY_ID: '10', CPS_SANDBOX_ADMIN_GROUP_ID: '7' };
        expect(await routerStatus({})).toBe(404);
        expect(await routerStatus(settings)).toBe(404);
        expect(await routerStatus({ ...settings, CPS_SANDBOX_SETTINGS: '{"passwordLength":64}' })).toBe(500);
        expect(await routerStatus({ ...settings, CPS_SANDBOX_ADMIN_GROUP_ID: '0' })).toBe(500);
        expect(await routerStatus(machineClients([CLIENT, BAD_KEY_CLIENT]))).toBe(404);
        const stderr = { text: '' };
        expect(await routerStatus({ CPS_SANDBOX_MACHINE_CLIENTS: '{}' }, { stderr })).toBe(500);
        // The developer sees which variable is at fault (the message names it, never its value).
        expect(stderr.text).toContain('CPS_SANDBOX_MACHINE_CLIENTS');
    }, 6 * 2 * ROUTER_READY_MS);

    it('in setup mode starts the backend without credentials.php: /v1/setup answers 200, any other route 503', async () => {
        expect(await routerStatus({}, { setupMode: true })).toBe(503);
        expect(await routerStatus({}, { setupMode: true, path: '/v1/setup' })).toBe(200);
        // Without its config folder named, the sandbox doesn't start.
        expect(await routerStatus({ CPS_SANDBOX_CONFIG_DIR: '' }, { setupMode: true })).toBe(500);
    }, 3 * 2 * ROUTER_READY_MS);
});
