/**
 * App layer (mounted): the operator-only startup warning (security review Q3a). A layout-2 `settings` value while
 * `access` is missing or names no admins group was probably written outside the setup: the operator is told on every
 * page, with the way to the backup and the setup.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExtensionStore } from '../store/repository';
import { ACCESS, cleanup, start } from '../views/settings/settings-harness';

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

const WARNING = 'Einstellungen ohne Zugriffskonfiguration – möglicherweise von außen angelegt.';
const banner = (w: Awaited<ReturnType<typeof start>>['wrapper']) => w.find('main .cps-app__access-warning');

describe('operator warning: settings without access (Q3a)', () => {
    it('access missing: the operator sees the error banner with the links to „Sicherung“ and „Einrichtung“', async () => {
        const { wrapper } = await start({ path: '/', operator: true, access: null });
        expect(banner(wrapper).text()).toContain(WARNING);
        expect(banner(wrapper).classes()).toContain('cps-banner--error');
        expect(banner(wrapper).find('a[href="/settings/backup"]').exists()).toBe(true);
        expect(banner(wrapper).find('a[href="/settings/setup"]').exists()).toBe(true);
    });

    it('access without groups.admins: the banner too', async () => {
        const { wrapper } = await start({ path: '/', operator: true, access: { ...ACCESS, groups: { users: ACCESS.groups.users } } });
        expect(banner(wrapper).text()).toContain(WARNING);
    });

    it('in English too', async () => {
        const { wrapper } = await start({ path: '/', operator: true, access: null, language: 'en' });
        expect(banner(wrapper).text()).toContain('Settings without an access configuration – possibly created from outside.');
    });

    it('a complete access: no banner', async () => {
        const { wrapper } = await start({ path: '/', operator: true });
        expect(banner(wrapper).exists()).toBe(false);
    });

    it('not the operator: no banner and no extra read', async () => {
        const extra = vi.spyOn(ExtensionStore.prototype, 'accessNamesAdminsGroup');
        const h = await start({ path: '/', operator: false, access: null });
        expect(banner(h.wrapper).exists()).toBe(false);
        expect(extra).not.toHaveBeenCalled();
    });

    it('a read that fails: no banner (unknown is not missing)', async () => {
        vi.spyOn(ExtensionStore.prototype, 'accessNamesAdminsGroup').mockRejectedValue(new Error('network'));
        const h = await start({ path: '/', operator: true, access: null });
        expect(banner(h.wrapper).exists()).toBe(false);
    });
});
