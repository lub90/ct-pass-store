/**
 * App layer (mounted): „Backend & Status“ (spec 4.8). The address field with its rules and the E15 warning before a
 * change is saved; the self-test (admins only) with its own button for the write test. The address the app talks to
 * stays the one of startup: a typed or freshly saved address never gets a request (and so never the token).
 */
import type { VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PopupClosed } from '../../backend/auth';
import { BackendProblem, BackendUnreachable } from '../../backend/problems';
import { BACKEND, SETTINGS, answer, button, cleanup, click, dialog, settle, start, type SelfTestTests } from './settings-harness';

afterEach(cleanup);

const TEXT = {
    readOnly: 'Du kannst diese Einstellungen nur ansehen. Ändern kann sie, wer in ChurchTools das Recht „edit custom data“ auf die Kategorie „settings“ hat.',
    title: 'Backend & Status',
    label: 'Backend-Adresse',
    save: 'Speichern',
    discard: 'Verwerfen',
    saved: '✓ Gespeichert',
    cancel: 'Abbrechen',
    confirm: 'Adresse ändern',
    confirmTitle: 'Backend-Adresse ändern?',
    missingRight: 'Dir fehlt in ChurchTools das Recht „edit custom data“ auf die Kategorie „settings“.',
    warningTitle: 'Nur eine Adresse eintragen, der du vertraust',
    reloadNote: 'Die neue Adresse gilt erst, wenn die Seite neu geladen ist. Bis dahin arbeitet die Erweiterung mit der bisherigen.',
    reload: 'Seite neu laden',
    errors: {
        'not-https': 'Die Adresse muss mit https:// beginnen.',
        credentials: 'Die Adresse darf keinen Benutzernamen und kein Passwort enthalten.',
        query: 'Die Adresse darf kein „?“ enthalten.',
        fragment: 'Die Adresse darf kein „#“ enthalten.',
        invalid: 'Gib eine vollständige Adresse ein, z. B. https://passwort.example.org.',
        invisible: 'Die Adresse enthält unsichtbare Zeichen oder Steuerzeichen für die Schreibrichtung.',
        'host-encoding': 'Gib den Host so ein, wie der Browser ihn verwendet: nur ASCII-Zeichen ohne „%“, Domains mit Umlauten in der xn--Form.',
    },
    noRepairAsk: 'Hier lassen sie sich nicht reparieren. Wende dich an jemanden, der die Einrichtung ausführen darf.',
    noRepairVersion: 'Hier lassen sie sich nicht reparieren.',
    selfTest: 'Selbsttest',
    adminsOnly: 'Den Selbsttest dürfen nur Admins ausführen, die beim Backend angemeldet sind.',
    runAgain: 'Erneut prüfen',
    running: 'Prüft …',
    renew: 'Sitzung erneuern',
    runWrite: 'Schreibtest ausführen',
    writeHelp: 'Der Schreibtest legt einen Testwert im Passwortspeicher an, liest ihn und löscht ihn wieder. Echte Passwörter bleiben unberührt.',
    withWrite: 'Mit Schreibtest.',
    tested: `Geprüft wird das Backend unter ${BACKEND}`,
    unreachable: 'Der Dienst ist gerade nicht erreichbar. Versuch es gleich noch einmal.',
};

const NEW = 'https://neu.example';

const input = (w: VueWrapper) => w.find<HTMLInputElement>('#cps-backend-url');
const disabled = (w: VueWrapper, text: string) => button(w, text)!.element.disabled;
const fieldError = (w: VueWrapper) => w.find('.ceu-field__error');
const warning = (w: VueWrapper) => w.find('.cps-backend__warning');
const checks = (w: VueWrapper) =>
    w.findAll('.cps-backend__check').map((li) => ({
        dot: li.find('.ceu-pill').classes().find((c) => c.startsWith('ceu-pill--')),
        label: li.find('.ceu-pill').text(),
        name: li.find('.cps-backend__check-name').text(),
        message: li.find('.cps-backend__check-message').text(),
    }));
async function type(w: VueWrapper, text: string) {
    await input(w).setValue(text);
    await settle();
}
function clickNow(w: VueWrapper, text: string) {
    const b = button(w, text);
    if (!b) throw new Error(`No button „${text}“ in: ${w.text()}`);
    b.element.click();
}
const result = (tests: SelfTestTests, version = '0.1.7') => () => Promise.resolve({ version, summary: 'English summary', tests });
const deferred = <T>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
};

