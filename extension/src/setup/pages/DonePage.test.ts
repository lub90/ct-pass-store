/**
 * Component layer: the done page on its own, for its guard (defence in depth: the planner shows it only after the
 * binding check).
 */
import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { SERVICES_KEY, type Services } from '../../app/services';
import { createAppI18n } from '../../i18n';
import type { SetupSession } from '../session';
import DonePage from './DonePage.vue';

function mountPage(session: SetupSession, written: (values: { backendUrl: string; oauthClientId: string }) => void = () => undefined) {
    const saveSettings = vi.fn(async () => undefined);
    const readSettings = vi.fn(async () => ({ state: 'ok', value: { schema: 2, revision: 1, requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 12, oauthClientId: 'c1' }, valueId: 1 }));
    const services = { store: { saveSettings, readSettings }, backend: () => ({ selfTest: async () => ({ version: '0.1.0', summary: '', tests: [] }) }) } as unknown as Services;
    const wrapper = mount(DonePage, {
        props: { session, mode: 'setup', facts: { settings: { oauthClientId: 'c1' } } as never, recheck: async () => true, written },
        global: { plugins: [createAppI18n('de')], provide: { [SERVICES_KEY as symbol]: services } },
    });
    return { wrapper, saveSettings };
}

const base: SetupSession = { created: [], backendUrl: 'https://pw.example', oauth: { identifier: 'c1', secret: 's' }, done: { instanceUrl: 'https://ct.example', oauthClientId: 'c1', version: '0.1.0', tests: [] } };

describe('DonePage', () => {
    it('writes nothing without a passed binding check', async () => {
        for (const binding of [undefined, 'failed'] as const) {
            const { wrapper, saveSettings } = mountPage({ ...base, ...(binding ? { binding } : {}) });
            await wrapper.find('button').trigger('click');
            await flushPromises();
            expect(saveSettings).not.toHaveBeenCalled();
            wrapper.unmount();
        }
    });

    it('leaving during the save still reports what was written, so the app adopts the new address', async () => {
        let release!: () => void;
        const written = vi.fn();
        const { wrapper, saveSettings } = mountPage({ ...base, binding: 'ok' }, written);
        saveSettings.mockImplementationOnce(() => new Promise<undefined>((resolve) => (release = () => resolve(undefined))));
        await wrapper.find('button').trigger('click');
        await flushPromises();
        expect(saveSettings).toHaveBeenCalledOnce();
        wrapper.unmount();
        release();
        await flushPromises();
        expect(written).toHaveBeenCalledExactlyOnceWith({ backendUrl: 'https://pw.example', oauthClientId: 'c1' });
    });

    it('writes backendUrl after a passed binding check', async () => {
        const { wrapper, saveSettings } = mountPage({ ...base, binding: 'ok' });
        await wrapper.find('button').trigger('click');
        await flushPromises();
        expect(saveSettings).toHaveBeenCalledOnce();
    });
});
