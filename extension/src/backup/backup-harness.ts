/** Shared helpers of the mounted „Sicherung“ tests (over the harness of `views/settings/settings-harness`). */
import type { VueWrapper } from '@vue/test-utils';
import { vi } from 'vitest';
import { permissions, settle } from '../views/settings/settings-harness';

/** The operator on the backup page, with every category of the current layout. */
export const FULL = { path: '/settings/backup', operator: true, categories: ['settings', 'access', 'encryptionSettings', 'passwordStore'] as ('settings' | 'access' | 'encryptionSettings' | 'passwordStore')[], publicKey: 'PEM',
    // The operator may create values everywhere, but reads only settings and access: the backup grants the rest.
    permissions: { ...permissions({ operator: true }), 'view custom category': [11, 12, 13, 14], 'create custom data': [11, 12, 13, 14] },
};

/** A backup file of layout 2 with these categories; `extra` overrides the top level. */
export const backupOf = (categories: Record<string, unknown[]>, extra: Record<string, unknown> = {}) => ({
    format: 'ctpassstore-backup',
    formatVersion: 1,
    layout: 'v2',
    createdAt: '2026-11-15T10:00:00.000Z',
    instance: 'ct.example',
    extensionVersion: '0.1.0',
    categories,
    ...extra,
});

/** Hands a file to the page's file input; returns a spy on the file's `text()`. */
export async function pickFile(wrapper: VueWrapper, content: unknown, size?: number) {
    const file = new File([typeof content === 'string' ? content : JSON.stringify(content)], 'backup.json', { type: 'application/json' });
    if (size !== undefined) Object.defineProperty(file, 'size', { value: size });
    const read = vi.spyOn(file, 'text');
    const input = wrapper.find<HTMLInputElement>('main input[type="file"]');
    Object.defineProperty(input.element, 'files', { configurable: true, value: [file] });
    await input.trigger('change');
    await settle();
    return read;
}