describe('Backend & Status: rights', () => {
    it('an admin without „edit custom data“ on settings sees address, version and self-test, with nothing to save', async () => {
        const { wrapper, selfTests } = await start({ path: '/settings/backend', edit: [], selfTest: result([{ name: 'KV', status: 'fail', message: 'broken' }]) });
        expect(wrapper.find('.cps-settings-form__readonly').text()).toBe(TEXT.readOnly);
        expect(input(wrapper).element.value).toBe(BACKEND);
        expect(input(wrapper).element.matches(':disabled')).toBe(true);
        expect(button(wrapper, TEXT.save)).toBeUndefined();
        expect(button(wrapper, TEXT.discard)).toBeUndefined();
        expect(wrapper.find('.cps-backend__version').text()).toBe('Backend-Version: 0.1.7');
        expect(checks(wrapper)).toEqual([{ dot: 'ceu-pill--error', label: 'Fehler', name: 'KV', message: 'broken' }]);
        expect(selfTests).toEqual([false]);
        await click(wrapper, TEXT.runAgain);
        expect(selfTests).toEqual([false, false]);
    });

    it('an admin without the edit right learns that the address changed since startup', async () => {
        const { wrapper, openServed } = await start({ path: '/settings', edit: [] });
        await openServed({ ...SETTINGS, backendUrl: NEW, revision: 5 }, '/settings/backend');
        expect(input(wrapper).element.value).toBe(NEW);
        expect(wrapper.find('.cps-backend__reload').text()).toContain(TEXT.reloadNote);
        expect(button(wrapper, TEXT.reload)).toBeDefined();
    });

    it('the write test is only for those who may edit the settings', async () => {
        const { wrapper } = await start({ path: '/settings/backend', edit: ['access'] });
        expect(button(wrapper, TEXT.runAgain)).toBeDefined();
        expect(button(wrapper, TEXT.runWrite)).toBeUndefined();
        expect(wrapper.text()).not.toContain(TEXT.writeHelp);
    });

    it('neither admin nor editor of settings: a banner naming the right, no field, nothing read, no self-test', async () => {
        const { wrapper, router, storeReads, selfTests } = await start({ path: '/', admin: false, edit: ['access'] });
        const before = storeReads.settings;
        await router.push('/settings/backend');
        await settle();
        expect(wrapper.find('h1').text()).toBe(TEXT.title);
        expect(wrapper.find('main .ceu-banner--warning').text()).toBe(TEXT.missingRight);
        expect(wrapper.find('.cps-settings-form__readonly').exists()).toBe(false);
        expect(input(wrapper).exists()).toBe(false);
        expect(storeReads.settings).toBe(before);
        expect(selfTests).toEqual([]);
        expect(wrapper.text()).not.toContain(TEXT.selfTest);
    });

    it('a settings editor who is no admin edits the address, but the self-test is neither run nor offered', async () => {
        const { wrapper, selfTests } = await start({ path: '/settings/backend', admin: false, backendVersion: '0.1.4' });
        expect(input(wrapper).element.value).toBe(BACKEND);
        expect(selfTests).toEqual([]);
        expect(wrapper.find('.cps-backend__selftest').text()).toContain(TEXT.adminsOnly);
        expect(button(wrapper, TEXT.runAgain)).toBeUndefined();
        expect(button(wrapper, TEXT.runWrite)).toBeUndefined();
        // The version (from the login) is not admin-only.
        expect(wrapper.find('.cps-backend__version').text()).toBe('Backend-Version: 0.1.4');
    });
});

