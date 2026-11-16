/**
 * App layer (mounted): „Sicherung“ over the fake ChurchTools. The operator downloads one file; others get the banner.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCESS, ORIGIN, SETTINGS, STORE_ID, button, cleanup, click, permissions, start } from '../views/settings/settings-harness';

afterEach(cleanup);

const NEEDS_OPERATOR = 'Diese Seite ist nur für Betreiber: Super-Admins, die sich selbst „Ansehen“ und „Eigene Kategorien erstellen“ für CtPassStore gegeben haben.';
const FULL = { path: '/settings/backup', operator: true, categories: ['settings', 'access', 'encryptionSettings', 'passwordStore'] as ('settings' | 'access' | 'encryptionSettings' | 'passwordStore')[], publicKey: 'PEM',
    // The operator may create values everywhere, but reads only settings and access: the backup grants the rest.
    permissions: { ...permissions({ operator: true }), 'view custom category': [11, 12, 13, 14], 'create custom data': [11, 12, 13, 14] },
};

let blobs: Blob[];
let clicked: string[];
let revoked: string[];
beforeEach(() => {
    blobs = [];
    clicked = [];
    revoked = [];
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn((b: Blob) => (blobs.push(b), 'blob:x/1')) });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn((u: string) => void revoked.push(u)) });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push(this.download);
    });
});

describe('„Sicherung“', () => {
    it('shows the "keep it in a safe place" text and downloads exactly one file with every category', async () => {
        const { wrapper, fakeCt } = await start(FULL);
        await fakeCt.createValue(7, STORE_ID, JSON.stringify({ personId: 5, secondaryPwd: 'AAAA' }));
        expect(wrapper.find('main').text()).toContain('Bewahre die Datei an einem sicheren Ort auf.');
        expect(wrapper.find('main').text()).toContain('keine Geheimnisse');
        expect(blobs).toHaveLength(0);
        await click(wrapper, 'Sicherung herunterladen');
        expect(blobs).toHaveLength(1);
        expect(blobs[0]!.type).toBe('application/json');
        expect(clicked).toHaveLength(1);
        expect(clicked[0]).toMatch(/^ctpassstore-backup-ct\.example-\d{4}-\d{2}-\d{2}\.json$/);
        const file = JSON.parse(await blobs[0]!.text()) as Record<string, unknown>;
        expect(file).toMatchObject({
            format: 'ctpassstore-backup',
            formatVersion: 1,
            layout: 'v2',
            instance: new URL(ORIGIN).host,
            categories: { settings: [SETTINGS], access: [ACCESS], encryptionSettings: [{ publicKey: 'PEM' }], passwordStore: [{ personId: 5, secondaryPwd: 'AAAA' }] },
        });
        expect(wrapper.find('main').text()).toContain('Die Sicherung wurde heruntergeladen.');
        await new Promise((r) => setTimeout(r, 5));
        expect(revoked).toEqual(['blob:x/1']);
    });

    it('shows an error and downloads nothing when a stored value is not JSON', async () => {
        const { wrapper, fakeCt } = await start(FULL);
        await fakeCt.createValue(7, STORE_ID, 'not json {');
        await click(wrapper, 'Sicherung herunterladen');
        expect(blobs).toHaveLength(0);
        expect(wrapper.find('main .cps-banner--error').text()).toContain('„passwordStore“');
        expect(button(wrapper, 'Sicherung herunterladen')?.attributes('disabled')).toBeUndefined();
    });

    it('a plain user gets the banner', async () => {
        const { wrapper } = await start({ path: '/settings/backup', admin: false });
        expect(wrapper.find('main .cps-banner--warning').text()).toBe(NEEDS_OPERATOR);
        expect(button(wrapper, 'Sicherung herunterladen')).toBeUndefined();
    });

    it('an admin who is not the operator gets the banner', async () => {
        const { wrapper } = await start({ path: '/settings/backup', operator: false });
        expect(wrapper.find('main .cps-banner--warning').text()).toBe(NEEDS_OPERATOR);
        expect(button(wrapper, 'Sicherung herunterladen')).toBeUndefined();
    });
});
