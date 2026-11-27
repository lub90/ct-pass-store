/**
 * Component layer: the backend page on its own (wizard spec 5 step 2, 7 step 3): the `guide` slot stands above the intro.
 */
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { SERVICES_KEY, type Services } from '@/app/services';
import { createAppI18n } from '@/i18n';
import de from '@/i18n/de';
import BackendPage from './BackendPage.vue';

function mountPage(slots: Record<string, string> = {}) {
    return mount(BackendPage, {
        props: { appVersion: '1.0.0' },
        slots,
        global: { plugins: [createAppI18n('de')], provide: { [SERVICES_KEY as symbol]: {} as Services } },
    });
}

describe('BackendPage', () => {
    it('BackendPage draws the guide slot above the intro', () => {
        const w = mountPage({ guide: '<p class="g">G</p>' });
        expect(w.find('.g').text()).toBe('G');
        expect(w.html().indexOf('class="g"')).toBeLessThan(w.html().indexOf(de.setup.backend.intro));
    });

    it('draws nothing above the intro without the guide slot', () => {
        const w = mountPage();
        expect(w.find('p').text()).toBe(de.setup.backend.intro);
    });
});
