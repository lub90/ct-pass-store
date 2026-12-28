<script setup lang="ts">
/**
 * „Backend & Status“ (spec 4.8). Changing the address needs „edit custom data“ on `settings`; admins without it see
 * the page read-only (spec 3.1). For everybody else nothing is read and nothing is asked of the backend.
 *
 * The address: the field follows the rules of the store and the backend (`normalizeBackendUrl`). The save writes the
 * value as read with only `backendUrl` changed (everything else stays as stored, revision-guarded). Whoever sets this
 * address receives users' passwords (E15), so a change shows a warning and a danger dialog naming the old and the new
 * address before anything is written. The app keeps talking to the address of startup (`reloadSettings`): a new one
 * takes effect with the next page load, and the page says so.
 *
 * The self-test (`GET /v1/test`, admins only, as the backend requires): the read-only run once on open, then on the
 * buttons; the write test (`?write=1`) only on its own button, for editors of `settings`. While the login has failed
 * there is no token to ask with: the page says why and offers to log in again. Every request goes through `services.backend` with the
 * address of startup, so the token only ever goes to the configured backend. A typed address is never contacted, not
 * even without a token: there is no pre-save reachability check (the self-test after the reload is that check).
 * Check names, messages and problem details are plain text.
 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { normalizeBackendUrl } from '../../admin/backend-url';
import { confirmBackendUrlChange } from '../../admin/backend-url-confirm';
import { useSettingsForm } from '../../admin/useSettingsForm';
import { useServices } from '../../app/services';
import { useAppState } from '../../app/useAppState';
import { useSession } from '../../app/useSession';
import type { SelfTestResult } from '../../backend/api';
import { PopupBlocked, PopupClosed } from '../../backend/auth';
import { failureMessage } from '../../app/app-state';
import { BackendProblem, problemMessageKey, problemParams } from '../../backend/problems';
import { bareUrl, connectedHost, type SettingsV2 } from '../../model/schemas';
import { Banner, Field, Pill, StatusLine, useConfirm } from 'ct-extension-utils';
import SettingsFormPage from './SettingsFormPage.vue';

const { t } = useI18n();
const services = useServices();
const session = useSession();
const app = useAppState();
const confirm = useConfirm();

/** Editors of `settings` change them; admins see them read-only (spec 3.1). */
const canEdit = computed(() => app.settingsEditor.value.settings);
const allowed = computed(() => canEdit.value || app.settingsReader.value);
const admin = computed(() => app.state.value === 'admin');
/** The address the app runs with (startup); the only one ever asked. */
const runningUrl = computed(() => app.settings.value?.backendUrl ?? null);
/** Addresses compare without trailing slashes, as the store and the backend normalize them. */
/**
 * A stored address may be written with a host the browser rewrites (`%2e`, an IDN look-alike): the backend keeps the
 * text, the browser connects to `URL.host`. Then both are shown. A new address can't be like that (the field refuses it).
 */
const runningHost = computed(() => (runningUrl.value ? connectedHost(runningUrl.value) : null));

// --- The address ---------------------------------------------------------------------------------------------------

const form = useSettingsForm<SettingsV2>(
    () => services.store.readSettings(),
    (value, revision) => services.store.saveSettings(value, revision),
    {
        // A stored trailing slash is no change of its own: the unchanged state holds the normalized address.
        prepare: (stored) => (stored.backendUrl === undefined ? stored : { ...stored, backendUrl: bareUrl(stored.backendUrl)! }),
        beforeSave: async (next, previous) => {
            if (bareUrl(next.backendUrl) === bareUrl(previous?.backendUrl)) return true;
            return confirmBackendUrlChange(confirm, t, next.backendUrl, previous?.backendUrl);
        },
        onSaved: () => app.reloadSettings(),
        confirm,
        leaveQuestion: () => ({ title: t('settings.leaveTitle'), text: t('settings.leaveText'), confirmLabel: t('settings.discard'), cancelLabel: t('settings.stay') }),
    },
);

// A changed address is unsaved input (spec 7.2): a token problem then asks for „Sitzung erneuern“ instead of a page
// login, so the typed address stays and a clicked self-test settles.
const untrack = session.trackUnsaved(() => form.dirty.value);
onBeforeUnmount(untrack);