describe('Backend & Status: the address (spec 4.8, E15)', () => {
    it('shows the stored address, a back link, no warning and disabled Save', async () => {
        const { wrapper } = await start({ path: '/settings/backend' });
        expect(wrapper.find('h1').text()).toBe(TEXT.title);
        expect(wrapper.find('a[href="/settings"]').exists()).toBe(true);
        expect(wrapper.find('label[for="cps-backend-url"]').text()).toBe(TEXT.label);
        expect(input(wrapper).element.value).toBe(BACKEND);
        expect(warning(wrapper).exists()).toBe(false);
        expect(disabled(wrapper, TEXT.save)).toBe(true);
    });

    it.each([
        ['http://neu.example', 'not-https'],
        ['https://user:pw@neu.example', 'credentials'],
        ['https://neu.example?x', 'query'],
        ['https://neu.example#y', 'fragment'],
        ['https://neu.example ', 'invalid'],
        ['', 'invalid'],
        ['https://neu\u200B.example', 'invisible'],
        ['https://neu.example/\u202Eabc', 'invisible'],
        ['https://good.example%2eevil.com', 'host-encoding'],
        ['https://g\u043E\u043Ed.example', 'host-encoding'],
    ] as const)('%j is refused at the field (%s) and can’t be saved', async (text, reason) => {
        const { wrapper, writes } = await start({ path: '/settings/backend' });
        await type(wrapper, text);
        expect(fieldError(wrapper).text()).toBe(TEXT.errors[reason]);
        expect(fieldError(wrapper).attributes('role')).toBe('alert');
        expect(input(wrapper).attributes('aria-invalid')).toBe('true');
        expect(disabled(wrapper, TEXT.save)).toBe(true);
        await wrapper.find('form').trigger('submit');
        await settle();
        expect(dialog()).toBeNull();
        expect(writes).toEqual([]);
        // A refused address gets its field error, not the E15 warning (nothing could be saved).
        expect(warning(wrapper).exists()).toBe(false);
    });

    it('warns before saving as soon as the address differs from the stored one', async () => {
        const { wrapper } = await start({ path: '/settings/backend' });
        await type(wrapper, NEW);
        const text = warning(wrapper).text();
        expect(text).toContain(TEXT.warningTitle);
        expect(text).toContain('ChurchTools-Passwort');
        expect(text).toContain('Zweitpasswort');
        expect(text).toContain('Maschinen-Clients');
        expect(warning(wrapper).classes()).toContain('ceu-banner--warning');
        // The stored address with a trailing slash is the same address: no warning, nothing to save.
        await type(wrapper, `${BACKEND}/`);
        expect(warning(wrapper).exists()).toBe(false);
        expect(disabled(wrapper, TEXT.save)).toBe(true);
    });

    it('saving a new address asks in a danger dialog naming both; „Abbrechen“ writes nothing and keeps the input', async () => {
        const { wrapper, writes } = await start({ path: '/settings/backend' });
        await type(wrapper, `${NEW}/`);
        await click(wrapper, TEXT.save);
        const d = dialog()!;
        expect(d.textContent).toContain(TEXT.confirmTitle);
        expect(d.textContent).toContain(BACKEND);
        expect(d.textContent).toContain(NEW);
        expect(d.querySelector('.ceu-btn--danger')?.textContent?.trim()).toBe(TEXT.confirm);
        await answer(TEXT.cancel);
        expect(writes).toEqual([]);
        expect(input(wrapper).element.value).toBe(`${NEW}/`);
        expect(disabled(wrapper, TEXT.save)).toBe(false);
        expect(wrapper.find('.cps-settings-form__saved').exists()).toBe(false);
    });

    it('confirmed: writes only the address (normalized), keeps every other field, and says it takes effect after a reload', async () => {
        const { wrapper, stored } = await start({ path: '/settings/backend', settings: { ...SETTINGS, texts: { de: { title: 'T' } }, future: { a: 1 } } });
        await type(wrapper, `${NEW}/`);
        await click(wrapper, TEXT.save);
        await answer(TEXT.confirm);
        expect(await stored()).toEqual({ ...SETTINGS, texts: { de: { title: 'T' } }, future: { a: 1 }, backendUrl: NEW, revision: SETTINGS.revision + 1 });
        expect(wrapper.find('[role="status"].cps-settings-form__saved').text()).toBe(TEXT.saved);
        expect(warning(wrapper).exists()).toBe(false);
        const note = wrapper.find('.cps-backend__reload');
        expect(note.text()).toContain(TEXT.reloadNote);
        expect(note.find('button').text()).toBe(TEXT.reload);
    });

    it('a stale revision reports the conflict and writes nothing', async () => {
        const { wrapper, writes, changeElsewhere } = await start({ path: '/settings/backend' });
        await changeElsewhere({ passwordLength: 20 });
        await type(wrapper, NEW);
        await click(wrapper, TEXT.save);
        await answer(TEXT.confirm);
        expect(writes).toEqual([]);
        expect(wrapper.find('.cps-settings-form__conflict').exists()).toBe(true);
    });

    it('a stored address with a trailing slash is the same address: nothing changed, no warning, no reload note, no leave question', async () => {
        const { wrapper, router, writes } = await start({ path: '/settings/backend', settings: { ...SETTINGS, backendUrl: `${BACKEND}/` } });
        expect(input(wrapper).element.value).toBe(BACKEND);
        expect(warning(wrapper).exists()).toBe(false);
        expect(disabled(wrapper, TEXT.save)).toBe(true);
        expect(wrapper.find('.cps-backend__reload').exists()).toBe(false);
        await router.push('/settings');
        await settle();
        expect(dialog()).toBeNull();
        expect(router.currentRoute.value.path).toBe('/settings');
        expect(writes).toEqual([]);
    });

    it('a new address from that stored with a slash: the dialog names the stored one; afterwards a reload is due', async () => {
        const { wrapper } = await start({ path: '/settings/backend', settings: { ...SETTINGS, backendUrl: `${BACKEND}/` } });
        await type(wrapper, NEW);
        await click(wrapper, TEXT.save);
        expect(dialog()!.textContent).toContain(BACKEND);
        await answer(TEXT.confirm);
        expect(wrapper.find('.cps-backend__reload').exists()).toBe(true);
    });

    it('the stored address changed elsewhere since startup: a reload is due, without a change here', async () => {
        const { wrapper, router, changeElsewhere } = await start({ path: '/settings' });
        await changeElsewhere({ backendUrl: NEW });
        await router.push('/settings/backend');
        await settle();
        expect(input(wrapper).element.value).toBe(NEW);
        expect(warning(wrapper).exists()).toBe(false);
        expect(disabled(wrapper, TEXT.save)).toBe(true);
        expect(wrapper.find('.cps-backend__reload').text()).toContain(TEXT.reloadNote);
        // The self-test still checks the address the app runs with.
        expect(wrapper.find('.cps-backend__tested').text()).toBe(TEXT.tested);
    });

    it('addresses are shown isolated (<bdi>): the tested one and both in the dialog', async () => {
        const { wrapper } = await start({ path: '/settings/backend' });
        expect(wrapper.find('.cps-backend__tested bdi').text()).toBe(BACKEND);
        await type(wrapper, NEW);
        await click(wrapper, TEXT.save);
        expect(dialog()!.querySelector('bdi.ceu-confirm__subject-name')?.textContent).toBe(NEW);
        expect(dialog()!.querySelector('bdi.ceu-confirm__subject-detail')?.textContent).toContain(BACKEND);
    });

    it.each([
        [false, TEXT.noRepairAsk],
        [true, TEXT.noRepairVersion],
    ])('an invalid stored value (setup-capable: %s): no field, says once that it can’t be repaired here, and whom to turn to', async (operator, text) => {
        const { wrapper, openWith, writes } = await start({ path: '/settings', operator });
        await openWith({ ...SETTINGS, passwordLength: 99 }, '/settings/backend');
        const banner = wrapper.find('.cps-settings-form__issues');
        expect(banner.text()).toContain(text);
        expect(banner.text().split('Hier lassen sie sich nicht reparieren').length).toBe(2);
        expect(input(wrapper).exists()).toBe(false);
        expect(writes).toEqual([]);
    });

    it('no reload note while the stored address is the one the app runs with', async () => {
        const { wrapper } = await start({ path: '/settings/backend' });
        expect(wrapper.find('.cps-backend__reload').exists()).toBe(false);
    });
});

