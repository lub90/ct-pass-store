/**
 * Component layer: the service-user page on its own over the fake ChurchTools (wizard spec 5 rule 8, 7 step 8): which
 * stored person it reuses. With `reuseOnlyOwn` (the migration, W10) a person the wizard didn't create is never taken
 * over; without it the operator may pick that person.
 */
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { ChurchToolsKv } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import { withOwnDataLevel } from '@/dev/fake-own-data';
import { afterEach, describe, expect, it } from 'vitest';
import { SERVICES_KEY, type Services } from '@/app/services';
import { createAppI18n } from '@/i18n';
import type { SetupContext } from '@/setup/facts';
import { ExtensionStore } from '@/store/repository';
import ServiceUserPage from './ServiceUserPage.vue';

const MODULE_ID = 7;
const ME = 1;
const STORED_PERSON_ID = 9;
const ACCESS_ID = 12;
const SUBMIT = 'Dienstnutzer einrichten';
const context = { moduleId: MODULE_ID, me: { id: ME } } as unknown as SetupContext;

/** The fake ChurchTools each mounted page runs over. */
const fakes = new WeakMap<VueWrapper, ReturnType<typeof createFakeChurchTools>>();
const mounted: VueWrapper[] = [];
afterEach(() => {
    while (mounted.length) mounted.pop()!.unmount();
});

/** The page with `access.serviceUser` naming person 9: one with our login (`ours`) or someone else's. */
async function mountWithStored(o: { ours: boolean; reuseOnlyOwn?: boolean }): Promise<VueWrapper> {
    const serviceUser = { personId: STORED_PERSON_ID, createdBySetup: true };
    const access = { schema: 2, revision: 1, groups: { users: { groupId: 40, createdBySetup: true }, admins: { groupId: 41, createdBySetup: true } }, machineClients: [], serviceUser };
    const fake = withOwnDataLevel(
        createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: MODULE_ID,
            currentPersonId: ME,
            persons: [
                { id: ME, firstName: 'Anna', lastName: 'Admin' },
                { id: STORED_PERSON_ID, firstName: 'Vera', lastName: 'Victim', cmsUserId: o.ours ? 'ctpassstore-api' : 'vera', statusId: 1 },
            ],
            categories: [
                { id: 11, name: 'settings', shorty: 'settings' },
                { id: ACCESS_ID, name: 'access', shorty: 'access' },
                { id: 13, name: 'encryptionSettings', shorty: 'eSett' },
                { id: 14, name: 'passwordStore', shorty: 'pwdSt' },
            ],
            values: [{ id: 102, dataCategoryId: ACCESS_ID, value: JSON.stringify(access) }],
            groups: [],
            permissions: {
                view: true,
                'create custom category': true,
                'view custom category': [11, ACCESS_ID, 13, 14],
                'edit custom category': [],
                'delete custom category': [],
                'view custom data': [ACCESS_ID],
                'create custom data': [ACCESS_ID],
                'edit custom data': [ACCESS_ID],
                'delete custom data': [ACCESS_ID],
            },
            superAdminIds: [ME],
        }),
    );
    const services = { ct: fake, store: new ExtensionStore(new ChurchToolsKv(fake, 'ctpassstore')), ctBaseUrl: 'https://ct.example' } as unknown as Services;
    const w = mount(ServiceUserPage, {
        props: {
            facts: { access: { serviceUser }, existingPersonIds: [ME, STORED_PERSON_ID] } as never,
            context,
            session: { created: [] },
            recheck: async () => true,
            ...(o.reuseOnlyOwn ? { reuseOnlyOwn: true } : {}),
        },
        global: { plugins: [createAppI18n('de')], provide: { [SERVICES_KEY as symbol]: services } },
    });
    mounted.push(w);
    fakes.set(w, fake);
    await flushPromises();
    return w;
}

/** Picks a status when a new service user is asked for, then submits. */
async function submit(w: VueWrapper): Promise<void> {
    const status = w.find<HTMLSelectElement>('#cps-setup-service-status');
    if (status.exists()) await status.setValue('1');
    await flushPromises();
    const button = w.findAll('button').find((b) => b.text() === SUBMIT);
    if (!button) throw new Error(`No button „${SUBMIT}“`);
    await button.trigger('click');
    await flushPromises();
}

