/**
 * Component layer: the shared categories page on its own (wizard spec 5 step 3, 7 step 4): the operator recheck first,
 * then the categories, O1, the wizard's `finish` and only then `done`; given texts and the `note` slot.
 */
import { flushPromises, mount } from '@vue/test-utils';
import { CtForbiddenError } from 'ct-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVICES_KEY, type Services } from '@/app/services';
import { createAppI18n } from '@/i18n';
import de from '@/i18n/de';
import type { SetupContext } from '@/setup/facts';
import { OperatorRightsNotEffectiveError } from '@/setup/provision/categories';
import type { CategoryName } from '@/setup/rights';
import CategoriesPage, { type CategoriesTexts } from './CategoriesPage.vue';

const provision = vi.hoisted(() => ({ ensureCategories: vi.fn(), grantOperator: vi.fn() }));
vi.mock('@/setup/provision/categories', async (original) => ({
    ...(await original<typeof import('@/setup/provision/categories')>()),
    ensureCategories: provision.ensureCategories,
    grantOperator: provision.grantOperator,
}));

const IDS: Record<CategoryName, number> = { settings: 1, access: 2, encryptionSettings: 3, passwordStore: 4 };
const context = { moduleId: 7, me: { id: 42, name: 'Anna Admin' } } as unknown as SetupContext;

interface Options {
    recheck?: () => Promise<boolean>;
    texts?: CategoriesTexts;
    finish?: () => Promise<void>;
    slots?: Record<string, string>;
    onGrant?: () => void;
    onDone?: () => void;
}

function mountPage(options: Options = {}) {
    provision.grantOperator.mockImplementation(async () => options.onGrant?.());
    const services = { ct: { permissionDefinitions: async () => [] } } as unknown as Services;
    return mount(CategoriesPage, {
        props: {
            facts: { categories: { settings: true, access: false, encryptionSettings: false, passwordStore: false } } as never,
            context,
            recheck: options.recheck ?? (async () => true),
            ...(options.texts ? { texts: options.texts } : {}),
            ...(options.finish ? { finish: options.finish } : {}),
            ...(options.onDone ? { onDone: options.onDone } : {}),
        },
        slots: options.slots ?? {},
        global: { plugins: [createAppI18n('de')], provide: { [SERVICES_KEY as symbol]: services } },
    });
}

async function clickAction(w: ReturnType<typeof mountPage>): Promise<void> {
    await w.find('button').trigger('click');
    await flushPromises();
}

beforeEach(() => {
    provision.ensureCategories.mockReset().mockResolvedValue({ ids: IDS, created: ['access'], extraIds: {} });
    provision.grantOperator.mockReset();
});

describe('CategoriesPage', () => {
    it('creates the categories, grants the operator O1 on them and notes both before done', async () => {
        const w = mountPage();
        await clickAction(w);
        expect(provision.ensureCategories).toHaveBeenCalledExactlyOnceWith(expect.anything(), 7);
        expect(provision.grantOperator).toHaveBeenCalledExactlyOnceWith(expect.anything(), 42, { catalog: [], categories: IDS, departmentIds: [] });
        expect(w.emitted('created')).toEqual([[{ type: 'category', name: 'access', id: 2 }], [{ type: 'rights', name: context.me.name, id: 42 }]]);
        expect(w.emitted('done')).toHaveLength(1);
    });

    it('runs finish after O1 is granted and before done', async () => {
        const order: string[] = [];
        const w = mountPage({ finish: async () => void order.push('finish'), onGrant: () => order.push('grant'), onDone: () => order.push('done') });
        await clickAction(w);
        expect(order).toEqual(['grant', 'finish', 'done']);
    });

    it('shows a failing finish as the forbidden or failed text and emits no done', async () => {
        const w = mountPage({ finish: () => Promise.reject(new CtForbiddenError('x')) });
        await clickAction(w);
        expect(w.emitted('done')).toBeUndefined();
        expect(w.text()).toContain(de.setup.forbidden);

        const other = mountPage({ finish: () => Promise.reject(new Error('x')) });
        await clickAction(other);
        expect(other.emitted('done')).toBeUndefined();
        expect(other.text()).toContain(de.setup.failed);
    });

    it('O1 not effective names the missing rights, runs no finish and emits no done', async () => {
        const finish = vi.fn(async () => undefined);
        provision.grantOperator.mockRejectedValue(new OperatorRightsNotEffectiveError(['view', 'edit']));
        const w = mount(CategoriesPage, {
            props: { facts: { categories: {} } as never, context, recheck: async () => true, finish },
            global: { plugins: [createAppI18n('de')], provide: { [SERVICES_KEY as symbol]: { ct: { permissionDefinitions: async () => [] } } } },
        });
        await clickAction(w);
        expect(finish).not.toHaveBeenCalled();
        expect(w.emitted('done')).toBeUndefined();
        expect(w.text()).toContain('view, edit');
    });

    it('shows the setup texts by default', () => {
        const w = mountPage();
        expect(w.find('p').text()).toBe(de.setup.categories.intro);
        expect(w.find('button').text()).toBe(de.setup.categories.create);
    });

    it('shows the given texts and the note slot', () => {
        const w = mountPage({ texts: { intro: 'I', working: 'W', action: 'A' }, slots: { note: '<p class="n">N</p>' } });
        expect(w.find('p').text()).toBe('I');
        expect(w.find('button').text()).toBe('A');
        expect(w.find('.n').text()).toBe('N');
    });

    it('shows the working text while it runs', async () => {
        provision.ensureCategories.mockReturnValue(new Promise(() => undefined));
        const w = mountPage({ texts: { intro: 'I', working: 'W', action: 'A' } });
        await w.find('button').trigger('click');
        await flushPromises();
        expect(w.text()).toContain('W');
        expect(w.find('button').attributes('disabled')).toBeDefined();
    });

    it('a failed operator check runs nothing', async () => {
        const finish = vi.fn(async () => undefined);
        const w = mountPage({ recheck: async () => false, finish });
        await clickAction(w);
        expect(provision.ensureCategories).not.toHaveBeenCalled();
        expect(provision.grantOperator).not.toHaveBeenCalled();
        expect(finish).not.toHaveBeenCalled();
        expect(w.emitted('done')).toBeUndefined();
        expect(w.emitted('created')).toBeUndefined();
    });
});
