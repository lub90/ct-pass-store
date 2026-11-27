/**
 * Migration step 10 (m70): one rule for whether the stored `backendUrl` and client were checked by this session's
 * binding check, used by both the done page's host banner and its confirmation dialog.
 */
import type { MigrationSession } from './session';

/** This session's binding check passed for exactly this address and client. */
export function boundHere(session: MigrationSession, backendUrl: string | undefined, oauthClientId: string | undefined): boolean {
    return session.binding === 'ok' && session.backendUrl === backendUrl && session.oauth?.identifier === oauthClientId;
}

/** The host of a stored address this session didn't bind (shown before it is accepted, F3); `null` when there is none to confirm. */
export function storedHostToConfirm(session: MigrationSession, backendUrl: string | undefined, oauthClientId: string | undefined): string | null {
    if (backendUrl === undefined || boundHere(session, backendUrl, oauthClientId)) return null;
    try {
        return new URL(backendUrl).host;
    } catch {
        return backendUrl;
    }
}
