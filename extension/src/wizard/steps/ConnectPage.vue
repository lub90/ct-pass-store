<script setup lang="ts">
/**
 * Step 8 „Verbinden“ (wizard spec 5, backend spec 4.10): first `settings` with the new `oauthClientId` and **without**
 * `backendUrl` (a new value gets the policy defaults; an existing one keeps its rules and texts), with `access` already
 * holding the groups and `serviceUser` (wizard spec 5 steps 5 and 6). A reconnect leaves `settings` untouched: step 10
 * writes the new client and the address together (wizard spec 6 item 2). Then `POST /v1/setup` with the service user's login and password
 * and the OAuth client.
 *
 * - `201`: the web-cron address and the `CLEANUP_TOKEN` are shown once, here only (W12); the token is never stored,
 *   never put into the wizard session, and gone when the page is left. So „Weiter“ needs the operator's confirmation
 *   that they saved it or need no web cron.
 * - `422`: the failed checks (names and messages, the backend's plain text); the retry sends the same values.
 * - Another problem: a general text, the backend's own under „Details“; retry.
 * - No answer: retry. `409`: the binding login of step 9 decides whether the setup was ours.
 *
 * `prepare` runs after the operator check and before `settings` are written (the migration's support converts an
 * outdated installation's value in place there); then as in the setup.
 */
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../../app/services';
import { backendBase, type SetupDone } from '../../backend/api';
import { BackendProblem, BackendUnreachable } from '../../backend/problems';
import { CtForbiddenError } from 'ct-utils';
import { SCHEMA_VERSION, type SettingsV2 } from '../../model/schemas';
import { Banner, SecretField, StatusLine } from 'ct-extension-utils';
import type { SetupSession } from '@/setup/session';
import type { WizardMode } from '../mode';

/** Wizard spec 5 rule 7: the policy of a new `settings` value. */
const DEFAULTS = { requirePasswordForPasswordChange: true, allowCustomPassword: false, passwordLength: 12 } as const;

const props = defineProps<{
    session: SetupSession;
    mode: WizardMode;
    recheck: () => Promise<boolean>;
    /** Runs after the operator check and before `settings` are written; not in the reconnect. */
    prepare?: () => Promise<void>;
}>();
const emit = defineEmits<{ done: [result: NonNullable<SetupSession['done']>] }>();
const { t } = useI18n();
const services = useServices();

const running = ref(false);
const tried = ref(false);
const failedTests = ref<{ name: string; message: string }[]>([]);
const error = ref<string | null>(null);
/** The backend's own text (English, technical) for a problem without failed checks; under „Details“ only. */
const errorDetail = ref<string | null>(null);
/** The `201` answer, with the cron token: only while this page is shown. */
const answer = shallowRef<SetupDone | null>(null);
/** The operator saved the token or needs no web cron. */
const cronConfirmed = ref(false);
const cronUrl = computed(() => (props.session.backendUrl ? `${backendBase(props.session.backendUrl)}/cleanup?apply=1` : ''));
let alive = true;
onBeforeUnmount(() => {
    alive = false;
    answer.value = null;
});

/** `settings` with the new client and without `backendUrl` (E6: the address is written last, in step 10). */
async function writeSettings(oauthClientId: string): Promise<void> {
    const { store } = services;
    const read = await store.readSettings();
    let base: SettingsV2;
    let revision: number;
    if (read.state === 'ok') {
        if (read.value.oauthClientId === oauthClientId && read.value.backendUrl === undefined) return;
        base = read.value;
        revision = read.value.revision;
    } else if (read.state === 'missing' || read.state === 'invalid') {
        base = { schema: SCHEMA_VERSION, revision: 0, ...DEFAULTS };
        revision = read.state === 'invalid' ? (read.revision ?? 0) : 0;
    } else throw new Error(`settings can't be written: ${read.state}`);
    const next: SettingsV2 = { ...base, oauthClientId };
    delete next.backendUrl;
    await store.saveSettings(next, revision);
}

/** `access` already holds the groups and the service user (wizard spec 5 steps 5, 6); nothing to write, only to check. */
async function checkAccess(): Promise<void> {
    const read = await services.store.readAccess();
    if (read.state !== 'ok' || !read.value.serviceUser) throw new Error('access holds no service user');
}

