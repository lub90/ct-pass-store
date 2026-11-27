/**
 * Component layer: the groups page on its own (wizard spec 5 step 4, 7 step 5): `adminsNote` is drawn in the admins block only.
 */
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { SERVICES_KEY, type Services } from '@/app/services';
import { createAppI18n } from '@/i18n';
import type { SetupContext } from '@/setup/facts';
import GroupsPage from './GroupsPage.vue';

const context = { moduleId: 7, me: { id: 42 } } as unknown as SetupContext;

function mountPage(adminsNote?: string) {
    return mount(GroupsPage, {
        props: {
            facts: { existingGroupIds: [] } as never,
            context,
            session: {} as never,
            recheck: async () => true,
            ...(adminsNote !== undefined ? { adminsNote } : {}),
        },
        global: { plugins: [createAppI18n('de')], provide: { [SERVICES_KEY as symbol]: { ct: {} } as unknown as Services } },
    });
}

describe('GroupsPage', () => {
    it('GroupsPage shows adminsNote in the admins block only', () => {
        const w = mountPage('N');
        const notes = w.findAll('.cps-setup__missing-admins');
        expect(notes).toHaveLength(1);
        expect(notes[0]!.text()).toBe('N');
        expect(w.find('.cps-setup__group--admins .cps-setup__missing-admins').exists()).toBe(true);
        expect(w.find('.cps-setup__group--users .cps-setup__missing-admins').exists()).toBe(false);

        expect(mountPage().find('.cps-setup__missing-admins').exists()).toBe(false);
        expect(mountPage('').find('.cps-setup__missing-admins').exists()).toBe(false);
    });
});
