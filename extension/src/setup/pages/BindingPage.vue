<script setup lang="ts">
/**
 * Step 9 „Bindungsprüfung“ (wizard spec 5, backend spec D6):
 * 1. the `201` answer must name exactly this instance and the client of step 7 (`bindingCheck`); after a `409` there
 *    is no answer, and the login alone decides,
 * 2. one OAuth login of the operator in a popup, against the wizard's backend address and client (`auth.configure`)
 *    and bound to the operator (`auth.bindPerson`, without it the check fails closed); it must answer `admin: true`
 *    (the operator is always in the admin group, W11),
 * 3. only then the client this one replaces is deleted (reconnect, spec 6).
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
import { instanceBaseUrl } from '../../ct/client';
import { CtForbiddenError, CtHttpError } from '../../ct/errors';
import Banner from '../../ui/Banner.vue';
import StatusLine from '../../ui/StatusLine.vue';
import type { SetupContext } from '../facts';
import { staleOAuthClient, type SetupFacts, type SetupMode } from '../plan';
import { bindingCheck } from '../provision/connect';
import { deleteBackendOAuthClient, httpsOrigin } from '../provision/oauth-client';
import type { SetupSession } from '../session';

const props = defineProps<{ facts: SetupFacts; context: SetupContext; session: SetupSession; mode: SetupMode; recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ done: []; restart: [] }>();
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
/** The login passed; only deleting the old client is left (it failed once). */
const verified = ref(false);
const error = ref<string | null>(null);
let alive = true;
onBeforeUnmount(() => (alive = false));

/** Starts the popup synchronously: this runs in the click handler, or the browser blocks the popup. */
function login(): void {
    const { backendUrl, oauth } = props.session;
    if (running.value || someoneElse.value || !backendUrl || !oauth) return;
    error.value = null;
    if (verified.value) {
        void finish();
        return;
    }
    const { auth } = services;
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
        // The backend refused the login with our client: it isn't set up with it.
        else if (e instanceof BackendProblem) refused.value = true;
        else error.value = t('setup.failed');
        return;
    }
    if (!alive) return;
    running.value = false;
    if (services.auth.info()?.admin !== true) {
        refused.value = true;
        return;
    }
    verified.value = true;
    await finish();
}

async function deleteIfThere(identifier: string): Promise<void> {
    try {
        await deleteBackendOAuthClient(services.ct, identifier);
    } catch (e) {
        if (!(e instanceof CtHttpError && e.status === 404)) throw e;
    }
}

/** Spec 6 rule 2: the replaced client goes only now, after the binding check passed. */
async function finish(): Promise<void> {
    running.value = true;
    try {
        const stale = staleOAuthClient(props.facts, props.session, props.mode);
        if (stale?.deleteWhen === 'afterBinding') {
            if (!(await props.recheck())) return;
            await deleteIfThere(stale.identifier);
        }
        emit('done');
    } catch (e) {
        if (alive) error.value = e instanceof CtForbiddenError ? t('setup.forbidden') : t('setup.failed');
    } finally {
        if (alive) running.value = false;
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
        if (alive) error.value = e instanceof CtForbiddenError ? t('setup.forbidden') : t('setup.failed');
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
    <div class="cps-form-actions">
        <button
            v-if="someoneElse"
            type="button"
            class="cps-btn cps-btn--primary"
            :disabled="running"
            @click="restart"
        >
            {{ t('setup.binding.restart') }}
        </button>
        <button
            v-else
            type="button"
            class="cps-btn cps-btn--primary"
            :disabled="running"
            @click="login"
        >
            {{ t('setup.binding.login') }}
        </button>
    </div>
</template>