async function connect(): Promise<void> {
    const { backendUrl, oauth, password, serviceLogin } = props.session;
    if (running.value || !backendUrl || !oauth || password === undefined || serviceLogin === undefined) return;
    running.value = true;
    error.value = null;
    errorDetail.value = null;
    failedTests.value = [];
    try {
        if (!(await props.recheck())) return;
        if (props.mode !== 'reconnect') {
            if (props.prepare) await props.prepare();
            await writeSettings(oauth.identifier);
        }
        await checkAccess();
        tried.value = true;
        const done = await services.backend(backendUrl).postSetup({ serviceLogin, servicePassword: password, oauthClientId: oauth.identifier, oauthClientSecret: oauth.secret });
        if (alive) answer.value = done;
    } catch (e) {
        if (!alive) return;
        if (e instanceof BackendProblem && e.status === 422) {
            failedTests.value = (e.tests ?? []).filter((test) => test.status === 'fail').map(({ name, message }) => ({ name, message }));
            if (failedTests.value.length === 0) error.value = t('setup.failed');
        } else if (e instanceof BackendProblem && e.status === 409) emit('done', { conflict: true });
        else if (e instanceof BackendUnreachable) error.value = t('setup.connect.unreachable');
        else if (e instanceof CtForbiddenError) error.value = t('setup.forbidden');
        else {
            error.value = t('setup.failed');
            if (e instanceof BackendProblem && e.detail) errorDetail.value = e.detail;
        }
    } finally {
        if (alive) running.value = false;
    }
}

function next(): void {
    const done = answer.value;
    if (!done || !cronConfirmed.value) return;
    answer.value = null;
    emit('done', { instanceUrl: done.instanceUrl, oauthClientId: done.oauthClientId, version: done.version, tests: done.tests });
}
</script>

<template>
    <p>{{ t('setup.connect.intro') }}</p>
    <template v-if="answer">
        <Banner kind="info">
            <p>{{ t('setup.connect.connected') }}</p>
        </Banner>
        <section class="cps-setup__cron">
            <h3>{{ t('setup.connect.cronTitle') }}</h3>
            <p>{{ t('setup.connect.cronIntro') }}</p>
            <SecretField
                :label="t('setup.connect.cronUrl')"
                :value="cronUrl"
                :copy-label="t('setup.connect.copyUrl')"
                :copied-label="t('setup.connect.copied')"
                readonly
                revealed
                mono
            />
            <SecretField
                :label="t('setup.connect.cronHeader')"
                :value="`Bearer ${answer.cleanupToken}`"
                :copy-label="t('setup.connect.copyToken')"
                :copied-label="t('setup.connect.copied')"
                :help="t('setup.connect.cronToken')"
                readonly
                revealed
                mono
            />
            <Banner kind="warning">
                <p>{{ t('setup.connect.cronOnce') }}</p>
            </Banner>
        </section>
        <label class="cps-setup__cron-confirm">
            <input
                v-model="cronConfirmed"
                type="checkbox"
            >
            <span>{{ t('setup.connect.cronConfirm') }}</span>
        </label>
        <div class="ceu-form-actions">
            <button
                type="button"
                class="ceu-btn ceu-btn--primary"
                :disabled="!cronConfirmed"
                @click="next"
            >
                {{ t('setup.next') }}
            </button>
        </div>
    </template>
    <template v-else>
        <StatusLine
            v-if="running"
            kind="loading"
            :text="t('setup.connect.working')"
        />
        <Banner
            v-if="failedTests.length > 0"
            kind="error"
        >
            <p>{{ t('setup.connect.tests') }}</p>
            <ul class="cps-setup__failed">
                <li
                    v-for="(test, i) in failedTests"
                    :key="i"
                >
                    <bdi>{{ test.name }}</bdi>: <bdi>{{ test.message }}</bdi>
                </li>
            </ul>
        </Banner>
        <Banner
            v-if="error"
            kind="error"
        >
            <p>{{ error }}</p>
            <details v-if="errorDetail">
                <summary>{{ t('state.details') }}</summary>
                <p>{{ errorDetail }}</p>
            </details>
        </Banner>
        <div class="ceu-form-actions">
            <button
                type="button"
                class="ceu-btn ceu-btn--primary"
                :disabled="running"
                @click="connect"
            >
                {{ tried ? t('setup.retry') : t('setup.connect.submit') }}
            </button>
        </div>
    </template>
</template>

<style scoped>
.cps-setup__cron {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-2);
}
.cps-setup__cron h3,
.cps-setup__cron p {
    margin: 0;
}
.cps-setup__cron h3 {
    font-size: var(--ceu-size);
    font-weight: var(--ceu-weight-strong);
}
.cps-setup__cron-confirm {
    display: flex;
    align-items: flex-start;
    gap: var(--ceu-space-2);
}
.cps-setup__failed {
    margin: 0;
    padding-left: var(--ceu-space-5);
}
</style>