describe('Backend & Status: the address the app talks to', () => {
    it('a typed address, and a newly saved one, never get a request: the self-test stays with the configured backend', async () => {
        const { wrapper, backendUrls, selfTests } = await start({ path: '/settings/backend' });
        await type(wrapper, NEW);
        await click(wrapper, TEXT.runAgain);
        await click(wrapper, TEXT.save);
        await answer(TEXT.confirm);
        await click(wrapper, TEXT.runWrite);
        expect(selfTests).toEqual([false, false, true]);
        expect(backendUrls.length).toBeGreaterThan(0);
        expect(new Set(backendUrls)).toEqual(new Set([BACKEND]));
        expect(wrapper.find('.cps-backend__tested').text()).toBe(TEXT.tested);
    });
});

describe('Backend & Status: self-test (spec 4.8)', () => {
    const TESTS: SelfTestTests = [
        { name: 'settings', status: 'ok', message: 'All settings can be read.' },
        { name: 'cache', status: 'fail', message: '<b>The cache folder is not writable.</b>' },
        { name: 'access', status: 'ok', message: 'The admin group is set.' },
    ];

    it('runs the read-only test once on open: every check with its dot, name and message as plain text', async () => {
        const { wrapper, selfTests } = await start({ path: '/settings/backend', selfTest: result(TESTS) });
        expect(selfTests).toEqual([false]);
        expect(checks(wrapper)).toEqual([
            { dot: 'ceu-pill--ok', label: 'OK', name: 'settings', message: 'All settings can be read.' },
            { dot: 'ceu-pill--error', label: 'Fehler', name: 'cache', message: '<b>The cache folder is not writable.</b>' },
            { dot: 'ceu-pill--ok', label: 'OK', name: 'access', message: 'The admin group is set.' },
        ]);
        expect(wrapper.find('.cps-backend__selftest b').exists()).toBe(false);
        expect(wrapper.find('.cps-backend__passed').text()).toBe('2 von 3 Prüfungen bestanden.');
        expect(wrapper.find('.cps-backend__version').text()).toBe('Backend-Version: 0.1.7');
        expect(wrapper.text()).not.toContain('English summary');
    });

    it('the write test runs only on its own button, with an explanation', async () => {
        const { wrapper, selfTests } = await start({ path: '/settings/backend' });
        expect(wrapper.find('.cps-backend__write-help').text()).toBe(TEXT.writeHelp);
        await click(wrapper, TEXT.runAgain);
        expect(selfTests).toEqual([false, false]);
        expect(wrapper.find('.cps-backend__selftest').text()).not.toContain(TEXT.withWrite);
        await click(wrapper, TEXT.runWrite);
        expect(selfTests).toEqual([false, false, true]);
        expect(checks(wrapper).map((c) => c.name)).toContain('write');
        expect(wrapper.find('.cps-backend__selftest').text()).toContain(TEXT.withWrite);
    });

    it.each([TEXT.runAgain, TEXT.runWrite])('„%s“ renews the session inside the click (spec 7.2) before asking', async (label) => {
        const { wrapper, session, selfTests } = await start({ path: '/settings/backend' });
        const fresh = vi.spyOn(session, 'ensureFresh');
        clickNow(wrapper, label);
        expect(fresh).toHaveBeenCalledTimes(1);
        await settle();
        expect(selfTests).toHaveLength(2);
    });

    it('a failed renewal sends nothing', async () => {
        const { wrapper, session, selfTests } = await start({ path: '/settings/backend' });
        vi.spyOn(session, 'ensureFresh').mockRejectedValueOnce(new BackendUnreachable());
        await click(wrapper, TEXT.runWrite);
        expect(selfTests).toEqual([false]);
        expect(wrapper.find('.cps-backend__error').text()).toContain(TEXT.unreachable);
    });

    it('a closed renewal popup shows no error of its own (the session banner asks)', async () => {
        const { wrapper, session } = await start({ path: '/settings/backend' });
        vi.spyOn(session, 'ensureFresh').mockRejectedValueOnce(new PopupClosed());
        await click(wrapper, TEXT.runAgain);
        expect(wrapper.find('.cps-backend__error').exists()).toBe(false);
    });

    it('both buttons are disabled while a test runs', async () => {
        const slow = deferred<{ version: string; summary: string; tests: SelfTestTests }>();
        let calls = 0;
        const { wrapper, selfTests } = await start({ path: '/settings/backend', selfTest: () => (calls++ === 0 ? result(TESTS)() : slow.promise) });
        clickNow(wrapper, TEXT.runAgain);
        await settle();
        expect(disabled(wrapper, TEXT.runAgain)).toBe(true);
        expect(disabled(wrapper, TEXT.runWrite)).toBe(true);
        clickNow(wrapper, TEXT.runWrite);
        await settle();
        expect(selfTests).toEqual([false, false]);
        slow.resolve({ version: '0.1.0', summary: '', tests: TESTS });
        await settle();
        expect(disabled(wrapper, TEXT.runAgain)).toBe(false);
    });

    it('a failing run says why (role=alert), with the technical detail as plain text under „Details“', async () => {
        const problem = new BackendProblem('misconfigured', 500);
        problem.detail = '<i>JWT_SECRET</i> is too short';
        const { wrapper } = await start({ path: '/settings/backend', selfTest: () => Promise.reject(problem) });
        const error = wrapper.find('.cps-backend__error');
        expect(error.attributes('role')).toBe('alert');
        expect(error.text()).toContain('Der Dienst ist noch nicht richtig eingerichtet.');
        expect(error.find('details p').text()).toBe('<i>JWT_SECRET</i> is too short');
        expect(error.find('i').exists()).toBe(false);
        expect(button(wrapper, TEXT.runAgain)).toBeDefined();
    });

    describe('reconnect after a failed self-test', () => {
        const link = (w: VueWrapper) => w.find('.cps-backend__selftest a[href="/settings/setup"]');
        const failing: SelfTestTests = [{ name: 'Service user', status: 'fail', message: 'gone' }];
        const passing: SelfTestTests = [{ name: 'Service user', status: 'ok', message: 'fine' }];

        it('a failed check offers the operator to reconnect, and says when it helps', async () => {
            const { wrapper } = await start({ path: '/settings/backend', operator: true, selfTest: result(failing) });
            expect(link(wrapper).text()).toBe('Backend neu verbinden');
            expect(wrapper.find('.cps-backend__reconnect').text()).toContain('Wenn es den Dienstnutzer oder den OAuth-Client nicht mehr gibt');
            // An outage nobody can explain may be a takeover: new secrets must not go there (operator guide).
            expect(wrapper.find('.cps-backend__reconnect').text()).toContain('prüf zuerst, ob jemand Fremdes Zugriff auf den Server hat');
        });

        it('a run that fails altogether offers it too', async () => {
            const { wrapper } = await start({ path: '/settings/backend', operator: true, selfTest: () => Promise.reject(new BackendProblem('misconfigured', 500)) });
            expect(link(wrapper).exists()).toBe(true);
        });

        it('not when every check passes, and it goes once a new run passes', async () => {
            let calls = 0;
            const { wrapper } = await start({ path: '/settings/backend', operator: true, selfTest: () => result(calls++ === 0 ? failing : passing)() });
            expect(link(wrapper).exists()).toBe(true);
            await click(wrapper, TEXT.runAgain);
            expect(link(wrapper).exists()).toBe(false);
        });

        it('a failed write test offers it although the read-only run passed', async () => {
            const { wrapper } = await start({ path: '/settings/backend', operator: true, selfTest: (write) => result(write ? failing : passing)() });
            expect(link(wrapper).exists()).toBe(false);
            await click(wrapper, TEXT.runWrite);
            expect(link(wrapper).exists()).toBe(true);
        });

        it('an admin who is no operator can’t reconnect and gets no link', async () => {
            const { wrapper } = await start({ path: '/settings/backend', selfTest: result(failing) });
            expect(checks(wrapper)).toHaveLength(1);
            expect(link(wrapper).exists()).toBe(false);
        });
    });

    it('updates the overview’s pill: coming back to „Einstellungen“ shows this result without asking again', async () => {
        const { wrapper, router, selfTests } = await start({ path: '/settings/backend', selfTest: result(TESTS) });
        await router.push('/settings');
        await settle();
        expect(selfTests).toEqual([false]);
        const card = wrapper.findAll('main .ceu-linkcard').find((c) => c.find('.ceu-linkcard__title').text() === TEXT.title)!;
        expect(card.find('.ceu-pill').text()).toBe('⚠ 1 Problem');
    });

    it('a write run leaves the overview’s pill with the read-only result and asks nothing more', async () => {
        const { wrapper, router, selfTests } = await start({
            path: '/settings/backend',
            selfTest: (write) => result(write ? [...TESTS.slice(0, 1), { name: 'write', status: 'fail', message: 'x' }, { name: 'w2', status: 'fail', message: 'y' }] : [TESTS[0]!])(),
        });
        await click(wrapper, TEXT.runWrite);
        expect(selfTests).toEqual([false, true]);
        await router.push('/settings');
        await settle();
        expect(selfTests).toEqual([false, true]);
        const card = wrapper.findAll('main .ceu-linkcard').find((c) => c.find('.ceu-linkcard__title').text() === TEXT.title)!;
        expect(card.find('.ceu-pill').text()).toBe('✓');
    });

    it('token-expired on a click: renewed once and retried once, then the result shows', async () => {
        let calls = 0;
        const { wrapper, auth, selfTests } = await start({
            path: '/settings/backend',
            selfTest: () => (++calls === 2 ? Promise.reject(new BackendProblem('token-expired', 401)) : result(TESTS)()),
        });
        const renew = vi.spyOn(auth, 'loginInPopup').mockResolvedValue(undefined);
        await click(wrapper, TEXT.runAgain);
        expect(renew).toHaveBeenCalledTimes(1);
        expect(selfTests).toEqual([false, false, false]);
        expect(checks(wrapper)).toHaveLength(3);
        expect(wrapper.find('.cps-backend__error').exists()).toBe(false);
    });

    it.each([
        [true, false],
        [false, true],
    ])('a token problem on a click while renewal is needed (%s): error shown %s', async (needsRenewal, shown) => {
        let calls = 0;
        const { wrapper, session } = await start({
            path: '/settings/backend',
            selfTest: () => (++calls === 1 ? result(TESTS)() : Promise.reject(new BackendProblem('invalid-token', 401))),
        });
        // The session would otherwise answer invalid-token with a page login; here only the page's reaction counts.
        vi.spyOn(session, 'call').mockImplementation((fn) => fn());
        session.needsRenewal.value = needsRenewal;
        await click(wrapper, TEXT.runAgain);
        expect(wrapper.find('.cps-backend__error').exists()).toBe(shown);
    });

    it('invalid-token on a click while the address is changed: the renewal banner instead of a page login, the input kept, „Prüft …“ settles', async () => {
        let calls = 0;
        const { wrapper, auth } = await start({
            path: '/settings/backend',
            selfTest: () => (++calls === 1 ? result(TESTS)() : Promise.reject(new BackendProblem('invalid-token', 401))),
        });
        const pageLogin = vi.spyOn(auth, 'startPageLogin');
        await type(wrapper, NEW);
        await click(wrapper, TEXT.runAgain);
        expect(pageLogin).not.toHaveBeenCalled();
        expect(button(wrapper, TEXT.renew)).toBeDefined();
        expect(input(wrapper).element.value).toBe(NEW);
        expect(wrapper.text()).not.toContain(TEXT.running);
        expect(disabled(wrapper, TEXT.runAgain)).toBe(false);
        expect(wrapper.find('.cps-backend__error').exists()).toBe(false);
    });

    it('invalid-token on a click with nothing changed: the session’s page login; refused by the loop guard, „Prüft …“ settles', async () => {
        let calls = 0;
        const { wrapper, auth } = await start({
            path: '/settings/backend',
            selfTest: () => (++calls === 1 ? result(TESTS)() : Promise.reject(new BackendProblem('invalid-token', 401))),
        });
        // A page login just completed: the session refuses a second one (loop guard) instead of leaving the page.
        const pageLogin = vi.spyOn(auth, 'startPageLogin');
        vi.spyOn(auth, 'recentPageLogin').mockReturnValue(true);
        await click(wrapper, TEXT.runAgain);
        expect(pageLogin).not.toHaveBeenCalled();
        expect(button(wrapper, TEXT.renew)).toBeUndefined();
        expect(wrapper.text()).not.toContain(TEXT.running);
    });

    it('stops reporting unsaved input once the page is left with it discarded', async () => {
        let calls = 0;
        const { wrapper, auth, router } = await start({
            path: '/settings/backend',
            selfTest: () => (++calls === 1 ? result(TESTS)() : Promise.reject(new BackendProblem('invalid-token', 401))),
        });
        const pageLogin = vi.spyOn(auth, 'startPageLogin').mockReturnValue(new Promise<never>(() => undefined));
        await type(wrapper, NEW);
        // Left with the address still typed: the leave question, answered „Verwerfen“.
        void router.push('/settings');
        await settle();
        await answer(TEXT.discard);
        expect(router.currentRoute.value.path).toBe('/settings');
        await router.push('/settings/backend');
        await settle();
        await click(wrapper, TEXT.runAgain);
        expect(pageLogin).toHaveBeenCalledTimes(1);
    });

    it('runs on open only once, even when the role comes and goes again', async () => {
        const { session, selfTests } = await start({ path: '/settings/backend' });
        session.admin.value = false;
        await settle();
        session.admin.value = true;
        await settle();
        expect(selfTests).toEqual([false]);
    });

    it('a run still pending when the page is left writes nothing into the overview’s cache', async () => {
        const slow = deferred<{ version: string; summary: string; tests: SelfTestTests }>();
        let calls = 0;
        const { router, selfTests } = await start({ path: '/settings/backend', selfTest: () => (calls++ === 0 ? slow.promise : result(TESTS)()) });
        await router.push('/');
        await settle();
        slow.resolve({ version: '0.1.0', summary: '', tests: TESTS });
        await settle();
        await router.push('/settings');
        await settle();
        expect(selfTests).toEqual([false, false]);
    });
});

