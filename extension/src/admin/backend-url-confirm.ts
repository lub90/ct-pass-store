import { connectedHost } from '../model/schemas';
import type { ConfirmOptions, ConfirmResult } from '../ui/useConfirm';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * The warning dialog for a changed `backendUrl` (E15): whoever sets this address receives users' passwords, so the
 * danger dialog names the new and the old address (and the host the browser really connects to, when a stored address
 * is written with a host it rewrites) before anything is written. Used by „Backend & Status“ and the restore (wizard
 * spec 8.2 step 3). `undefined` or `null`: no address. Resolves `true` only when the person confirmed.
 */
export async function confirmBackendUrlChange(
    confirm: (options: ConfirmOptions) => Promise<ConfirmResult>,
    t: Translate,
    next: string | null | undefined,
    previous: string | null | undefined,
): Promise<boolean> {
    const old = (): string => {
        if (previous === undefined || previous === null) return t('backend.confirmOld', { old: t('backend.noAddress') });
        const host = connectedHost(previous);
        return host === null ? t('backend.confirmOld', { old: previous }) : t('backend.confirmOldHost', { old: previous, host });
    };
    const answer = await confirm({
        title: t('backend.confirmTitle'),
        // Both addresses isolated in the dialog's subject (`<bdi>`).
        subject: { name: next ?? t('backend.noAddress'), detail: old() },
        text: t('backend.confirmText'),
        confirmLabel: t('backend.confirm'),
        cancelLabel: t('common.cancel'),
        danger: true,
    });
    return answer.confirmed;
}
