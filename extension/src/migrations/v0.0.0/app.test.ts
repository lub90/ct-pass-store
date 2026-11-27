/**
 * App layer (mounted): what the old installation (v0.0.0) shows in app state row 3 (extension spec 3.2) while this
 * folder exists – the waiting text for everyone but the operator, who gets the migration wizard. Without the folder the
 * core notice shows instead (`views/StateView.test.ts`); that no login starts either way is `app.test.ts`'s check.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, start } from '@/app-harness';

afterEach(cleanup);

const TEXT = {
    waiting: 'Die Erweiterung wird gerade eingerichtet. Wende dich bei Fragen an die Verantwortlichen in deiner Gemeinde.',
};

describe('app states as shown (spec 3.2), with the migration of the old installation', () => {
    it('row 3: old layout → waiting text, no login', async () => {
        const { wrapper, assigned } = await start({ settings: { adminUsers: [1], readAccessUsers: [2] }, token: null });
        expect(wrapper.find('main').text()).toBe(TEXT.waiting);
        expect(assigned).toEqual([]);
    });

    it('row 3: a setupCompleted category is the old layout', async () => {
        const { wrapper } = await start({ setupCompletedCategory: true });
        expect(wrapper.find('main').text()).toBe(TEXT.waiting);
    });

    it('row 3 alone stops the login: setupCompleted next to valid settings with backendUrl, no token', async () => {
        const { wrapper, assigned, calls } = await start({ setupCompletedCategory: true, token: null });
        expect(wrapper.find('main').text()).toBe(TEXT.waiting);
        expect(assigned).toEqual([]);
        expect(calls).toEqual([]);
    });

    it('row 3 beats row 5: old layout without backendUrl is migration; the operator gets the migration wizard', async () => {
        const { wrapper } = await start({ settings: { adminUsers: [1] }, perms: { 'create custom category': true }, superAdmin: true });
        expect(wrapper.find('main .cps-migration').exists()).toBe(true);
        expect(wrapper.text()).not.toContain(TEXT.waiting);
    });
});