describe('Backend & Status: stored and typed backend address', () => {
    const ODD = 'https://pw.example%2eevil.com';

    it('a stored address whose host the browser rewrites: the tested line names the real host', async () => {
        const { wrapper } = await start({ path: '/settings/backend', settings: { ...SETTINGS, backendUrl: ODD } });
        const line = wrapper.find('.cps-backend__tested');
        expect(line.text()).toContain(ODD);
        expect(line.find('.cps-backend__real-host bdi').text()).toBe('pw.example.evil.com');
    });

    it('no real-host note for an address the browser uses as written (case aside)', async () => {
        const { wrapper } = await start({ path: '/settings/backend', settings: { ...SETTINGS, backendUrl: 'https://PW.example' } });
        expect(wrapper.find('.cps-backend__real-host').exists()).toBe(false);
    });

    it('the dialog’s „Bisher“ names the real host of such a stored address', async () => {
        const { wrapper, router, changeElsewhere } = await start({ path: '/settings' });
        await changeElsewhere({ backendUrl: ODD });
        await router.push('/settings/backend');
        await settle();
        await type(wrapper, NEW);
        await click(wrapper, TEXT.save);
        const detail = dialog()!.querySelector('.ceu-confirm__subject-detail')!.textContent!;
        expect(detail).toContain(ODD);
        expect(detail).toContain('pw.example.evil.com');
    });

    it('a stored invisible address is shown with its field error; Save stays off and nothing is written', async () => {
        const odd = 'https://pw\u200B.example';
        const { wrapper, writes } = await start({ path: '/settings/backend', settings: { ...SETTINGS, backendUrl: odd } });
        expect(input(wrapper).element.value).toBe(odd);
        expect(fieldError(wrapper).text()).toBe(TEXT.errors.invisible);
        expect(disabled(wrapper, TEXT.save)).toBe(true);
        expect(writes).toEqual([]);
    });

    it('a successful save reloads the app’s settings', async () => {
        const { wrapper, storeReads } = await start({ path: '/settings/backend' });
        await type(wrapper, NEW);
        const before = storeReads.settings;
        await click(wrapper, TEXT.save);
        await answer(TEXT.confirm);
        expect(storeReads.settings).toBe(before + 1);
    });

    it('the reload note goes while the field is changed again, and its button reloads the page', async () => {
        const reloadPage = vi.fn();
        const { wrapper } = await start({ path: '/settings/backend', reloadPage });
        await type(wrapper, NEW);
        await click(wrapper, TEXT.save);
        await answer(TEXT.confirm);
        expect(wrapper.find('.cps-backend__reload').exists()).toBe(true);
        await type(wrapper, 'https://drei.example');
        expect(wrapper.find('.cps-backend__reload').exists()).toBe(false);
        await type(wrapper, NEW);
        await wrapper.find('.cps-backend__reload button').trigger('click');
        expect(reloadPage).toHaveBeenCalledTimes(1);
    });

    it('nothing on this page fetches anything itself: a typed or saved address is never contacted', async () => {
        const fetch = vi.spyOn(globalThis, 'fetch');
        const { wrapper } = await start({ path: '/settings/backend' });
        await type(wrapper, NEW);
        await click(wrapper, TEXT.runAgain);
        await click(wrapper, TEXT.save);
        await answer(TEXT.confirm);
        await click(wrapper, TEXT.runWrite);
        expect(fetch).not.toHaveBeenCalled();
    });
});
