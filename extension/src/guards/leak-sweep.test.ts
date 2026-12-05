// Leak guard of the extension: each `it` runs the real code path (the real ct-utils client against a local HTTP server
// that fails) with invented sentinel secrets and checks every rendering of the error the caller gets.
import { ChurchToolsKv, createClient, createCtApi, type CtApi, type CtValue, type Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import { afterEach, describe, expect, it } from 'vitest';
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

async function realApi(failure: Failure): Promise<CtApi> {
    const server = await startTestCt(failure);
    open.push(server);
    return createCtApi(createClient({ baseUrl: server.baseUrl, timeoutMs: 300 }), EXTENSION_KEY);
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
async function restoreCt(failure: Failure): Promise<CtApi> {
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
    const real = await realApi(failure);
    return { ...fake, createValue: real.createValue.bind(real) };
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

async function failedRestore(failure: Failure): Promise<unknown> {
    const ct = await restoreCt(failure);
    const context = { moduleId: MODULE, me: { id: OPERATOR, name: 'Olga Operator' } };
    const plan = { writes: [{ category: 'passwordStore' as const, deleteCount: 0, values: [{ personId: 1, secondaryPwd: SENTINEL_PASSWORD }] }] };
    return executeRestore(ct, context, OPERATOR, plan as never, () => undefined, async () => true).then(
        () => undefined,
        (e: unknown) => e,
    );
}

async function failedSave(failure: Failure): Promise<unknown> {
    const store = new ExtensionStore(new ChurchToolsKv(await realApi(failure), EXTENSION_KEY));
    return store.saveSettings(SETTINGS, 0).then(
        () => undefined,
        (e: unknown) => e,
    );
}

type Coded = Error & { code?: string; status?: number };

describe('a failed restore write', () => {
    for (const failure of FAILURES) {
        it(`never carries the password entry or the CSRF token (${failure})`, async () => {
            const e = await failedRestore(failure);
            expect(e).toBeInstanceOf(RestoreError);
            expect((e as RestoreError).reason).toBe('write');
            expect(leaksIn(renderings(e), SECRETS)).toEqual([]);
        }, SLOW);
    }
});

describe('a failed settings save', () => {
    for (const failure of FAILURES) {
        it(`never carries the settings text or the CSRF token (${failure})`, async () => {
            const e = await failedSave(failure);
            expect(e).toBeInstanceOf(Error);
            expect(leaksIn(renderings(e), SECRETS)).toEqual([]);
        });
    }
});

describe('the scrubbed error still tells what happened', () => {
    it('keeps the type, the message and the code of a write without an answer', async () => {
        const dropped = ((await failedRestore('drop')) as RestoreError).cause as Coded;
        expect(dropped.name).toBe('AxiosError');
        expect(dropped.message).toBe('Network Error');
        expect(dropped.code).toBe('ERR_NETWORK');
        const timedOut = ((await failedRestore('hang')) as RestoreError).cause as Coded;
        expect(timedOut.code).toBe('ERR_CANCELED'); // the client's abort signal ends it
        const droppedSave = (await failedSave('drop')) as Coded;
        expect(droppedSave.name).toBe('AxiosError');
        expect(droppedSave.message).toBe('Network Error');
        expect(droppedSave.code).toBe('ERR_NETWORK');
        expect(((await failedSave('hang')) as Coded).code).toBe('ERR_CANCELED');
    });

    it('keeps the status of an answered failure', async () => {
        expect(((await failedRestore('403')) as RestoreError).cause).toMatchObject({ name: 'CtForbiddenError' });
        expect(((await failedSave('403')) as Coded).name).toBe('CtForbiddenError');
        expect(((await failedRestore('404')) as RestoreError).cause).toMatchObject({ status: 404 });
        expect(((await failedSave('404')) as Coded).status).toBe(404);
    }, SLOW);
});
