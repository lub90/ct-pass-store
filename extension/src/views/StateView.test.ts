/**
 * App layer (mounted): the states without a page. `outdated-installation` is the core fallback notice; while the
 * migration exists, App.vue never routes there, so it is tested on `StateView` itself.
 */
import { mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { createMemoryHistory } from 'vue-router';
import { describe, expect, it } from 'vitest';
import { createAppRouter } from '../router';
import type { AppState } from '../app/app-state';
import { APP_STATE_KEY, type AppStateHandle } from '../app/useAppState';
import { createAppI18n, type Language } from '../i18n';
import StateView from './StateView.vue';

interface Options {
    language: Language;
    state: AppState;
    operator: boolean;
    editor: { settings: boolean; access: boolean };
}

function mountState(o: Options) {
    const app = {
        state: computed(() => o.state),
        failure: computed(() => null),
        settingsEditor: ref(o.editor),
        settingsReader: ref(false),
        operator: ref(o.operator),
        admin: ref(false),
        storedSchema: ref(null),
        backendVersion: ref(null),
        appVersion: '0.1.0',
    } as unknown as AppStateHandle;
    return mount(StateView, {
        global: {
            plugins: [createAppRouter(createMemoryHistory()), createAppI18n(o.language)],
            provide: { [APP_STATE_KEY as symbol]: app },
        },
    });
}

describe('outdated-installation (core fallback)', () => {
    it.each([
        ['de', 'Diese Installation stammt von einer älteren CtPassStore-Version. Installiere zuerst die letzte Version mit Datenumstellung (0.x) und stelle die Daten damit um.'],
        ['en', 'This installation comes from an older CtPassStore version. Install the last version with the data migration (0.x) first and migrate the data with it.'],
    ] as const)('shows the fixed notice (%s), with nothing to do next', (language, text) => {
        for (const operator of [false, true]) {
            const wrapper = mountState({ language, state: 'outdated-installation', operator, editor: { settings: operator, access: operator } });
            expect(wrapper.text()).toBe(text);
            expect(wrapper.findAll('a, button')).toHaveLength(0);
        }
    });
});
