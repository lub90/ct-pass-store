/**
 * App layer (mounted): „Zugriff“ (spec 4.7): the warning, the users and admins groups, the machine clients with
 * removal, and the stored entries the backend can't use („falsch konfiguriert“, USER DECISION 2026-11-14).
 */
import type { VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACCESS, ACCESS_ID, ENCRYPTION_ID, ME, ORIGIN, SETTINGS_ID, STORE_ID, answer, button, cleanup, click, dialog, permissions, settle, start } from './settings-harness';
import { CtForbiddenError, CtHttpError, type CtApi } from 'ct-utils';
import { changesFor } from '../../setup/rights';
import { keyFingerprint } from '../../admin/machine-clients';
import { ConflictError, InvalidValueError } from '../../model/errors';

afterEach(cleanup);

const TEXT = {
    title: 'Zugriff',
    warning: 'Wer hier etwas ändern kann, hat Zugriff auf alle Passwörter. Halt diesen Kreis sehr klein.',
    missingRight: 'Dir fehlt in ChurchTools das Recht „edit custom data“ auf die Kategorie „access“.',
    membersHint: 'Mitglieder verwaltest du in ChurchTools.',
    open: 'In ChurchTools öffnen ↗',
    change: 'Gruppe ändern',
    users: 'Nutzer',
    admins: 'Admins',
    canRead: 'darf lesen',
    stillActive: 'Das Backend verwendet die aktiven Clients unten trotzdem. Entfernen kannst du sie auch jetzt.',
    brokenIntro: 'Diese Einträge kann das Backend nicht verwenden; es schaltet sie ab. Entferne sie und leg den Client bei Bedarf neu an.',
    noRemove: 'Solange die Zugriffsdaten keine gültige Revision haben, lässt sich hier nichts entfernen.',
    notSaved: 'Der Zugriff wurde nicht gespeichert: Ein Wert ist ungültig oder kollidiert mit einem falsch konfigurierten Eintrag. Prüf die Liste unter „Zugriff“.',
    retry: 'Erneut versuchen',
    reload: 'Neu laden',
    removed: '✓ Entfernt. Wirkt innerhalb von 5 Minuten.',
    dupHint: 'Diese ID kommt mehrmals vor. Ist keiner dieser Einträge gewollt, entferne alle mit dieser ID.',
    setupFix: 'Hier lassen sie sich nicht reparieren.',
    askFix: 'Hier lassen sie sich nicht reparieren. Wende dich an jemanden, der die Einrichtung ausführen darf.',
    edit: 'Bearbeiten',
    remove: 'Entfernen',
    add: '+ Client hinzufügen',
    cancel: 'Abbrechen',
    within5: 'Wirkt innerhalb von 5 Minuten.',
    removeTitle: 'Client entfernen?',
    brokenTitle: 'Falsch konfiguriert',
    brokenRemoveTitle: 'Eintrag entfernen?',
    conflict: 'Jemand hat die Einstellungen inzwischen geändert. Lade neu, um die Änderungen zu sehen.',
    empty: 'Noch keine Clients. Füg einen hinzu, wenn ein Dienst wie ein WLAN-RADIUS-Server Passwörter lesen soll.',
    creatorNote: 'Ein Client bleibt gültig, wenn die Person, die ihn angelegt hat, die Gemeinde verlässt oder kein Admin mehr ist. Entferne Clients, die niemand mehr braucht.',
};

const key = (n: number) => Buffer.alloc(32, n).toString('base64');
const client = (id: string, name: string, keys: string[], extra: Record<string, unknown> = {}) => ({ id, name, publicKeys: keys, permissions: ['entries:read'], createdAt: '2026-11-01', ...extra });
const GROUPS = [
    { id: 40, name: 'CtPassStore Nutzer', memberIds: [ME, 2, 3], inactiveMemberIds: [4] },
    { id: 41, name: 'CtPassStore Admins', memberIds: [ME] },
    { id: 42, name: 'CtPassStore API', memberIds: [9] },
];
const PERSONS = [
    { id: 2, firstName: 'Bert', lastName: 'B' },
    { id: 3, firstName: 'Cleo', lastName: 'C' },
    { id: 4, firstName: 'Dora', lastName: 'D' },
    { id: 9, firstName: 'Service', lastName: 'User' },
];
const open = (o: Parameters<typeof start>[0]) => start({ groups: GROUPS, viewGroupIds: [40], persons: PERSONS, ...o, path: o.path });
const access = (machineClients: unknown[]) => ({ ...ACCESS, machineClients });

const group = (w: VueWrapper, role: 'users' | 'admins') => w.find(`[data-role="${role}"]`);
const row = (w: VueWrapper, id: string) => w.find(`[data-client-id="${id}"]`);
const broken = (w: VueWrapper) => w.findAll('.cps-access__broken-entry');
const rowButton = (w: ReturnType<typeof row>, text: string) => w.findAll('button').find((b) => b.text() === text);

