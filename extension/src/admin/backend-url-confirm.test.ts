import { describe, expect, it, vi } from 'vitest';
import type { ConfirmOptions } from 'ct-extension-utils';
import { confirmBackendUrlChange } from './backend-url-confirm';

const t = (key: string, params: Record<string, unknown> = {}) => `${key}${JSON.stringify(params)}`;

async function subjectOf(next: string | null, previous: string | null) {
    const confirm = vi.fn<(options: ConfirmOptions) => Promise<{ confirmed: boolean }>>(() => Promise.resolve({ confirmed: true }));
    await confirmBackendUrlChange(confirm, t, next, previous);
    return confirm.mock.calls[0]![0].subject;
}

describe('confirmBackendUrlChange', () => {
    it('names the new address as written when the browser connects to that host', async () => {
        expect((await subjectOf('https://pw.example', null))?.name).toBe('https://pw.example');
    });

    it('also names the host the browser really connects to for the new address', async () => {
        expect((await subjectOf('https://p\u0430ypal.example', 'https://pw.example'))?.name).toBe(
            `backend.confirmNewHost${JSON.stringify({ next: 'https://p\u0430ypal.example', host: 'xn--pypal-4ve.example' })}`,
        );
    });

    it('does so for the previous address too', async () => {
        expect((await subjectOf('https://pw.example', 'https://0x7f000001'))?.detail).toBe(`backend.confirmOldHost${JSON.stringify({ old: 'https://0x7f000001', host: '127.0.0.1' })}`);
    });

    it('names no address as such', async () => {
        expect((await subjectOf(null, null))?.name).toBe('backend.noAddress{}');
    });
});