// No repair here: this page writes the address only into a valid value (spec 4.4 „Stored problems“).
const unrepairable = computed(() => ({ text: app.operator.value ? t('settings.noRepairVersion') : t('settings.noRepairAsk') }));

watch(
    allowed,
    (ok) => {
        if (ok && form.status.value === 'idle') void form.load();
    },
    { immediate: true },
);

/** What is typed; the value holds the normalized address (or the raw text while it is refused, so Save stays off). */
const urlInput = ref('');
const checked = computed(() => normalizeBackendUrl(urlInput.value));
watch(urlInput, () => {
    const value = form.value.value;
    if (!value) return;
    value.backendUrl = checked.value.ok ? checked.value.url : urlInput.value;
});
watch(
    () => form.value.value?.backendUrl,
    (url) => {
        if (url === undefined) return;
        const typed = checked.value;
        if (!(typed.ok && typed.url === url) && urlInput.value !== url) urlInput.value = url;
    },
    { immediate: true },
);

const URL_ERRORS = { 'not-https': 'notHttps', credentials: 'credentials', query: 'query', fragment: 'fragment', invalid: 'invalid', invisible: 'invisible', 'host-encoding': 'hostEncoding' } as const;
const urlError = computed(() => (checked.value.ok ? undefined : t(`backend.urlErrors.${URL_ERRORS[checked.value.reason]}`)));

/** The read value's address, to warn as soon as the field differs from it. */
const storedUrl = ref<string | null>(null);
watch(
    () => [form.status.value, form.savedAt.value] as const,
    () => {
        if (form.status.value === 'ready' && !form.dirty.value) storedUrl.value = bareUrl(form.value.value?.backendUrl);
    },
    { immediate: true },
);
const changed = computed(() => form.value.value !== null && checked.value.ok && checked.value.url !== storedUrl.value);
/** The stored address isn't the one the app runs with (saved here, or elsewhere since startup). */
const needsReload = computed(() => form.status.value === 'ready' && !form.dirty.value && storedUrl.value !== null && storedUrl.value !== bareUrl(runningUrl.value));

function reloadPage(): void {
    if (services.reloadPage) services.reloadPage();
    else window.location.reload();
}

// --- Self-test -------------------------------------------------------------------------------------------------------

const SESSION_SLUGS = new Set(['token-expired', 'invalid-token', 'missing-token']);

const running = ref(false);
const outcome = shallowRef<{ result: SelfTestResult; write: boolean } | null>(null);
const runError = shallowRef<unknown>(null);
let alive = true;
onBeforeUnmount(() => (alive = false));

const passed = computed(() => outcome.value?.result.tests.filter((test) => test.status === 'ok').length ?? 0);
const version = computed(() => outcome.value?.result.version ?? app.backendVersion.value);
const shownError = computed(() => {
    const error = runError.value;
    if (error === null) return null;
    return { text: t(problemMessageKey(error), problemParams(error)), detail: error instanceof BackendProblem && error.detail ? error.detail : undefined };
});

/**
 * `interactive`: on a button, inside its click handler — `ensureFresh()` is the first call (a renewal popup needs
 * the click, spec 7.2) and a `token-expired` answer is retried once. On open: neither (no popup without a click).
 */
async function runSelfTest(write: boolean, interactive: boolean): Promise<void> {
    const url = runningUrl.value;
    if (!url || running.value || !admin.value || !allowed.value || (write && !canEdit.value)) return;
    running.value = true;
    runError.value = null;
    try {
        if (interactive) await session.ensureFresh();
        const api = services.backend(url);
        const result = interactive ? await session.call(() => api.selfTest(write)) : await api.selfTest(write);
        if (!alive) return;
        outcome.value = { result, write };
        // The overview's pill is the read-only test.
        if (!write) app.selfTestCache.value = { baseUrl: url, at: Date.now(), failed: result.tests.length - passed.value };
    } catch (error) {
        if (!alive) return;
        // A blocked or closed popup shows „Sitzung erneuern“ (the frame's banner); so does a token problem while it is up.
        if (error instanceof PopupBlocked || error instanceof PopupClosed) return;
        if (error instanceof BackendProblem && SESSION_SLUGS.has(error.slug) && session.needsRenewal.value) return;
        runError.value = error;
    } finally {
        running.value = false;
    }
}

