<script setup lang="ts">
/**
 * Step 9 „Bindungsprüfung“ (wizard spec 5, backend spec D6):
 * 1. the `201` answer must name exactly this instance and the client of step 7 (`bindingCheck`); after a `409` there
 *    is no answer, and the login alone decides,
 * 2. one OAuth login of the operator in a popup, against the wizard's backend address and client (`auth.configure`)
 *    and bound to the operator (`auth.bindPerson`, without it the check fails closed); it must answer `admin: true`
 *    (the operator is always in the admin group, W11),
 * The client this one replaces is deleted only in step 10, right after `settings` stop naming it (wizard spec 6 item 2).
 * `auth-configured` is emitted before the login is configured, so the wizard can give the app its own login
 * configuration back when it ends before step 10 (same item).
 *
 * A mismatch or a refused login: „someone else set up this backend“; `backendUrl` is not written. Starting over at
 * step 2 deletes the new client and drops the password, since both went to a backend that isn't ours.
 * A blocked or closed popup or an unreachable backend proves nothing either way: the login can be repeated.
 */
import { computed, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../../app/services';
import { PopupBlocked, PopupClosed } from '../../backend/auth';
import { BackendProblem, BackendUnreachable } from '../../backend/problems';
import { CtHttpError, instanceBaseUrl } from 'ct-utils';
import { Banner, StatusLine } from 'ct-extension-utils';
import type { SetupContext } from '@/setup/facts';
import { bindingCheck } from '@/setup/provision/connect';
import { deleteBackendOAuthClient, httpsOrigin } from '@/setup/provision/oauth-client';
import type { SetupSession } from '@/setup/session';
import { failureText, rateLimitText } from '@/wizard/failure';

const props = defineProps<{ context: SetupContext; session: SetupSession; recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ done: []; restart: []; 'auth-configured': [] }>();
const { t } = useI18n();
const services = useServices();

/** `false`: the answer names another instance or client. `true` after a `409` too: the login decides. */
const answerMatches = computed(() => {
    const done = props.session.done;
    const oauth = props.session.oauth;
    if (!done || !oauth) return false;
    if (done.conflict) return true;
    return bindingCheck(done, { instanceOrigin: httpsOrigin(services.ctBaseUrl ?? instanceBaseUrl()) ?? '', oauthClientId: oauth.identifier });
});
const refused = ref(false);
const someoneElse = computed(() => !answerMatches.value || refused.value);
const running = ref(false);
const error = ref<string | null>(null);
let alive = true;
onBeforeUnmount(() => (alive = false));

/** Starts the popup synchronously: this runs in the click handler, or the browser blocks the popup. */
function login(): void {
    const { backendUrl, oauth } = props.session;
    if (running.value || someoneElse.value || !backendUrl || !oauth) return;
    error.value = null;
    const { auth } = services;
    emit('auth-configured');
    auth.configure({ backendUrl, clientId: oauth.identifier });
    auth.bindPerson(props.context.me.id);
    const pending = auth.loginInPopup();
    running.value = true;
    void check(pending);
}

async function check(pending: Promise<void>): Promise<void> {
    try {
        await pending;
    } catch (e) {
        if (!alive) return;
        running.value = false;
        if (e instanceof PopupBlocked) error.value = t('setup.binding.popupBlocked');
        else if (e instanceof PopupClosed) error.value = t('setup.binding.popupClosed');
        else if (e instanceof BackendUnreachable || (e instanceof BackendProblem && e.status >= 500)) error.value = t('setup.binding.unreachable');
        else if (rateLimitText(t, e) !== null) error.value = rateLimitText(t, e);
        // The backend refused the login with our client: it isn't set up with it.
        else if (e instanceof BackendProblem) refused.value = true;
        else error.value = failureText(t, e);
        return;
    }
    if (!alive) return;
    running.value = false;
    if (services.auth.info()?.admin !== true) {
        refused.value = true;
        return;
    }
    emit('done');
}

async function deleteIfThere(identifier: string): Promise<void> {
    try {
        await deleteBackendOAuthClient(services.ct, identifier);
    } catch (e) {
        if (!(e instanceof CtHttpError && e.status === 404)) throw e;
    }
}

async function restart(): Promise<void> {
    const oauth = props.session.oauth;
    if (running.value) return;
    running.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        if (oauth) await deleteIfThere(oauth.identifier);
        emit('restart');
    } catch (e) {
        if (alive) error.value = failureText(t, e);
    } finally {
        if (alive) running.value = false;
    }
}
</script>

<template>
    <p>{{ t('setup.binding.intro') }}</p>
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('setup.binding.working')"
    />
    <Banner
        v-if="someoneElse"
        kind="error"
    >
        <p>{{ t('setup.someoneElse') }}</p>
    </Banner>
    <Banner
        v-if="error"
        kind="error"
    >
        <p>{{ error }}</p>
    </Banner>
    <div class="ceu-form-actions">
        <button
            v-if="someoneElse"
            type="button"
            class="ceu-btn ceu-btn--primary"
            :disabled="running"
            @click="restart"
        >
            {{ t('setup.binding.restart') }}
        </button>
        <button
            v-else
            type="button"
            class="ceu-btn ceu-btn--primary"
            :disabled="running"
            @click="login"
        >
            {{ t('setup.binding.login') }}
        </button>
    </div>
</template>