describe('Zugriff (spec 4.7)', () => {
    it('without edit custom data on access and no admin: names the right, reads nothing', async () => {
        const { wrapper, storeReads, router } = await open({ path: '/settings', admin: false, edit: ['settings'] });
        const before = storeReads.access;
        await router.push('/settings/access');
        await settle();
        expect(wrapper.find('main .ceu-banner--warning').text()).toBe(TEXT.missingRight);
        expect(storeReads.access).toBe(before);
        expect(wrapper.find('[data-role]').exists()).toBe(false);
        expect(button(wrapper, TEXT.add)).toBeUndefined();
    });

    it('shows the warning banner and a back link', async () => {
        const { wrapper } = await open({ path: '/settings/access' });
        expect(wrapper.find('h1').text()).toBe(TEXT.title);
        expect(wrapper.find('.cps-access__warning').text()).toContain(TEXT.warning);
        expect(wrapper.find('.cps-access__warning').text()).toContain('Admin-Gruppe');
        expect(wrapper.find('.cps-access__back a[href="/settings"]').text()).toBe('‹ Einstellungen');
    });

    it('shows the users and admins groups with name, active member count, the hint and the link into ChurchTools', async () => {
        const { wrapper } = await open({ path: '/settings/access' });
        const users = group(wrapper, 'users');
        expect(users.find('.cps-access__role').text()).toBe(TEXT.users);
        expect(users.find('.cps-access__group-name').text()).toBe('CtPassStore Nutzer');
        // Only active members count (the inactive one doesn't).
        expect(users.find('.cps-access__group-count').text()).toBe('3 Mitglieder');
        expect(users.text()).toContain(TEXT.membersHint);
        const link = users.find('a.cps-access__group-link');
        expect(link.text()).toBe(TEXT.open);
        expect(link.attributes('href')).toBe(`${ORIGIN}/groups/40/dashboard`);
        expect(link.attributes('target')).toBe('_blank');
        expect(link.attributes('rel')).toBe('noopener noreferrer');
        const admins = group(wrapper, 'admins');
        expect(admins.find('.cps-access__role').text()).toBe(TEXT.admins);
        expect(admins.find('.cps-access__group-name').text()).toBe('CtPassStore Admins');
        expect(admins.find('.cps-access__group-count').text()).toBe('1 Mitglied');
        expect(admins.find('a.cps-access__group-link').attributes('href')).toBe(`${ORIGIN}/groups/41/dashboard`);
        expect(wrapper.find('[data-role="service"]').exists()).toBe(false);
        expect(wrapper.text()).not.toContain('CtPassStore API');
    });

    it('„Gruppe ändern“ is only there for the operator', async () => {
        const { wrapper } = await open({ path: '/settings/access' });
        for (const role of ['users', 'admins'] as const) expect(group(wrapper, role).findAll('button').some((x) => x.text() === TEXT.change)).toBe(false);
    });

    it('a deleted group shows the error with the fix (the operator: „Gruppe ändern“)', async () => {
        const { wrapper } = await open({ path: '/settings/access', groups: GROUPS.filter((g) => g.id !== 41), operator: true });
        const admins = group(wrapper, 'admins');
        const error = admins.find('.cps-access__group-error');
        expect(error.attributes('role')).toBe('alert');
        expect(error.text()).toContain('Die Gruppe mit der ID 41 gibt es in ChurchTools nicht mehr.');
        expect(error.text()).toContain('Ordne mit „Gruppe ändern“ eine andere Gruppe zu.');
        expect(admins.find('.cps-access__group-count').exists()).toBe(false);
        // The other group still shows.
        expect(group(wrapper, 'users').find('.cps-access__group-name').text()).toBe('CtPassStore Nutzer');
    });

    it('a deleted group, for an editor who can’t run the setup: says whom to turn to', async () => {
        const { wrapper } = await open({ path: '/settings/access', groups: GROUPS.filter((g) => g.id !== 40), operator: false });
        const error = group(wrapper, 'users').find('.cps-access__group-error');
        expect(error.text()).toContain('Die Gruppe mit der ID 40 gibt es in ChurchTools nicht mehr.');
        expect(error.text()).toContain('Wende dich an jemanden, der die Einrichtung ausführen darf.');
    });

    it('another ChurchTools failure on a group read: says ChurchTools isn’t answering, no „deleted“ claim', async () => {
        const { wrapper, router, ct } = await open({ path: '/settings' });
        vi.spyOn(ct, 'group').mockRejectedValue(new CtHttpError(500));
        await router.push('/settings/access');
        await settle();
        const error = group(wrapper, 'users').find('.cps-access__group-error');
        expect(error.text()).toBe('ChurchTools antwortet gerade nicht. Versuch es gleich noch einmal.');
    });

    it('a group the person may not see names the missing right', async () => {
        const notMember = [{ ...GROUPS[0]!, memberIds: [2, 3] }, GROUPS[1]!];
        const { wrapper } = await open({ path: '/settings/access', groups: notMember, viewGroupIds: [] });
        const error = group(wrapper, 'users').find('.cps-access__group-error');
        expect(error.text()).toBe('Dir fehlt in ChurchTools das Recht „view group“ auf die Gruppe mit der ID 40.');
        // A member can read their own group (A4).
        expect(group(wrapper, 'admins').find('.cps-access__group-name').text()).toBe('CtPassStore Admins');
    });

    it('lists the machine clients with name, id, permission, number of keys, createdAt, creator and actions', async () => {
        const { wrapper } = await open({
            path: '/settings/access',
            access: access([client('wlan-radius', 'WLAN RADIUS', [key(1), key(2)], { createdBy: ME }), client('other', 'Anderer', [key(3)], { permissions: [], createdBy: 77 })]),
        });
        const radius = row(wrapper, 'wlan-radius');
        expect(radius.find('.cps-access__client-name').text()).toBe('WLAN RADIUS');
        expect(radius.find('.cps-access__client-id').text()).toBe('wlan-radius');
        expect(radius.text()).toContain(TEXT.canRead);
        expect(radius.text()).toContain('2 Schlüssel');
        expect(radius.text()).toContain('angelegt am 2026-11-01 von Anna Admin');
        expect(radius.find('a').attributes('href')).toBe('/settings/access/clients/wlan-radius');
        expect(radius.find('a').text()).toBe(TEXT.edit);
        expect(rowButton(radius, TEXT.remove)).toBeDefined();
        const other = row(wrapper, 'other');
        expect(other.text()).not.toContain(TEXT.canRead);
        expect(other.text()).toContain('darf nichts');
        expect(other.text()).toContain('1 Schlüssel');
        // A creator ChurchTools doesn't show (gone, or not visible): only the id.
        expect(other.text()).toContain('angelegt am 2026-11-01 von Person mit ID 77');
        expect(wrapper.text()).toContain(TEXT.creatorNote);
    });

    it('an empty list says what to do next; „+ Client hinzufügen“ opens the form', async () => {
        const { wrapper, router } = await open({ path: '/settings/access' });
        expect(wrapper.find('.cps-access__clients-empty').text()).toBe(TEXT.empty);
        const add = button(wrapper, TEXT.add)!;
        expect(add.classes()).toContain('ceu-btn--create');
        await click(wrapper, TEXT.add);
        expect(router.currentRoute.value.path).toBe('/settings/access/clients/new');
    });

    it('removing a client asks („Wirkt innerhalb von 5 Minuten.“) as a dangerous step; cancelling writes nothing', async () => {
        const { wrapper, writes } = await open({ path: '/settings/access', access: access([client('wlan-radius', 'WLAN RADIUS', [key(1)])]) });
        rowButton(row(wrapper, 'wlan-radius'), TEXT.remove)!.element.click();
        await settle();
        const d = dialog()!;
        expect(d.querySelector('.ceu-confirm__title')?.textContent).toBe(TEXT.removeTitle);
        // The name isolated (U+2068 … U+2069), so bidi characters in it can't reorder the dialog.
        expect(d.querySelector('.ceu-confirm__subject-name')?.textContent).toBe('\u2068WLAN RADIUS\u2069');
        expect(d.querySelector('.ceu-confirm__subject-detail')?.textContent).toBe('wlan-radius');
        expect(d.querySelector('.ceu-confirm__text')?.textContent).toContain(TEXT.within5);
        expect(d.querySelector('[data-confirm]')?.classList.contains('ceu-btn--danger')).toBe(true);
        await answer(TEXT.cancel);
        expect(writes).toEqual([]);
        expect(row(wrapper, 'wlan-radius').exists()).toBe(true);
    });

    it('confirming removes exactly that client, raises the revision and keeps the rest', async () => {
        const { wrapper, storedAccess } = await open({
            path: '/settings/access',
            access: access([client('one', 'Eins', [key(1)], { note: 'kept' }), client('two', 'Zwei', [key(2)])]),
        });
        rowButton(row(wrapper, 'one'), TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        const stored = await storedAccess();
        expect(stored.revision).toBe(2);
        expect(stored.machineClients).toEqual([client('two', 'Zwei', [key(2)])]);
        expect(stored.groups).toEqual(ACCESS.groups);
        expect(row(wrapper, 'one').exists()).toBe(false);
        expect(wrapper.find('.cps-access__done').text()).toContain(TEXT.within5);
    });

    it('leaving the page while the question is open: confirming afterwards sends nothing', async () => {
        const { wrapper, writes, router } = await open({ path: '/settings/access', access: access([client('one', 'Eins', [key(1)]), { id: 'noname', publicKeys: [key(5)], createdAt: '2026-11-01' }]) });
        for (const target of [() => rowButton(row(wrapper, 'one'), TEXT.remove)!, () => rowButton(broken(wrapper)[0]!, TEXT.remove)!]) {
            target().element.click();
            await settle();
            await router.push('/settings');
            await settle();
            await answer(TEXT.remove);
            expect(writes).toEqual([]);
            await router.push('/settings/access');
            await settle();
        }
    });

    it('asks only once at a time: a second click while the question is open opens no second one', async () => {
        const { wrapper, writes } = await open({ path: '/settings/access', access: access([client('one', 'Eins', [key(1)]), client('two', 'Zwei', [key(2)])]) });
        rowButton(row(wrapper, 'one'), TEXT.remove)!.element.click();
        await settle();
        expect(rowButton(row(wrapper, 'two'), TEXT.remove)!.element.disabled).toBe(true);
        rowButton(row(wrapper, 'two'), TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.cancel);
        expect(dialog()).toBeNull();
        expect(writes).toEqual([]);
    });

    it('a change elsewhere meanwhile: reports the conflict, writes nothing', async () => {
        const { wrapper, writes, changeAccessElsewhere } = await open({ path: '/settings/access', access: access([client('one', 'Eins', [key(1)])]) });
        await changeAccessElsewhere({});
        rowButton(row(wrapper, 'one'), TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        expect(writes).toEqual([]);
        expect(wrapper.find('.cps-access__error').text()).toContain(TEXT.conflict);
    });

    it('names, ids and group names are plain text, never markup or message syntax', async () => {
        const odd = '{x} @:app.name | <b>y</b>';
        const { wrapper } = await open({
            path: '/settings/access',
            groups: [{ ...GROUPS[0]!, name: odd }, GROUPS[1]!],
            access: access([client('odd', odd, [key(1)])]),
        });
        expect(group(wrapper, 'users').find('.cps-access__group-name').text()).toBe(odd);
        expect(row(wrapper, 'odd').find('.cps-access__client-name').text()).toBe(odd);
        expect(wrapper.find('main b').exists()).toBe(false);
    });
});

describe('Zugriff: entries the backend can’t use („falsch konfiguriert“)', () => {
    const noName = { id: 'noname', publicKeys: [key(5)], permissions: ['entries:read'], createdAt: '2026-11-01' };
    const badDate = { id: 'bad-date', name: 'Datum', publicKeys: [key(6)], createdAt: '1.11.2026' };

    it('lists each with index, raw id and the reasons as plain text; not among the clients', async () => {
        const { wrapper } = await open({ path: '/settings/access', access: access([client('good', 'Gut', [key(1)]), noName, 'text', badDate]) });
        expect(wrapper.find('.cps-access__broken').text()).toContain(TEXT.brokenTitle);
        const entries = broken(wrapper);
        expect(entries.map((e) => e.find('.cps-access__broken-name').text())).toEqual(['Eintrag 2: noname', 'Eintrag 3', 'Eintrag 4: bad-date']);
        expect(entries[0]!.text()).toContain('Der Name fehlt.');
        expect(entries[1]!.text()).toContain('Der Eintrag ist kein Objekt.');
        expect(entries[2]!.text()).toContain('Das Anlagedatum fehlt oder ist kein Datum wie 2026-11-01.');
        expect(row(wrapper, 'noname').exists()).toBe(false);
        expect(row(wrapper, 'good').exists()).toBe(true);
    });

    it('shows every reason of a duplicate id and of a shared key', async () => {
        const { wrapper } = await open({ path: '/settings/access', access: access([client('dup', 'A', [key(1)]), client('dup', 'B', [key(2)]), client('xa1', 'X', [key(3)]), client('xa2', 'Y', [key(3)])]) });
        const texts = broken(wrapper).map((e) => e.text());
        expect(texts).toHaveLength(4);
        expect(texts[0]).toContain('Die ID kommt mehrmals vor.');
        expect(texts[1]).toContain('Die ID kommt mehrmals vor.');
        expect(texts[2]).toContain('Ein öffentlicher Schlüssel gehört auch einem anderen Client.');
        expect(texts[3]).toContain('Ein öffentlicher Schlüssel gehört auch einem anderen Client.');
    });

    it('removes one after a dangerous confirm; the others stay unchanged', async () => {
        const { wrapper, storedAccess } = await open({ path: '/settings/access', access: access([client('good', 'Gut', [key(1)]), noName, 'text']) });
        rowButton(broken(wrapper)[0]!, TEXT.remove)!.element.click();
        await settle();
        const d = dialog()!;
        expect(d.querySelector('.ceu-confirm__title')?.textContent).toBe(TEXT.brokenRemoveTitle);
        expect(d.querySelector('.ceu-confirm__text')?.textContent).toContain(TEXT.within5);
        expect(d.querySelector('[data-confirm]')?.classList.contains('ceu-btn--danger')).toBe(true);
        await answer(TEXT.remove);
        const stored = await storedAccess();
        expect(stored.machineClients).toEqual([client('good', 'Gut', [key(1)]), 'text']);
        expect(broken(wrapper).map((e) => e.find('.cps-access__broken-name').text())).toEqual(['Eintrag 2']);
    });

    it('a raw id is shown isolated (bidi) and cut, as text', async () => {
        const long = `‮evil${'x'.repeat(100)}`;
        const { wrapper } = await open({ path: '/settings/access', access: access([{ ...noName, id: long }]) });
        const name = broken(wrapper)[0]!.find('.cps-access__broken-name');
        expect(name.find('bdi').text()).toBe(`${long.slice(0, 40)}…`);
    });

    it('an access value invalid here but used by the backend: lists active and broken clients, removes one changing nothing else', async () => {
        const { wrapper, router, replaceAccess, storedAccess } = await open({ path: '/settings' });
        const value = { ...ACCESS, groups: { ...ACCESS.groups, users: { groupId: 42, createdBySetup: 'x' } }, machineClients: [client('reader', 'Leser', [key(1)]), noName], extra: { a: [1] } };
        await replaceAccess(value);
        await router.push('/settings/access');
        await settle();
        expect(wrapper.find('.cps-access__invalid').text()).toContain('Die gespeicherten Zugriffsdaten sind ungültig');
        expect(wrapper.find('.cps-access__invalid').text()).toContain(TEXT.stillActive);
        const reader = row(wrapper, 'reader');
        expect(reader.find('.cps-access__client-name').text()).toBe('Leser');
        expect(reader.text()).toContain(TEXT.canRead);
        expect(reader.find('a').exists()).toBe(false);
        expect(broken(wrapper).map((e) => e.find('.cps-access__broken-name').text())).toEqual(['Eintrag 2: noname']);
        expect(wrapper.find('[data-role]').exists()).toBe(false);
        expect(button(wrapper, TEXT.add)).toBeUndefined();
        rowButton(reader, TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        expect(await storedAccess()).toEqual({ ...value, machineClients: [noName], revision: 2 });
        expect(row(wrapper, 'reader').exists()).toBe(false);
    });

    it.each([[-1], [2 ** 53]])('an invalid value with a revision out of range (%s): lists everything, removes nothing', async (revision) => {
        const { wrapper, router, replaceAccess } = await open({ path: '/settings' });
        await replaceAccess({ ...ACCESS, revision, machineClients: [client('reader', 'Leser', [key(1)]), noName] });
        await router.push('/settings/access');
        await settle();
        expect(row(wrapper, 'reader').exists()).toBe(true);
        expect(rowButton(row(wrapper, 'reader'), TEXT.remove)).toBeUndefined();
        expect(rowButton(broken(wrapper)[0]!, TEXT.remove)).toBeUndefined();
        expect(wrapper.find('.cps-access__invalid').text()).toContain(TEXT.noRemove);
        expect(wrapper.find('.cps-access__invalid').text()).not.toContain(TEXT.stillActive);
        expect(wrapper.find('.cps-access__broken').text()).toContain(TEXT.noRemove);
        expect(wrapper.find('.cps-access__broken').text()).not.toContain(TEXT.brokenIntro);
    });

    it('a planted reader in a value with a revision that is no integer: removable, everything else unchanged', async () => {
        const { wrapper, router, replaceAccess, storedAccess } = await open({ path: '/settings' });
        const value = { ...ACCESS, revision: 'x', groups: 'broken', machineClients: [client('reader', 'Leser', [key(1)])] };
        await replaceAccess(value);
        await router.push('/settings/access');
        await settle();
        expect(wrapper.find('.cps-access__invalid').text()).toContain(TEXT.stillActive);
        rowButton(row(wrapper, 'reader'), TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        expect(await storedAccess()).toEqual({ ...value, machineClients: [], revision: 1 });
    });

    it('an invalid value: the creator of an active client is named, isolated', async () => {
        const { wrapper, router, replaceAccess } = await open({ path: '/settings' });
        await replaceAccess({ ...ACCESS, groups: 'broken', machineClients: [client('reader', 'Leser', [key(1)], { createdBy: ME })] });
        await router.push('/settings/access');
        await settle();
        const created = row(wrapper, 'reader').find('.cps-access__created');
        expect(created.text()).toBe('angelegt am 2026-11-01 von Anna Admin');
        expect(created.find('bdi').text()).toBe('Anna Admin');
    });

    it('a stale entry (changed elsewhere, revision raised) is not dropped: conflict, nothing written', async () => {
        const { wrapper, writes, changeAccessElsewhere } = await open({ path: '/settings/access', access: access([noName]) });
        await changeAccessElsewhere({ machineClients: [{ ...noName, id: 'other' }] });
        rowButton(broken(wrapper)[0]!, TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        expect(writes).toEqual([]);
        expect(wrapper.find('.cps-access__error').text()).toContain(TEXT.conflict);
    });
});

const fp = (n: number) => keyFingerprint(new Uint8Array(32).fill(n));
const noNameEntry = { id: 'noname', publicKeys: [key(5)], permissions: ['entries:read'], createdAt: '2026-11-01' };

describe('Zugriff: removing the right entry', () => {
    it('removing the second of three removes exactly that one', async () => {
        const one = client('one', 'Eins', [key(1)]);
        const three = client('three', 'Drei', [key(3)]);
        const { wrapper, storedAccess } = await open({ path: '/settings/access', access: access([one, client('two', 'Zwei', [key(2)]), three]) });
        rowButton(row(wrapper, 'two'), TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        expect((await storedAccess()).machineClients).toEqual([one, three]);
    });

    it('removes a broken entry without an id (by index and the entry as read)', async () => {
        const { wrapper, storedAccess } = await open({ path: '/settings/access', access: access(['text', noNameEntry]) });
        rowButton(broken(wrapper)[0]!, TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        expect((await storedAccess()).machineClients).toEqual([noNameEntry]);
    });

    it('the question for a broken entry names „Eintrag N“ and its raw id (cut to 40, isolated); none without an id', async () => {
        const long = `${'y'.repeat(50)}`;
        const { wrapper } = await open({ path: '/settings/access', access: access(['text', { ...noNameEntry, id: long }]) });
        rowButton(broken(wrapper)[1]!, TEXT.remove)!.element.click();
        await settle();
        expect(dialog()!.querySelector('.ceu-confirm__subject-name')?.textContent).toBe('Eintrag 2');
        expect(dialog()!.querySelector('.ceu-confirm__subject-detail')?.textContent).toBe(`\u2068${'y'.repeat(40)}…\u2069`);
        await answer(TEXT.cancel);
        rowButton(broken(wrapper)[0]!, TEXT.remove)!.element.click();
        await settle();
        expect(dialog()!.querySelector('.ceu-confirm__subject-name')?.textContent).toBe('Eintrag 1');
        expect(dialog()!.querySelector('.ceu-confirm__subject-detail')).toBeNull();
        await answer(TEXT.cancel);
    });

    it('every row shows a fingerprint per key and names in <bdi>, for active and broken entries', async () => {
        const { wrapper } = await open({
            path: '/settings/access',
            access: access([client('one', 'Ei\u202Ens', [key(1), key(2)]), { ...client('dup', 'Look', [key(3), 'nope']), id: 'dup' }, client('dup', 'Alike', [key(4)])]),
        });
        const one = row(wrapper, 'one');
        expect(one.find('bdi.cps-access__client-name').text()).toBe('Ei\u202Ens');
        expect(one.findAll('.cps-access__fingerprints code').map((c) => c.text())).toEqual([fp(1), fp(2)]);
        const entries = broken(wrapper);
        expect(entries[0]!.find('bdi.cps-access__broken-label').text()).toBe('Look');
        expect(entries[0]!.findAll('.cps-access__fingerprints code').map((c) => c.text())).toEqual([fp(3), 'ungültig']);
        expect(entries[1]!.findAll('.cps-access__fingerprints code').map((c) => c.text())).toEqual([fp(4)]);
        expect(entries[1]!.text()).toContain(TEXT.canRead);
        expect(entries[1]!.text()).toContain('angelegt am 2026-11-01');
    });

    it('removing one of two entries with the same id names the other, which it would turn on, and suggests removing both', async () => {
        const { wrapper } = await open({ path: '/settings/access', access: access([client('dup', 'Echt', [key(1)]), client('dup', 'Planted', [key(2)])]) });
        rowButton(broken(wrapper)[0]!, TEXT.remove)!.element.click();
        await settle();
        const text = dialog()!.querySelector('.ceu-confirm__text')?.textContent ?? '';
        expect(text).toContain(TEXT.dupHint);
        expect(text).toContain(`Danach schaltet das Backend frei: „\u2068Planted\u2069“ (ID \u2068dup\u2069, darf lesen, Schlüssel ${fp(2)}).`);
        await answer(TEXT.cancel);
    });

    it('removing one of two clients sharing a key names the other; removing an unrelated one names nobody', async () => {
        const { wrapper } = await open({ path: '/settings/access', access: access([client('aaa', 'A', [key(1)]), client('bbb', 'B', [key(1)]), client('ccc', 'C', [key(3)])]) });
        rowButton(broken(wrapper)[1]!, TEXT.remove)!.element.click();
        await settle();
        let text = dialog()!.querySelector('.ceu-confirm__text')?.textContent ?? '';
        expect(text).toContain('„\u2068A\u2069“ (ID \u2068aaa\u2069');
        expect(text).not.toContain(TEXT.dupHint);
        await answer(TEXT.cancel);
        rowButton(row(wrapper, 'ccc'), TEXT.remove)!.element.click();
        await settle();
        text = dialog()!.querySelector('.ceu-confirm__text')?.textContent ?? '';
        expect(text).not.toContain('Danach schaltet');
        await answer(TEXT.cancel);
    });
});

describe('Zugriff: page states and outcomes', () => {
    it('a failed read shows the error with a retry that reads again', async () => {
        const { wrapper, router, store } = await open({ path: '/settings' });
        const real = store.readAccess.bind(store);
        vi.spyOn(store, 'readAccess').mockRejectedValueOnce(new CtHttpError(500)).mockImplementation(real);
        await router.push('/settings/access');
        await settle();
        expect(wrapper.find('.ceu-status--error').text()).toBe('ChurchTools antwortet gerade nicht. Versuch es gleich noch einmal.');
        await click(wrapper, TEXT.retry);
        expect(wrapper.find('.ceu-status--error').exists()).toBe(false);
        expect(group(wrapper, 'users').exists()).toBe(true);
    });

    it('a 403 on the read names the right on access', async () => {
        const { wrapper, router, store } = await open({ path: '/settings' });
        vi.spyOn(store, 'readAccess').mockRejectedValue(new CtForbiddenError('x', 'view custom data'));
        await router.push('/settings/access');
        await settle();
        expect(wrapper.find('.ceu-status--error').text()).toBe('Dir fehlt in ChurchTools das Recht „view custom data“ auf die Kategorie „access“.');
    });

    it.each([
        ['missing', { state: 'missing' }, 'Es sind noch keine Zugriffsdaten gespeichert. Die Erweiterung muss zuerst eingerichtet werden.'],
        ['newer', { state: 'newer', schema: 3 }, 'Die gespeicherten Zugriffsdaten stammen von einer neueren Version. Bitte aktualisiere die Erweiterung.'],
    ])('%s: says so, shows nothing else', async (_n, result, text) => {
        const { wrapper, router, store } = await open({ path: '/settings' });
        vi.spyOn(store, 'readAccess').mockResolvedValue(result as never);
        await router.push('/settings/access');
        await settle();
        expect(wrapper.find('.ceu-status--empty').text()).toBe(text);
        expect(wrapper.find('[data-role]').exists()).toBe(false);
    });

    it('a removal that fails otherwise than by a conflict shows the reason, no „Entfernt“', async () => {
        const { wrapper, store } = await open({ path: '/settings/access', access: access([client('one', 'Eins', [key(1)])]) });
        vi.spyOn(store, 'removeClients').mockRejectedValue(new InvalidValueError(['x']));
        rowButton(row(wrapper, 'one'), TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        expect(wrapper.find('.cps-access__error').text()).toBe(TEXT.notSaved);
        expect(wrapper.find('.cps-access__done').exists()).toBe(false);
    });

    it.each([
        [true, 'setupFix'],
        [false, 'askFix'],
    ] as const)('an invalid value lists its issues and the fix (setup-capable: %s)', async (operator, fix) => {
        const { wrapper, router, replaceAccess } = await open({ path: '/settings', operator });
        await replaceAccess({ ...ACCESS, groups: 'broken' });
        await router.push('/settings/access');
        await settle();
        const banner = wrapper.find('.cps-access__invalid');
        expect(banner.findAll('li').map((li) => li.text())).toEqual([expect.stringContaining('groups')]);
        expect(banner.text()).toContain(TEXT[fix]);
    });

    it('a conflict, then „Neu laden“, then a removal: „Entfernt“ and no conflict any more', async () => {
        const { wrapper, changeAccessElsewhere, storedAccess } = await open({ path: '/settings/access', access: access([client('one', 'Eins', [key(1)])]) });
        await changeAccessElsewhere({});
        rowButton(row(wrapper, 'one'), TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        expect(wrapper.find('.cps-access__error').text()).toContain(TEXT.conflict);
        await click(wrapper, TEXT.reload);
        expect(wrapper.find('.cps-access__error').exists()).toBe(false);
        rowButton(row(wrapper, 'one'), TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        expect(wrapper.find('.cps-access__done').text()).toBe(TEXT.removed);
        expect(wrapper.find('.cps-access__error').exists()).toBe(false);
        expect((await storedAccess()).machineClients).toEqual([]);
    });

    it('unknown permissions dropped from a client are listed (they go with the next save), entry issues are not repeated', async () => {
        const { wrapper } = await open({ path: '/settings/access', access: access([client('star', 'Stern', [key(1)], { permissions: ['entries:read', '*'] }), noNameEntry]) });
        const banner = wrapper.find('.cps-access__dropped');
        expect(banner.findAll('li').map((li) => li.text())).toEqual(['machineClients.0.permissions: unknown permission dropped']);
        expect(banner.text()).toContain('Beim nächsten Speichern wird er entfernt.');
    });

    it('a removal leaves unknown permissions of other clients as stored', async () => {
        const star = client('star', 'Stern', [key(1)], { permissions: ['entries:read', '*'] });
        const { wrapper, storedAccess } = await open({ path: '/settings/access', access: access([star, client('two', 'Zwei', [key(2)])]) });
        rowButton(row(wrapper, 'two'), TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        expect((await storedAccess()).machineClients).toEqual([star]);
    });
});

describe('Zugriff: guards and details (minors)', () => {
    it('a removal confirmed after the value changed elsewhere (revision raised) is refused by the store: nothing sent', async () => {
        const { wrapper, writes, changeAccessElsewhere } = await open({ path: '/settings/access', access: access([client('one', 'Eins', [key(1)])]) });
        await changeAccessElsewhere({});
        rowButton(row(wrapper, 'one'), TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        rowButton(row(wrapper, 'one'), TEXT.remove)!.element.click();
        await settle();
        button(wrapper, TEXT.reload)!.element.click();
        await settle();
        await answer(TEXT.remove);
        expect(writes).toEqual([]);
    });

    it('broken entries’ buttons are disabled while a question is open', async () => {
        const { wrapper } = await open({ path: '/settings/access', access: access([noNameEntry, 'text']) });
        rowButton(broken(wrapper)[0]!, TEXT.remove)!.element.click();
        await settle();
        expect(rowButton(broken(wrapper)[1]!, TEXT.remove)!.element.disabled).toBe(true);
        await answer(TEXT.cancel);
    });

    it('a group answer of an older read arriving last changes nothing', async () => {
        const held: ((g: { id: number; name: string; memberCount: number }) => void)[] = [];
        const { wrapper, router, ct, changeAccessElsewhere } = await open({ path: '/settings', access: access([client('one', 'Eins', [key(1)])]) });
        const real = ct.group.bind(ct);
        vi.spyOn(ct, 'group')
            .mockImplementationOnce(() => new Promise((resolve) => held.push(resolve)))
            .mockImplementationOnce(() => new Promise((resolve) => held.push(resolve)))
            .mockImplementation(real);
        await router.push('/settings/access');
        await settle();
        expect(group(wrapper, 'users').find('.cps-access__group-loading').text()).toBe('Lade …');
        await changeAccessElsewhere({});
        rowButton(row(wrapper, 'one'), TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        await click(wrapper, TEXT.reload);
        expect(group(wrapper, 'users').find('.cps-access__group-name').text()).toBe('CtPassStore Nutzer');
        for (const resolve of held) resolve({ id: 40, name: 'STALE', memberCount: 0 });
        await settle();
        expect(group(wrapper, 'users').find('.cps-access__group-name').text()).toBe('CtPassStore Nutzer');
        expect(group(wrapper, 'admins').find('.cps-access__group-name').text()).toBe('CtPassStore Admins');
    });

    it.each([['x'], [0], [-1], [1.5], [{}]])('an invalid createdBy (%j) shows no creator and reads no person', async (createdBy) => {
        const { wrapper, router, ct } = await open({ path: '/settings', access: access([client('one', 'Eins', [key(1)], { createdBy })]) });
        const person = vi.spyOn(ct, 'person');
        await router.push('/settings/access');
        await settle();
        expect(row(wrapper, 'one').find('.cps-access__created').text()).toBe('angelegt am 2026-11-01');
        expect(person).not.toHaveBeenCalled();
    });

    it('a creator ChurchTools shows without a name is listed by id', async () => {
        const { wrapper } = await open({ path: '/settings/access', persons: [...PERSONS, { id: 8, firstName: '', lastName: '' }], groups: [...GROUPS, { id: 50, name: 'G', memberIds: [ME, 8] }], access: access([client('one', 'Eins', [key(1)], { createdBy: 8 })]) });
        expect(row(wrapper, 'one').find('.cps-access__created').text()).toBe('angelegt am 2026-11-01 von Person mit ID 8');
    });

    it.each([
        ['not-an-object', 'text', 'Der Eintrag ist kein Objekt.'],
        ['invalid-id', { ...noNameEntry, name: 'n', id: 'AB' }, 'Die ID muss 3 bis 40 Zeichen a–z, 0–9 oder - haben.'],
        ['missing-name', noNameEntry, 'Der Name fehlt.'],
        ['invalid-created-at', { ...noNameEntry, name: 'n', createdAt: 'x' }, 'Das Anlagedatum fehlt oder ist kein Datum wie 2026-11-01.'],
        ['no-keys', { ...noNameEntry, name: 'n', publicKeys: [] }, 'Es ist kein öffentlicher Schlüssel eingetragen.'],
        ['invalid-key', { ...noNameEntry, name: 'n', publicKeys: ['nope'] }, 'Ein öffentlicher Schlüssel ist ungültig.'],
        ['invalid-permissions', { ...noNameEntry, name: 'n', permissions: 'x' }, 'Die Berechtigungen sind keine Liste.'],
    ])('reason %s in words', async (_reason, entry, text) => {
        const { wrapper } = await open({ path: '/settings/access', access: access([entry]) });
        expect(broken(wrapper)[0]!.find('.cps-access__reasons').text()).toBe(text);
    });

    it('reasons duplicate-id and shared-key in words', async () => {
        const { wrapper } = await open({ path: '/settings/access', access: access([client('dup', 'A', [key(1)]), client('dup', 'B', [key(2)]), client('kk1', 'C', [key(3)]), client('kk2', 'D', [key(3)])]) });
        const reasons = broken(wrapper).map((e) => e.find('.cps-access__reasons').text());
        expect(reasons).toEqual(['Die ID kommt mehrmals vor.', 'Die ID kommt mehrmals vor.', 'Ein öffentlicher Schlüssel gehört auch einem anderen Client.', 'Ein öffentlicher Schlüssel gehört auch einem anderen Client.']);
    });

    it('no status dot on the groups for a person who isn’t the operator (the check reads rights only operators may read)', async () => {
        const { wrapper } = await open({ path: '/settings/access' });
        for (const role of ['users', 'admins'] as const) expect(group(wrapper, role).find('.ceu-pill').exists()).toBe(false);
    });
});

describe('Zugriff: look-alike removal, unknown permissions, cut names and stale creator answers', () => {
    it('a removal sends the entry as read: swapped look-alikes (same id, revision unchanged) are refused', async () => {
        const echt = client('dup', 'Echt', [key(1)]);
        const planted = client('dup', 'Planted', [key(2)]);
        const { wrapper, writes, replaceAccess, storedAccess } = await open({ path: '/settings/access', access: access([echt, planted]) });
        await replaceAccess(access([planted, echt]));
        rowButton(broken(wrapper)[1]!, TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        expect(writes).toEqual([]);
        expect(wrapper.find('.cps-access__error').text()).toContain(TEXT.conflict);
        expect((await storedAccess()).machineClients).toEqual([planted, echt]);
    });

    it('an entry with only unknown permissions reads as „darf nichts“, in the row and in the question', async () => {
        const { wrapper } = await open({ path: '/settings/access', access: access([client('dup', 'Echt', [key(1)]), client('dup', 'Stern', [key(2)], { permissions: ['*'] })]) });
        expect(broken(wrapper)[1]!.text()).toContain('darf nichts');
        expect(broken(wrapper)[1]!.text()).not.toContain(TEXT.canRead);
        rowButton(broken(wrapper)[0]!, TEXT.remove)!.element.click();
        await settle();
        expect(dialog()!.querySelector('.ceu-confirm__text')?.textContent).toContain(`„\u2068Stern\u2069“ (ID \u2068dup\u2069, darf nichts, Schlüssel ${fp(2)})`);
        await answer(TEXT.cancel);
    });

    it('the „schaltet frei“ list cuts names and ids to 40', async () => {
        const longId = `a${'b'.repeat(39)}`;
        const longName = 'N'.repeat(55);
        const { wrapper } = await open({ path: '/settings/access', access: access([client(longId, 'Echt', [key(1)]), client(longId, longName, [key(2)])]) });
        rowButton(broken(wrapper)[0]!, TEXT.remove)!.element.click();
        await settle();
        const text = dialog()!.querySelector('.ceu-confirm__text')?.textContent ?? '';
        expect(text).toContain(`„\u2068${'N'.repeat(40)}…\u2069“ (ID \u2068${longId}\u2069`);
        await answer(TEXT.cancel);
    });

    it('a broken entry: a 5000-character name and a createdAt with U+202E are cut and isolated; a real date is plain', async () => {
        const odd = { id: 'odd', name: 'n'.repeat(5000), publicKeys: [], createdAt: `2026\u202E${'x'.repeat(100)}` };
        const { wrapper } = await open({ path: '/settings/access', access: access([odd, noNameEntry]) });
        const first = broken(wrapper)[0]!;
        expect(first.find('bdi.cps-access__broken-label').text()).toBe(`${'n'.repeat(60)}…`);
        const created = first.find('.cps-access__created');
        expect(created.find('bdi').text()).toBe(`2026\u202E${'x'.repeat(55)}…`);
        expect(created.text()).toBe(`angelegt am 2026\u202E${'x'.repeat(55)}…`);
        expect(broken(wrapper)[1]!.find('.cps-access__created').text()).toBe('angelegt am 2026-11-01');
        expect(broken(wrapper)[1]!.find('.cps-access__created bdi').exists()).toBe(false);
    });

    it('a creator answer of an older read arriving last changes nothing', async () => {
        const held: ((p: { id: number; name: string }) => void)[] = [];
        const { wrapper, router, ct, changeAccessElsewhere } = await open({ path: '/settings', access: access([client('one', 'Eins', [key(1)], { createdBy: ME })]) });
        const real = ct.person.bind(ct);
        vi.spyOn(ct, 'person')
            .mockImplementationOnce(() => new Promise((resolve) => held.push(resolve)))
            .mockImplementation(real);
        await router.push('/settings/access');
        await settle();
        await changeAccessElsewhere({});
        rowButton(row(wrapper, 'one'), TEXT.remove)!.element.click();
        await settle();
        await answer(TEXT.remove);
        await click(wrapper, TEXT.reload);
        expect(row(wrapper, 'one').find('.cps-access__created').text()).toBe('angelegt am 2026-11-01 von Anna Admin');
        for (const resolve of held) resolve({ id: ME, name: 'STALE' });
        await settle();
        expect(row(wrapper, 'one').find('.cps-access__created').text()).toBe('angelegt am 2026-11-01 von Anna Admin');
    });
});

describe('Zugriff for admins without edit rights (wizard spec 3.1: read-only)', () => {
    it('shows the groups and clients, but no action', async () => {
        const { wrapper } = await open({ path: '/settings/access', admin: true, edit: ['settings'], access: access([client('wlan-radius', 'WLAN RADIUS', [key(1)])]) });
        expect(wrapper.find('main .ceu-banner--warning').text()).not.toContain(TEXT.missingRight);
        expect(group(wrapper, 'users').find('.cps-access__group-name').text()).toBe('CtPassStore Nutzer');
        expect(row(wrapper, 'wlan-radius').find('.cps-access__client-name').text()).toBe('WLAN RADIUS');
        for (const text of [TEXT.remove, TEXT.add, TEXT.change]) expect(button(wrapper, text)).toBeUndefined();
        expect(row(wrapper, 'wlan-radius').find('a').exists()).toBe(false);
    });
});

// --- The rights status (16.4) and „Gruppe ändern“ (16.5), for the operator ---

const OAUTH = [{ id: 5, identifier: 'oauth-client-1' }];
const ROLES = [
    { id: 400, groupId: 40, isDefault: true },
    { id: 410, groupId: 41, isDefault: true },
    { id: 430, groupId: 43, isDefault: true },
    { id: 440, groupId: 44, isDefault: true },
];
const MORE_GROUPS = [...GROUPS, { id: 43, name: 'Gemeinde', memberIds: [2] }, { id: 44, name: 'Leitung', memberIds: [3] }];
const CATEGORIES = { settings: SETTINGS_ID, access: ACCESS_ID, encryptionSettings: ENCRYPTION_ID, passwordStore: STORE_ID };
const ALL_IDS = Object.values(CATEGORIES);
/** The operator with O1 on all four categories (as after the setup). */
const OPERATOR = { ...permissions({ operator: true }), 'view custom category': ALL_IDS, 'view custom data': ALL_IDS, 'create custom data': ALL_IDS, 'edit custom data': ALL_IDS, 'delete custom data': ALL_IDS };

async function tableIds(ct: CtApi) {
    return { catalog: await ct.permissionDefinitions(), categories: CATEGORIES, oauthClientId: 5, usersGroupId: 40, departmentIds: [] };
}

/** The operator's page, after the setup granted the table on the stored groups (users 40, admins 41). */
async function operatorPage(o: Partial<Parameters<typeof start>[0]> = {}, before?: (h: Awaited<ReturnType<typeof start>>) => Promise<void>) {
    const h = await open({ path: '/settings', operator: true, permissions: OPERATOR, categories: ['settings', 'access', 'encryptionSettings', 'passwordStore'], groups: MORE_GROUPS, viewGroupIds: [40, 43, 44], groupRoles: ROLES, oauthClients: OAUTH, ...o });
    const ids = await tableIds(h.fakeCt);
    await h.fakeCt.applyPermissions([...changesFor('users', { kind: 'group', roleIds: [400] }, ids), ...changesFor('admins', { kind: 'group', roleIds: [410] }, ids)]);
    await before?.(h);
    await h.router.push('/settings/access');
    await settle();
    return h;
}

/** Text without the bidi isolates around names. */
const plain = (text: string) => text.replace(/[\u2068\u2069]/g, '');
const status = (w: VueWrapper, role: 'users' | 'admins') => group(w, role).find('.cps-access__status');
const panel = (w: VueWrapper) => w.find('.cps-groupchange');
const pendingBox = (w: VueWrapper) => w.find('.cps-pendingchange');

async function openChange(w: VueWrapper, role: 'users' | 'admins'): Promise<void> {
    group(w, role).findAll('button').find((b) => b.text() === TEXT.change)!.element.click();
    await settle();
}
async function chooseExisting(w: VueWrapper, id: number): Promise<void> {
    await panel(w).find<HTMLInputElement>('input[type="radio"][value="existing"]').setValue(true);
    const input = panel(w).find<HTMLInputElement>('input[inputmode="numeric"]');
    await input.setValue(String(id));
    await input.trigger('change');
    await settle();
}

describe('Zugriff: rights status dots (16.4)', () => {
    it('ok for the users; the admins show rule 6 as a warning, with the finding listed', async () => {
        const { wrapper } = await operatorPage();
        expect(status(wrapper, 'users').find('.ceu-pill').classes()).toContain('ceu-pill--ok');
        expect(status(wrapper, 'users').find('.ceu-pill').text()).toBe('Rechte in Ordnung');
        const admins = status(wrapper, 'admins');
        expect(admins.find('.ceu-pill').classes()).toContain('ceu-pill--warning');
        expect(admins.find('.ceu-pill').text()).toBe('1 Hinweis');
        expect(admins.find('.cps-access__findings').text()).toContain('Ob eine Rolle der Admin-Gruppe (z. B. Leitung) Mitglieder hinzufügen darf');
    });

    it('a missing right is a fail, naming the right', async () => {
        const { wrapper } = await operatorPage({}, async (h) => {
            const ids = await tableIds(h.fakeCt);
            await h.fakeCt.applyPermissions([{ domainType: 'group_role', domainId: 400, operation: 'delete', authId: ids.catalog.get('ctpassstore:view')! }]);
        });
        const users = status(wrapper, 'users');
        expect(users.find('.ceu-pill').classes()).toContain('ceu-pill--error');
        expect(users.find('.ceu-pill').text()).toBe('1 Problem');
        expect(users.find('.cps-access__findings').text()).toContain('Es fehlt das Recht „ctpassstore:view“.');
    });

    it('statuses that hide the own login name are a warning for both groups, naming them isolated', async () => {
        const masterdata = { statuses: ['Gast', 'Freund', 'Mitglied'].map((name, id) => ({ id, name })), departments: [{ id: 1, name: 'B' }], campuses: [{ id: 0, name: 'C' }] };
        const { wrapper } = await operatorPage({ masterdata }, async (h) => {
            const authId = (await h.fakeCt.permissionDefinitions()).get('churchdb:security level view own data')!;
            await h.fakeCt.applyPermissions([0, 1].map((domainId) => ({ domainType: 'status' as const, domainId, operation: 'delete' as const, authId, dataId: [1] })));
        });
        const isolated = (name: string) => `\u2068${name}\u2069`;
        const users = status(wrapper, 'users');
        expect(users.find('.ceu-pill').classes()).toContain('ceu-pill--warning');
        expect(users.find('.cps-access__findings').text()).toContain(
            `Diese Status geben das Recht „churchdb:security level view own data“ nicht: ${isolated('Gast')}, ${isolated('Freund')}. Ob Mitglieder dieser Gruppe betroffen sind, konnte nicht geprüft werden.`,
        );
        expect(status(wrapper, 'admins').find('.ceu-pill').text()).toBe('2 Hinweise');
    });

    it('rights that can’t be read: says it couldn’t check them instead of ok', async () => {
        const { wrapper } = await operatorPage({}, async (h) => {
            vi.spyOn(h.ct, 'permissionDefinitions').mockRejectedValue(new CtHttpError(500));
        });
        expect(status(wrapper, 'users').find('.ceu-pill').text()).toBe('Nicht geprüft');
        expect(status(wrapper, 'users').find('.ceu-pill').classes()).toContain('ceu-pill--neutral');
    });
});

describe('Zugriff: „Gruppe ändern“ (16.5)', () => {
    it('the plan lists what the new group gets and the only rights the old one loses; deleting is offered unticked', async () => {
        const { wrapper } = await operatorPage();
        await openChange(wrapper, 'users');
        await chooseExisting(wrapper, 43);
        expect(panel(wrapper).text()).toContain('Gemeinde');
        await click(wrapper, 'Plan anzeigen');
        const grant = plain(panel(wrapper).find('.cps-groupchange__grant').text());
        expect(grant).toContain('„Gemeinde“');
        for (const right of ['ctpassstore:view', 'ctpassstore:view custom category (settings)', 'ctpassstore:view custom data (settings)', 'churchcore:login to external system (OAuth-Client des Backends)', 'Admins: churchgroup:view group (Nutzer-Gruppe)']) expect(grant).toContain(right);
        const revoke = plain(panel(wrapper).find('.cps-groupchange__revoke').text());
        expect(revoke).toContain('„CtPassStore Nutzer“');
        expect(revoke).toContain('alle anderen bleiben');
        expect(revoke).toContain('churchcore:login to external system (OAuth-Client des Backends)');
        const remove = panel(wrapper).find<HTMLInputElement>('.cps-groupchange__delete input[type="checkbox"]');
        expect(remove.element.checked).toBe(false);
        expect(plain(panel(wrapper).find('.cps-groupchange__delete').text())).toContain('„CtPassStore Nutzer“');
        // Who would go with it (40 has Anna, Bert and Cleo active).
        expect(panel(wrapper).find('.cps-groupchange__delete').text()).toContain('Sie hat derzeit 3 Mitglieder.');
        // Names are isolated (bidi).
        expect(panel(wrapper).find('.cps-groupchange__grant').text()).toContain('„\u2068Gemeinde\u2069“');
    });

    it('admins: the delete offer names the old group’s member count', async () => {
        const { wrapper } = await operatorPage();
        await openChange(wrapper, 'admins');
        await chooseExisting(wrapper, 44);
        await click(wrapper, 'Plan anzeigen');
        expect(panel(wrapper).find('.cps-groupchange__delete').text()).toContain('Sie hat derzeit ein Mitglied.');
    });

    it('a member count that can’t be read: says so next to the delete offer', async () => {
        const { wrapper } = await operatorPage({}, async (h) => {
            const members = h.ct.groupMembers.bind(h.ct);
            vi.spyOn(h.ct, 'groupMembers').mockImplementation((id) => (id === 41 ? Promise.reject(new CtHttpError(500)) : members(id)));
        });
        await openChange(wrapper, 'admins');
        await chooseExisting(wrapper, 44);
        await click(wrapper, 'Plan anzeigen');
        expect(panel(wrapper).find('.cps-groupchange__delete').text()).toContain('Wie viele Mitglieder sie hat, ließ sich nicht prüfen.');
    });

    it('no delete option for an old group the setup didn’t create', async () => {
        const { wrapper } = await operatorPage({ access: { ...ACCESS, groups: { ...ACCESS.groups, users: { groupId: 40, createdBySetup: false } } } });
        await openChange(wrapper, 'users');
        await chooseExisting(wrapper, 43);
        await click(wrapper, 'Plan anzeigen');
        expect(panel(wrapper).find('.cps-groupchange__delete').exists()).toBe(false);
    });

    it('users: warns with the number of people who lose access', async () => {
        const { wrapper } = await operatorPage();
        await openChange(wrapper, 'users');
        await chooseExisting(wrapper, 43);
        await click(wrapper, 'Plan anzeigen');
        // 40 has Anna, Bert and Cleo; 43 only Bert.
        expect(panel(wrapper).find('.cps-groupchange__warning').text()).toContain('2 Personen verlieren damit den Zugriff auf CtPassStore.');
    });

    it('refuses the other role’s group', async () => {
        const { wrapper } = await operatorPage();
        await openChange(wrapper, 'users');
        await chooseExisting(wrapper, 41);
        expect(panel(wrapper).text()).toContain('Diese Gruppe ist schon für die andere Rolle eingetragen.');
        expect(button(wrapper, 'Plan anzeigen')!.element.disabled).toBe(true);
    });

    it('carrying it out writes grant → access → revoke → delete, then shows the new group', async () => {
        const h = await operatorPage();
        const order: string[] = [];
        const apply = h.ct.applyPermissions.bind(h.ct);
        vi.spyOn(h.ct, 'applyPermissions').mockImplementation((changes) => (order.push(changes[0]!.operation === 'save' ? 'grant' : 'revoke'), apply(changes)));
        const remove = h.ct.deleteGroup.bind(h.ct);
        vi.spyOn(h.ct, 'deleteGroup').mockImplementation((id) => (order.push(`delete ${id}`), remove(id)));
        const save = h.store.saveAccess.bind(h.store);
        vi.spyOn(h.store, 'saveAccess').mockImplementation((...args) => (order.push('access'), save(...args)));
        await openChange(h.wrapper, 'users');
        await chooseExisting(h.wrapper, 43);
        await click(h.wrapper, 'Plan anzeigen');
        await panel(h.wrapper).find<HTMLInputElement>('.cps-groupchange__delete input[type="checkbox"]').setValue(true);
        await click(h.wrapper, 'Gruppe jetzt ändern');
        expect(order).toEqual(['grant', 'access', 'revoke', 'delete 40', 'access']);
        expect(((await h.storedAccess()).groups as Record<string, unknown>).users).toEqual({ groupId: 43, createdBySetup: false });
        expect(h.wrapper.find('.cps-access__done').text()).toBe('✓ Gruppe geändert.');
        expect(group(h.wrapper, 'users').find('.cps-access__group-name').text()).toBe('Gemeinde');
        expect(panel(h.wrapper).exists()).toBe(false);
    });

    it('a new admin group: the operator is listed as always a member and can’t be removed', async () => {
        const { wrapper } = await operatorPage();
        await openChange(wrapper, 'admins');
        expect(panel(wrapper).find<HTMLInputElement>('input[type="text"]').element.value).toBe('CtPassStore Admins');
        const members = panel(wrapper).findAll('.cps-groupchange__members li');
        expect(members.map((m) => m.text())).toEqual([expect.stringContaining('Anna Admin')]);
        expect(members[0]!.text()).toContain('immer dabei');
        expect(members[0]!.find('button').exists()).toBe(false);
    });

    it('admins: an existing group without the operator warns, asks to type its name; cancelling writes nothing', async () => {
        const h = await operatorPage();
        const apply = vi.spyOn(h.ct, 'applyPermissions');
        await openChange(h.wrapper, 'admins');
        await chooseExisting(h.wrapper, 44);
        await click(h.wrapper, 'Plan anzeigen');
        expect(panel(h.wrapper).find('.cps-groupchange__warning').text()).toContain('Du bist kein Mitglied dieser Gruppe.');
        await click(h.wrapper, 'Gruppe jetzt ändern');
        const d = dialog()!;
        expect(d.querySelector('.ceu-confirm__text')?.textContent).toContain('verlierst du damit deine Admin-Rechte');
        expect(d.querySelector<HTMLButtonElement>('[data-confirm]')!.disabled).toBe(true);
        await answer('Abbrechen');
        expect(apply).not.toHaveBeenCalled();
        expect(((await h.storedAccess()).groups as Record<string, { groupId: number }>).admins!.groupId).toBe(41);
    });

    it('admins: typing the group name carries it out and keeps the operator a member (W11)', async () => {
        const h = await operatorPage();
        await openChange(h.wrapper, 'admins');
        await chooseExisting(h.wrapper, 44);
        await click(h.wrapper, 'Plan anzeigen');
        await click(h.wrapper, 'Gruppe jetzt ändern');
        const input = dialog()!.querySelector<HTMLInputElement>('input')!;
        input.value = 'Leitung';
        input.dispatchEvent(new Event('input'));
        await settle();
        dialog()!.querySelector<HTMLButtonElement>('[data-confirm]')!.click();
        await settle();
        expect(((await h.storedAccess()).groups as Record<string, { groupId: number }>).admins!.groupId).toBe(44);
        expect(h.fakeCt.memberRoles(44).map((m) => m.personId)).toEqual([ME]);
    });

    it('the operator check fails right before writing: nothing is written, and it says why', async () => {
        const h = await operatorPage();
        const apply = vi.spyOn(h.ct, 'applyPermissions');
        await openChange(h.wrapper, 'users');
        await chooseExisting(h.wrapper, 43);
        await click(h.wrapper, 'Plan anzeigen');
        vi.spyOn(h.ct, 'globalPermissions').mockResolvedValue({ ...OPERATOR, 'create custom category': false });
        await click(h.wrapper, 'Gruppe jetzt ändern');
        const alert = panel(h.wrapper).find('[role="alert"]').text();
        expect(alert).toContain('Du erfüllst die Voraussetzungen für die Einrichtung nicht mehr');
        expect(alert).toContain('Es wurde nichts geändert.');
        expect(apply).not.toHaveBeenCalled();
        expect(((await h.storedAccess()).groups as Record<string, { groupId: number }>).users!.groupId).toBe(40);
    });

    it('a failed grant stops before access: says how far it got', async () => {
        const h = await operatorPage();
        vi.spyOn(h.ct, 'applyPermissions').mockRejectedValue(new CtHttpError(500));
        await openChange(h.wrapper, 'users');
        await chooseExisting(h.wrapper, 43);
        await click(h.wrapper, 'Plan anzeigen');
        await click(h.wrapper, 'Gruppe jetzt ändern');
        expect(panel(h.wrapper).find('[role="alert"]').text()).toContain('„Rechte vergeben“');
        expect(((await h.storedAccess()).groups as Record<string, { groupId: number }>).users!.groupId).toBe(40);
    });

    it('a name typed for a new group is plain text', async () => {
        const { wrapper } = await operatorPage();
        await openChange(wrapper, 'users');
        await panel(wrapper).find<HTMLInputElement>('input[type="text"]').setValue('<b>{x}</b>');
        await click(wrapper, 'Plan anzeigen');
        expect(panel(wrapper).find('.cps-groupchange__grant').text()).toContain('<b>{x}</b>');
        expect(panel(wrapper).find('.cps-groupchange__grant b').exists()).toBe(false);
    });
});

describe('Zugriff: „Gruppe ändern“ after a failure', () => {
    async function runTo43(h: Awaited<ReturnType<typeof operatorPage>>, remove = false): Promise<void> {
        await openChange(h.wrapper, 'users');
        await chooseExisting(h.wrapper, 43);
        await click(h.wrapper, 'Plan anzeigen');
        if (remove) await panel(h.wrapper).find<HTMLInputElement>('.cps-groupchange__delete input[type="checkbox"]').setValue(true);
        await click(h.wrapper, 'Gruppe jetzt ändern');
    }
    const usersGroupId = async (h: Awaited<ReturnType<typeof operatorPage>>) => ((await h.storedAccess()).groups as Record<string, { groupId: number; createdBySetup: boolean }>).users!;

    /** The change stops after the `access` write: `applyPermissions` or `deleteGroup` fails until `repair()`. */
    function breakAfterAccess(h: Awaited<ReturnType<typeof operatorPage>>, what: 'revoke' | 'delete'): () => void {
        const apply = h.ct.applyPermissions.bind(h.ct);
        const spy =
            what === 'revoke'
                ? vi.spyOn(h.ct, 'applyPermissions').mockImplementation((c) => (c[0]!.operation === 'save' ? apply(c) : Promise.reject(new CtHttpError(500))))
                : vi.spyOn(h.ct, 'deleteGroup').mockRejectedValue(new CtHttpError(500));
        return () => spy.mockRestore();
    }

    it('a failed revoke: the page shows the open change with the step that failed, and finishes it from there', async () => {
        const h = await operatorPage();
        const repair = breakAfterAccess(h, 'revoke');
        await runTo43(h);
        expect(panel(h.wrapper).exists()).toBe(false);
        expect(group(h.wrapper, 'users').find('.cps-access__group-name').text()).toBe('Gemeinde');
        expect(plain(pendingBox(h.wrapper).text())).toContain('„CtPassStore Nutzer“ (ID 40)');
        expect(pendingBox(h.wrapper).find('[role="alert"]').text()).toContain('„Rechte entziehen“');
        expect((await usersGroupId(h)).groupId).toBe(43);
        repair();
        await click(h.wrapper, 'Wechsel abschließen');
        expect(h.wrapper.find('.cps-access__done').text()).toBe('✓ Gruppe geändert.');
        expect(pendingBox(h.wrapper).exists()).toBe(false);
        const view = (await h.fakeCt.permissionDefinitions()).get('ctpassstore:view')!;
        expect((await h.fakeCt.domainPermissions('group_role', 400)).some((r) => r.authId === view)).toBe(false);
    });

    it('a failed delete: the open change offers it again, after a question that names the group', async () => {
        const h = await operatorPage();
        const repair = breakAfterAccess(h, 'delete');
        await runTo43(h, true);
        expect(pendingBox(h.wrapper).find('[role="alert"]').text()).toContain('„Alte Gruppe löschen“');
        repair();
        await click(h.wrapper, 'Abschließen und Gruppe löschen');
        await answer('Abschließen und Gruppe löschen');
        await expect(h.fakeCt.groupDetails(40)).rejects.toMatchObject({ status: 404 });
        expect(h.wrapper.find('.cps-access__done').text()).toBe('✓ Gruppe geändert.');
    });

    it('a failed last save: the page shows the open change, not „still the old group“', async () => {
        const h = await operatorPage();
        const save = h.store.saveAccess.bind(h.store);
        vi.spyOn(h.store, 'saveAccess').mockImplementation((next, ...rest) => (next.pendingGroupChange ? save(next, ...rest) : Promise.reject(new CtHttpError(500))));
        await runTo43(h);
        expect(panel(h.wrapper).exists()).toBe(false);
        expect(pendingBox(h.wrapper).find('[role="alert"]').text()).toContain('„Wechsel abschließen“');
    });

    it('cancelling after a failed try reads the page again (the write may have reached ChurchTools)', async () => {
        const h = await operatorPage();
        const save = h.store.saveAccess.bind(h.store);
        vi.spyOn(h.store, 'saveAccess').mockImplementationOnce(async (...args) => {
            await save(...args);
            throw new CtHttpError(504);
        });
        await runTo43(h);
        expect(panel(h.wrapper).exists()).toBe(true);
        await click(h.wrapper, 'Abbrechen');
        expect(group(h.wrapper, 'users').find('.cps-access__group-name').text()).toBe('Gemeinde');
        expect(pendingBox(h.wrapper).exists()).toBe(true);
    });

    it('a failure after creating the new group: the retry reuses it instead of creating a second one', async () => {
        const h = await operatorPage();
        const create = vi.spyOn(h.ct, 'createGroup');
        const apply = h.ct.applyPermissions.bind(h.ct);
        let fail = true;
        vi.spyOn(h.ct, 'applyPermissions').mockImplementation((c) => (fail ? ((fail = false), Promise.reject(new CtHttpError(500))) : apply(c)));
        await openChange(h.wrapper, 'users');
        await panel(h.wrapper).find<HTMLInputElement>('input[type="text"]').setValue('Neue Nutzer');
        await click(h.wrapper, 'Plan anzeigen');
        await click(h.wrapper, 'Gruppe jetzt ändern');
        expect(plain(panel(h.wrapper).find('[role="alert"]').text())).toContain('„Neue Nutzer“ ist schon angelegt');
        await click(h.wrapper, 'Plan anzeigen');
        await click(h.wrapper, 'Gruppe jetzt ändern');
        expect(create).toHaveBeenCalledTimes(1);
        const stored = await usersGroupId(h);
        expect(stored.createdBySetup).toBe(true);
        expect(stored.groupId).toBe(await create.mock.results[0]!.value);
    });
});

describe('Zugriff: an open group change (spec 16.5)', () => {
    /** What an interrupted change of the users group from 40 to 43 leaves, as a new session finds it. */
    const stored = (pendingGroupChange: unknown, users = 43) => ({ ...ACCESS, groups: { ...ACCESS.groups, users: { groupId: users, createdBySetup: false } }, pendingGroupChange });
    const REVOKE = { role: 'users', oldGroupId: 40, deleteOld: false };
    const DELETE = { role: 'users', oldGroupId: 40, deleteOld: true };
    const changeButtons = (w: VueWrapper) => w.findAll('button').filter((b) => b.text() === TEXT.change);

    it.each([
        ['users', 40, 'CtPassStore Nutzer', 'Nutzer'],
        ['admins', 42, 'CtPassStore API', 'Admins'],
    ] as const)('names the old group of the %s role after a page load and blocks another change', async (role, oldGroupId, name, label) => {
        const h = await operatorPage({ access: stored({ role, oldGroupId, deleteOld: false }), viewGroupIds: [40, 42, 43, 44] });
        const text = plain(pendingBox(h.wrapper).text());
        expect(text).toContain(`„${name}“ (ID ${oldGroupId})`);
        expect(text).toContain(`„${label}“`);
        expect(text).toContain('CtPassStore-Rechte');
        expect(text).not.toContain('gelöscht');
        expect(changeButtons(h.wrapper).map((b) => b.attributes('disabled') !== undefined)).toEqual([true, true]);
    });

    it('without an open change there is no such box', async () => {
        const h = await operatorPage();
        expect(pendingBox(h.wrapper).exists()).toBe(false);
        expect(changeButtons(h.wrapper).map((b) => b.attributes('disabled') !== undefined)).toEqual([false, false]);
    });

    it('finishes without a question when nothing is deleted', async () => {
        const h = await operatorPage({ access: stored(REVOKE) });
        await click(h.wrapper, 'Wechsel abschließen');
        expect(dialog()).toBeNull();
        expect(await h.storedAccess()).not.toHaveProperty('pendingGroupChange');
        expect((await h.fakeCt.groupDetails(40)).id).toBe(40);
        expect(h.wrapper.find('.cps-access__done').text()).toBe('✓ Gruppe geändert.');
        expect(changeButtons(h.wrapper).every((b) => b.attributes('disabled') === undefined)).toBe(true);
    });

    it('asks before deleting, with the group’s name, ID and members; cancelling writes nothing', async () => {
        const h = await operatorPage({ access: stored(DELETE) });
        const apply = vi.spyOn(h.ct, 'applyPermissions');
        const remove = vi.spyOn(h.ct, 'deleteGroup');
        expect(pendingBox(h.wrapper).text()).toContain('gelöscht');
        await click(h.wrapper, 'Abschließen und Gruppe löschen');
        const question = plain(dialog()!.textContent ?? '');
        expect(question).toContain('CtPassStore Nutzer');
        expect(question).toContain('ID 40');
        expect(question).toContain('3 Mitglieder');
        expect(dialog()!.querySelector('[data-confirm]')!.className).toContain('danger');
        await answer('Abbrechen');
        expect(apply).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(await h.storedAccess()).toHaveProperty('pendingGroupChange', DELETE);
    });

    it('can keep the group instead of deleting it', async () => {
        const h = await operatorPage({ access: stored(DELETE) });
        const remove = vi.spyOn(h.ct, 'deleteGroup');
        await click(h.wrapper, 'Abschließen, Gruppe behalten');
        expect(remove).not.toHaveBeenCalled();
        expect(await h.storedAccess()).not.toHaveProperty('pendingGroupChange');
        const view = (await h.fakeCt.permissionDefinitions()).get('ctpassstore:view')!;
        expect((await h.fakeCt.domainPermissions('group_role', 400)).some((r) => r.authId === view)).toBe(false);
    });

    it('a group that is gone already is named by its ID and finished without a question', async () => {
        const h = await operatorPage({ access: stored(DELETE), groups: MORE_GROUPS.filter((g) => g.id !== 40), groupRoles: ROLES.filter((r) => r.groupId !== 40) });
        expect(pendingBox(h.wrapper).text()).toContain('ID 40');
        await click(h.wrapper, 'Wechsel abschließen');
        expect(await h.storedAccess()).not.toHaveProperty('pendingGroupChange');
    });

    it.each([
        ['not answering', () => new CtHttpError(500)],
        ['no right', () => new CtForbiddenError('no', 'view group')],
    ])('a group whose members can’t be read (%s) is still deleted only after the question', async (_what, error) => {
        const h = await operatorPage({ access: stored(DELETE) }, (x) => {
            const read = x.ct.group.bind(x.ct);
            vi.spyOn(x.ct, 'group').mockImplementation((id) => (id === 40 ? Promise.reject(error()) : read(id)));
            return Promise.resolve();
        });
        const remove = vi.spyOn(h.ct, 'deleteGroup');
        // The name comes from the group itself, without its members.
        expect(plain(pendingBox(h.wrapper).text())).toContain('„CtPassStore Nutzer“ (ID 40)');
        await click(h.wrapper, 'Abschließen und Gruppe löschen');
        const question = plain(dialog()!.textContent ?? '');
        expect(question).toContain('ID 40');
        expect(question).toContain('Wie viele Mitglieder sie hat, ließ sich nicht prüfen.');
        await answer('Abbrechen');
        expect(remove).not.toHaveBeenCalled();
    });

    it('a group that can’t be read at all is named by its ID, and still deleted only after the question', async () => {
        const h = await operatorPage({ access: stored(DELETE) }, (x) => {
            const hidden = () => Promise.reject(new CtForbiddenError('no', 'view group'));
            const read = x.ct.group.bind(x.ct);
            vi.spyOn(x.ct, 'group').mockImplementation((id) => (id === 40 ? hidden() : read(id)));
            vi.spyOn(x.ct, 'groupDetails').mockImplementation(hidden);
            return Promise.resolve();
        });
        expect(pendingBox(h.wrapper).text()).toContain('mit der ID 40');
        await click(h.wrapper, 'Abschließen und Gruppe löschen');
        expect(dialog()!.textContent).toContain('ID 40');
        await answer('Abbrechen');
        expect(await h.storedAccess()).toHaveProperty('pendingGroupChange', DELETE);
    });

    it('no delete without the question, also when access changes after the page was read', async () => {
        const h = await operatorPage({ access: stored(DELETE, 40) });
        const remove = vi.spyOn(h.ct, 'deleteGroup');
        const now = await h.store.readAccess();
        if (now.state !== 'ok') throw new Error('not ok');
        await h.store.saveAccess({ ...now.value, groups: { ...now.value.groups, users: { groupId: 43, createdBySetup: false } } }, now.value.revision);
        await click(h.wrapper, 'Wechsel abschließen');
        expect(dialog()).toBeNull();
        expect(remove).not.toHaveBeenCalled();
        expect((await h.fakeCt.groupDetails(40)).id).toBe(40);
    });

    it('leaving the page with the question open: confirming then writes nothing', async () => {
        const h = await operatorPage({ access: stored(DELETE) });
        const remove = vi.spyOn(h.ct, 'deleteGroup');
        await click(h.wrapper, 'Abschließen und Gruppe löschen');
        await h.router.push('/settings');
        await settle();
        dialog()?.querySelector<HTMLButtonElement>('[data-confirm]')?.click();
        await settle();
        expect(remove).not.toHaveBeenCalled();
        expect(await h.storedAccess()).toHaveProperty('pendingGroupChange', DELETE);
    });

    it.each([
        ['another change is stored now', async (h: Awaited<ReturnType<typeof operatorPage>>) => {
            const now = await h.store.readAccess();
            if (now.state !== 'ok') throw new Error('not ok');
            await h.store.saveAccess({ ...now.value, pendingGroupChange: { role: 'admins', oldGroupId: 44, deleteOld: false } }, now.value.revision);
        }, 'inzwischen anderswo geändert'],
        ['a conflict on the last save', (h: Awaited<ReturnType<typeof operatorPage>>) => Promise.resolve(void vi.spyOn(h.store, 'saveAccess').mockRejectedValue(new ConflictError(9))), 'inzwischen anderswo geändert'],
        ['an unknown OAuth client', (h: Awaited<ReturnType<typeof operatorPage>>) => Promise.resolve(void vi.spyOn(h.ct, 'oauthClientNumericId').mockResolvedValue(null)), 'kennt den OAuth-Client aus den Einstellungen nicht'],
        ['no right to read the old group', (h: Awaited<ReturnType<typeof operatorPage>>) => Promise.resolve(void vi.spyOn(h.ct, 'groupRoles').mockRejectedValue(new CtForbiddenError('no', 'view group'))), 'das Recht „view group“ auf die Gruppe mit der ID 40'],
    ])('says why it stopped: %s', async (_what, breakIt, text) => {
        const h = await operatorPage({ access: stored(REVOKE) });
        await breakIt(h);
        await click(h.wrapper, 'Wechsel abschließen');
        expect(pendingBox(h.wrapper).find('[role="alert"]').text()).toContain(text);
    });

    it.each(['users', 'admins'] as const)('a group that is the %s group again isn’t offered for deletion', async (role) => {
        const access = stored(DELETE);
        const h = await operatorPage({ access: { ...access, groups: { ...access.groups, [role]: { groupId: 40, createdBySetup: true } } } });
        expect(button(h.wrapper, 'Abschließen und Gruppe löschen')).toBeUndefined();
        await click(h.wrapper, 'Wechsel abschließen');
        expect((await h.fakeCt.groupDetails(40)).id).toBe(40);
        expect(await h.storedAccess()).not.toHaveProperty('pendingGroupChange');
    });

    it('someone who can’t run the setup sees it, without buttons, and learns who can finish it', async () => {
        const { wrapper } = await open({ path: '/settings/access', groups: MORE_GROUPS, access: stored(DELETE) });
        expect(plain(pendingBox(wrapper).text())).toContain('„CtPassStore Nutzer“ (ID 40)');
        expect(pendingBox(wrapper).text()).toContain('wer die Einrichtung ausführen darf');
        expect(pendingBox(wrapper).findAll('button')).toEqual([]);
    });

    it('no operator any more: nothing is written, and it says why', async () => {
        const h = await operatorPage({ access: stored(REVOKE) });
        const apply = vi.spyOn(h.ct, 'applyPermissions');
        vi.spyOn(h.ct, 'globalPermissions').mockResolvedValue({ ...OPERATOR, 'create custom category': false });
        await click(h.wrapper, 'Wechsel abschließen');
        expect(pendingBox(h.wrapper).find('[role="alert"]').text()).toContain('Du erfüllst die Voraussetzungen für die Einrichtung nicht mehr');
        expect(apply).not.toHaveBeenCalled();
        expect(await h.storedAccess()).toHaveProperty('pendingGroupChange', REVOKE);
    });

    it('a group name is plain text', async () => {
        const h = await operatorPage({ access: stored(REVOKE), groups: MORE_GROUPS.map((g) => (g.id === 40 ? { ...g, name: '<b>{x}</b>' } : g)) });
        expect(pendingBox(h.wrapper).text()).toContain('<b>{x}</b>');
        expect(pendingBox(h.wrapper).find('b').exists()).toBe(false);
    });
});
