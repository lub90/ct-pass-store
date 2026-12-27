// Leak guard of the extension: each `it` runs the real code path (the real ct-utils client against a local HTTP server
// that fails) with invented sentinel secrets and checks every rendering of the error the caller gets.
import { ChurchToolsKv, createClient, createCtApi, type CtApi, type CtValue, type Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import { afterEach, describe, expect, it } from 'vitest';
import type { RestorePlan } from '@/backup/plan';
import { executeRestore, RestoreError } from '@/backup/restore';
import { EXTENSION_KEY } from '@/config';
import type { SettingsV2 } from '@/model/schemas';
import { ExtensionStore } from '@/store/repository';
import { leaksIn, renderings, SENTINEL_CSRF, SENTINEL_PASSWORD, startTestCt, type Failure, type TestCt } from './ct-server';

const OPERATOR = 1;
const MODULE = 7;
const FAILURES: Failure[] = ['401', '403', '404', '500', 'drop', 'hang'];
/** A 403 on a restore write is retried for the rights cache (1 + 2 + 4 s, real timers). */
const SLOW = 20_000;
const SECRETS = [SENTINEL_PASSWORD, SENTINEL_CSRF];

const open: TestCt[] = [];
afterEach(async () => {
    await Promise.all(open.splice(0).map((s) => s.close()));
});

async function realApi(failure: Failure): Promise<{ api: CtApi; server: TestCt }> {
    const server = await startTestCt(failure);
    open.push(server);
    // Only `hang` waits for the timeout; the others must not run into it on a busy machine before the write is sent.
    const timeoutMs = failure === 'hang' ? 1_500 : 4_000;
    return { api: createCtApi(createClient({ baseUrl: server.baseUrl, timeoutMs }), EXTENSION_KEY), server };
}

const NONE: Permissions = {
    view: true,
    'create custom category': true,
    'view custom category': [],
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': [],
    'create custom data': [],
    'edit custom data': [],
    'delete custom data': [],
};
const V2 = [
    { id: 11, name: 'settings' },
    { id: 12, name: 'access' },
    { id: 13, name: 'encryptionSettings' },
    { id: 14, name: 'passwordStore' },
];

/** The fake for everything the restore prepares, except the one write the guard watches: `createValue` goes to the real client. */
async function restoreCt(failure: Failure): Promise<{ api: CtApi; server: TestCt }> {
    const fake = createFakeChurchTools({
        moduleKey: EXTENSION_KEY,
        moduleId: MODULE,
        currentPersonId: OPERATOR,
        persons: [{ id: OPERATOR, firstName: 'Olga', lastName: 'Operator' }],
        groups: [],
        categories: V2.map((c) => ({ ...c, shorty: c.name })),
        values: [] as CtValue[],
        permissions: { ...NONE, 'view custom category': V2.map((c) => c.id) },
        superAdminIds: [OPERATOR],
    });
    const { api: real, server } = await realApi(failure);
    return { api: { ...fake, createValue: real.createValue.bind(real) }, server };
}

const SETTINGS: SettingsV2 = {
    schema: 2,
    revision: 0,
    requirePasswordForPasswordChange: true,
    allowCustomPassword: false,
    passwordLength: 16,
    backendUrl: 'https://pw.example',
    texts: { en: { title: SENTINEL_PASSWORD, intro: SENTINEL_PASSWORD } },
};

interface Outcome {
    error: unknown;
    /** The bodies of the writes that reached the failing server (proves the secret was really in flight). */
    writes: string[];
}

async function failedRestore(failure: Failure): Promise<Outcome> {
    const { api, server } = await restoreCt(failure);
    const context = { moduleId: MODULE, me: { id: OPERATOR, name: 'Olga Operator' } };
    const plan = { writes: [{ category: 'passwordStore' as const, deleteCount: 0, values: [{ personId: 1, secondaryPwd: SENTINEL_PASSWORD }] }] } satisfies Pick<RestorePlan, 'writes'>;
    const error = await executeRestore(api, context, OPERATOR, plan, () => undefined, async () => true).then(
        () => undefined,
        (e: unknown) => e,
    );
    return { error, writes: server.writes };
}

async function failedSave(failure: Failure): Promise<Outcome> {
    const { api, server } = await realApi(failure);
    const store = new ExtensionStore(new ChurchToolsKv(api, EXTENSION_KEY));
    const error = await store.saveSettings(SETTINGS, 0).then(
        () => undefined,
        (e: unknown) => e,
    );
    return { error, writes: server.writes };
}

type Coded = Error & { code?: string; status?: number };

/** What the (scrubbed) error of each failure still says: the error itself for a settings save, the `cause` of the `RestoreError` for a restore. */
const SHAPES: Record<Failure, Record<string, unknown>> = {
    '401': { name: 'NotAuthenticatedError' },
    '403': { name: 'CtForbiddenError' },
    '404': { status: 404 },
    '500': { status: 500 },
    drop: { name: 'AxiosError', message: 'Network Error', code: 'ERR_NETWORK' },
    hang: { code: 'ERR_CANCELED' }, // the client's abort signal ends it
};

describe('a failed restore write', () => {
    for (const failure of FAILURES) {
        it(`never carries the password entry or the CSRF token, and still tells what happened (${failure})`, async () => {
            const { error, writes } = await failedRestore(failure);
            expect(writes.some((body) => body.includes(SENTINEL_PASSWORD))).toBe(true);
            expect(error).toBeInstanceOf(RestoreError);
            expect((error as RestoreError).reason).toBe('write');
            expect((error as RestoreError).cause).toMatchObject(SHAPES[failure]);
            expect(leaksIn(renderings(error), SECRETS)).toEqual([]);
        }, SLOW);
    }
});

describe('a failed settings save', () => {
    for (const failure of FAILURES) {
        it(`never carries the settings text or the CSRF token, and still tells what happened (${failure})`, async () => {
            const { error, writes } = await failedSave(failure);
            expect(writes.some((body) => body.includes(SENTINEL_PASSWORD))).toBe(true);
            expect(error).toBeInstanceOf(Error);
            expect(error as Coded).toMatchObject(SHAPES[failure]);
            expect(leaksIn(renderings(error), SECRETS)).toEqual([]);
        });
    }
});