const fakeOf = (w: VueWrapper) => fakes.get(w)!;
/** The objects the page reported as created. */
const created = (w: VueWrapper) => (w.emitted('created') ?? []).map(([object]) => object);
/** The one person a password was set for. */
function passwordSetFor(w: VueWrapper): number | undefined {
    const set = fakeOf(w).passwordsSet();
    expect(set).toHaveLength(1);
    return set[0];
}

describe('ServiceUserPage: reusing the stored service user', () => {
    it('with reuseOnlyOwn a foreign person is never reused, even with storedChoice reuse', async () => {
        const w = await mountWithStored({ ours: false, reuseOnlyOwn: true });
        expect(w.find('.cps-setup__stored-user').text()).toContain('vera');
        expect(w.find('.cps-setup__stored-choice').exists()).toBe(false);
        (w.vm as unknown as { storedChoice: string }).storedChoice = 'reuse';
        await submit(w);
        expect(created(w)).toEqual([expect.objectContaining({ type: 'person', name: 'CtPassStore API' })]);
        expect(passwordSetFor(w)).not.toBe(STORED_PERSON_ID);
        expect(await fakeOf(w).domainPermissions('person', STORED_PERSON_ID)).toEqual([]);
        expect(w.emitted('done')).toHaveLength(1);
    });

    // The page's second barrier (W10): `reuse` itself refuses a foreign person under `reuseOnlyOwn`. Through the page
    // it can't be reached, since `creating` is then true and every read of `reuse` (`ready`, `run`) sits behind
    // `!creating`; so the computed is read directly, also after `reuseOnlyOwn` is set on a page that had the choice.
    it('with reuseOnlyOwn the computed reuse names no foreign person, even with storedChoice reuse', async () => {
        const vm = (w: VueWrapper) => w.vm as unknown as { storedChoice: string; reuse: unknown; creating: boolean };
        const w = await mountWithStored({ ours: false, reuseOnlyOwn: true });
        vm(w).storedChoice = 'reuse';
        await flushPromises();
        expect(vm(w).reuse).toBeNull();
        expect(vm(w).creating).toBe(true);

        const later = await mountWithStored({ ours: false });
        await later.find<HTMLInputElement>('input[type="radio"][value="reuse"]').setValue(true);
        expect(vm(later).reuse).toEqual(expect.objectContaining({ personId: STORED_PERSON_ID, confirmed: true }));
        await later.setProps({ reuseOnlyOwn: true });
        expect(vm(later).storedChoice).toBe('reuse');
        expect(vm(later).reuse).toBeNull();
    });

    it('with reuseOnlyOwn the person the wizard created is reused', async () => {
        const w = await mountWithStored({ ours: true, reuseOnlyOwn: true });
        expect(w.find('#cps-setup-service-status').exists()).toBe(false);
        await submit(w);
        expect(created(w)).toEqual([]);
        expect(passwordSetFor(w)).toBe(STORED_PERSON_ID);
        expect(w.emitted('done')).toHaveLength(1);
    });

    it('without reuseOnlyOwn the operator may pick the foreign person', async () => {
        const w = await mountWithStored({ ours: false });
        expect(w.find('.cps-setup__stored-choice').exists()).toBe(true);
        await w.find<HTMLInputElement>('input[type="radio"][value="reuse"]').setValue(true);
        await submit(w);
        expect(created(w)).toEqual([]);
        expect(passwordSetFor(w)).toBe(STORED_PERSON_ID);
        // Confirmed, not created by the wizard: the planted `createdBySetup: true` isn't kept.
        const [value] = await fakeOf(w).values(MODULE_ID, ACCESS_ID);
        expect(JSON.parse(value!.value).serviceUser).toEqual({ personId: STORED_PERSON_ID, createdBySetup: false });
        expect(w.emitted('done')).toHaveLength(1);
    });
});