/** The backend login failed (spec 3.2 row 7): why, instead of a self-test that would need its token. */
const loginFailure = computed(() => (app.failure.value?.kind === 'login' ? failureMessage(app.failure.value, true) : null));
/** Several stored values (row 4a): no login either, whoever asks. */
const duplicates = computed(() => (app.failure.value?.kind === 'duplicates' ? app.failure.value.categories.join(', ') : null));

/**
 * Lost credentials (e.g. after a reinstall) show as a failed login or a failed self-test. Only the operator can
 * reconnect; the text names the case it helps in, because an unreachable backend looks the same here.
 */
const reconnectable = computed(() => {
    const failedChecks = outcome.value?.result.tests.some((test) => test.status !== 'ok') === true;
    return app.operator.value && (loginFailure.value !== null || runError.value !== null || failedChecks);
});

let ranOnOpen = false;
watch(
    [allowed, admin, runningUrl],
    () => {
        if (ranOnOpen || !allowed.value || !admin.value || !runningUrl.value) return;
        ranOnOpen = true;
        void runSelfTest(false, false);
    },
    { immediate: true },
);
</script>

<template>
    <SettingsFormPage
        icon="server"
        :title="t('pages.backend')"
        :intro="t('backend.intro')"
        :allowed="allowed"
        :readonly="!canEdit"
        :missing-right="t('settings.missingRight', { right: 'edit custom data', category: 'settings' })"
        :form="form"
        :unrepairable="unrepairable"
        :valid="checked.ok"
    >
        <template v-if="form.value.value">
            <Field
                id="cps-backend-url"
                v-slot="{ id, describedby, invalid }"
                :label="t('backend.urlLabel')"
                :help="t('backend.urlHelp')"
                :error="urlError"
            >
                <!-- Text, not `url`: browsers trim a url input, and what is typed is checked exactly as stored. -->
                <input
                    :id="id"
                    v-model="urlInput"
                    class="cps-backend__url"
                    type="text"
                    inputmode="url"
                    autocomplete="off"
                    spellcheck="false"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                >
            </Field>
            <Banner
                v-if="changed"
                kind="warning"
                class="cps-backend__warning"
                :title="t('backend.warningTitle')"
            >
                <p>{{ t('backend.warning') }}</p>
                <p>{{ t('backend.warningEffect') }}</p>
            </Banner>
        </template>
    </SettingsFormPage>
    <template v-if="allowed && form.status.value === 'ready'">
        <Banner
            v-if="needsReload"
            kind="info"
            class="cps-backend__reload"
        >
            <p>{{ t('backend.reloadNote') }}</p>
            <div class="ceu-form-actions">
                <button
                    type="button"
                    class="ceu-btn ceu-btn--ghost"
                    @click="reloadPage"
                >
                    {{ t('backend.reload') }}
                </button>
            </div>
        </Banner>
    </template>
    <section
        v-if="allowed"
        class="cps-backend__selftest"
        aria-labelledby="cps-backend-selftest"
    >
        <h2 id="cps-backend-selftest">
            {{ t('backend.selfTest') }}
        </h2>
        <p
            v-if="version"
            class="cps-backend__version"
        >
            {{ t('backend.version', { version }) }}
        </p>
        <p
            v-else-if="loginFailure"
            class="cps-backend__version"
        >
            {{ t('backend.versionUnknown') }}
        </p>
        <template v-if="loginFailure">
            <p class="cps-backend__muted">
                {{ t('backend.notLoggedIn') }}
            </p>
            <div class="cps-backend__error">
                <p>{{ t(loginFailure.key, loginFailure.params) }}</p>
                <details v-if="loginFailure.detail">
                    <summary>{{ t('state.details') }}</summary>
                    <p>{{ loginFailure.detail }}</p>
                </details>
            </div>
            <div class="ceu-form-actions">
                <button
                    type="button"
                    class="ceu-btn ceu-btn--ghost"
                    @click="app.loginAgain()"
                >
                    {{ t('state.loginAgain') }}
                </button>
            </div>
        </template>
        <p
            v-else-if="duplicates"
            class="cps-backend__muted"
        >
            {{ t('backend.notWithDuplicates', { categories: duplicates }) }}
        </p>
        <p
            v-else-if="!admin"
            class="cps-backend__muted"
        >
            {{ t('backend.adminsOnly') }}
        </p>
        <template v-else>
            <p
                v-if="runningUrl"
                class="cps-backend__tested cps-backend__muted"
            >
                {{ t('backend.tested') }} <bdi>{{ runningUrl }}</bdi><span
                    v-if="runningHost"
                    class="cps-backend__real-host"
                >{{ ` ${t('backend.realHost')} ` }}<bdi>{{ runningHost }}</bdi></span>
            </p>
            <StatusLine
                v-if="running"
                kind="loading"
                :text="t('backend.running')"
            />
            <div
                v-if="shownError"
                class="cps-backend__error"
                role="alert"
            >
                <p>{{ shownError.text }}</p>
                <details v-if="shownError.detail">
                    <summary>{{ t('state.details') }}</summary>
                    <p>{{ shownError.detail }}</p>
                </details>
            </div>
            <template v-if="outcome">
                <p class="cps-backend__passed">
                    {{ t('backend.passed', { ok: passed, total: outcome.result.tests.length }) }}
                    <template v-if="outcome.write">
                        {{ t('backend.withWrite') }}
                    </template>
                </p>
                <ul class="cps-backend__checks">
                    <li
                        v-for="(check, i) in outcome.result.tests"
                        :key="i"
                        class="cps-backend__check"
                    >
                        <Pill :kind="check.status === 'ok' ? 'ok' : 'error'">
                            {{ check.status === 'ok' ? t('backend.checkOk') : t('backend.checkFail') }}
                        </Pill>
                        <span class="cps-backend__check-text">
                            <span class="cps-backend__check-name">{{ check.name }}</span>
                            <span class="cps-backend__check-message">{{ check.message }}</span>
                        </span>
                    </li>
                </ul>
            </template>
            <div class="ceu-form-actions">
                <button
                    type="button"
                    class="ceu-btn ceu-btn--ghost"
                    :disabled="running"
                    @click="runSelfTest(false, true)"
                >
                    {{ t('backend.runAgain') }}
                </button>
            </div>
            <p
                v-if="canEdit"
                class="cps-backend__write-help cps-backend__muted"
            >
                {{ t('backend.writeHelp') }}
            </p>
            <div
                v-if="canEdit"
                class="ceu-form-actions"
            >
                <button
                    type="button"
                    class="ceu-btn ceu-btn--ghost"
                    :disabled="running"
                    @click="runSelfTest(true, true)"
                >
                    {{ t('backend.runWrite') }}
                </button>
            </div>
        </template>
        <div
            v-if="reconnectable"
            class="cps-backend__reconnect"
        >
            <p>{{ t('backend.reconnectHelp') }}</p>
            <p>
                <RouterLink
                    to="/settings/setup"
                    class="ceu-link"
                >
                    {{ t('backend.reconnect') }}
                </RouterLink>
            </p>
        </div>
    </section>
</template>

<style scoped>
.cps-backend__url {
    width: 100%;
    max-width: 32rem;
}
.cps-backend__reload {
    margin-top: var(--ceu-space-4);
}
.cps-backend__reload p {
    margin: 0;
}
.cps-backend__selftest {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-3);
    margin-top: var(--ceu-space-6);
}
.cps-backend__selftest h2 {
    margin: 0;
    font-size: var(--ceu-size);
    font-weight: var(--ceu-weight-strong);
}
.cps-backend__selftest p {
    margin: 0;
}
.cps-backend__reconnect {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-2);
}
.cps-backend__muted {
    color: var(--ceu-text-muted);
    overflow-wrap: anywhere;
}
.cps-backend__checks {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
}
.cps-backend__check {
    display: flex;
    align-items: flex-start;
    gap: var(--ceu-space-3);
}
.cps-backend__check-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
    overflow-wrap: anywhere;
}
.cps-backend__check-name {
    font-weight: var(--ceu-weight-strong);
}
.cps-backend__error {
    padding-left: var(--ceu-space-2);
    border-left: 3px solid var(--ceu-danger);
}
</style>
