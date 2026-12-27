/**
 * What the setup wizard (wizard spec 5, 6) and the migration wizard (7) share around their session and the app-wide
 * login: the list of created objects, dropping the secrets, and the binding login's configuration of `Auth`.
 *
 * Wizard spec 6 (reconnect, item 2) and 7 ("Details beyond the table": after the final `settings` write nothing
 * restores the startup login):
 * - step 9 configures `Auth` with the wizard's backend and client (`authConfigured`); the app state holds the configured
 *   backend's login meanwhile;
 * - until step 10 has written `settings`, leaving the wizard or starting over gives the app its startup configuration
 *   back (or none) and drops the wizard's token (`restoreAuth`);
 * - once step 10 has written `settings` (`written`), the wizard's backend, client and login **are** the app's: from then
 *   on nothing restores the startup configuration, also when the wizard is left before its last page (the migration's
 *   marker delete may still fail after the write). Before, the setup kept restoring until it was "finished"; that
 *   difference had no effect there, since the setup finishes right after the write, but it would have dropped the
 *   app's own login in the migration.
 *
 * The session itself stays the caller's; it lives only in memory and is never serialised.
 */
import { computed, onBeforeUnmount, readonly, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '@/app/services';
import { useAppState } from '@/app/useAppState';
import type { SetupSession } from '@/setup/session';

const TYPES = { category: 'setup.created.category', group: 'setup.created.group', person: 'setup.created.person', oauthClient: 'setup.created.oauthClient' } as const;

export function useWizardAuth(session: SetupSession) {
    const { t } = useI18n();
    const services = useServices();
    const app = useAppState();
    /** The binding login configured the app-wide `Auth` with the wizard's backend and client, and `settings` don't name them yet. */
    let authTouched = false;
    let alive = true;
    /** Step 10 wrote `settings`: the created objects belong to a running installation now. */
    const inUse = ref(false);

    /** Spec 5 rule 3: what the wizard created, one line each. */
    const created = computed(() =>
        session.created.map(({ type, name, id }) =>
            type === 'rights' ? t('setup.created.rights', { name, id: String(id) }) : t('setup.created.item', { type: t(TYPES[type]), name, id: String(id) }),
        ),
    );

    /** Spec 5 rule 5: the secrets are dropped when the wizard ends or is left. */
    function dropSecrets(): void {
        delete session.password;
        delete session.oauth;
        delete session.done;
    }

    /** Wizard spec 6 item 2: unless `settings` name the wizard's backend, the app gets its startup configuration back (or none). */
    function restoreAuth(): void {
        if (!authTouched) return;
        authTouched = false;
        const { auth } = services;
        auth.clear();
        const { backendUrl, oauthClientId } = app.settings.value ?? {};
        if (backendUrl && oauthClientId) auth.configure({ backendUrl, clientId: oauthClientId });
        else auth.deconfigure();
    }

    /** Wizard spec 6 item 2: step 9 is about to configure `Auth` for the wizard's backend; the app state holds its own login. */
    function authConfigured(): void {
        app.holdLogin();
        authTouched = true;
    }

    /**
     * Step 10 wrote `settings`: the wizard's backend and client are the app's now, so nothing restores the
     * startup configuration any more. When the wizard was left during the save, the unmount already restored it, so
     * `Auth` is pointed at what is stored.
     */
    function written(values: { backendUrl: string; oauthClientId: string }): void {
        authTouched = false;
        inUse.value = true;
        if (!alive) services.auth.configure({ backendUrl: values.backendUrl, clientId: values.oauthClientId });
        void app.releaseLogin(values);
    }

    /**
     * The binding check failed: back to the backend step. The password and the client went to a backend that isn't
     * ours, so both are made new; the client a reconnect replaces stays marked.
     */
    function restart(refresh: () => void): void {
        restoreAuth();
        dropSecrets();
        delete session.serviceLogin;
        delete session.binding;
        delete session.backendUrl;
        refresh();
    }

    onBeforeUnmount(() => {
        alive = false;
        restoreAuth();
        dropSecrets();
    });

    return { created, inUse: readonly(inUse), dropSecrets, authConfigured, written, restart };
}
