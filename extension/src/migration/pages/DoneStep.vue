<script setup lang="ts">
/**
 * Migration step 10 „Fertig“ (wizard spec 7, E6): writes `backendUrl` into `settings`, **then** deletes the old marker
 * `setupCompleted` (`deleteSetupCompleted`, whose precondition is the stored `backendUrl`). Until the marker is gone
 * the state stays `migration-needed`.
 *
 * - `backendUrl` only after a passed binding check (checked here again, defence in depth) and only while `settings`
 *   still hold the client of step 7 (another tab may have changed it).
 * - A resume after the address was written but before the marker was deleted (a reload, the session's secrets gone):
 *   only the marker is deleted. Unless this session's binding check passed for the stored address and client, the page
 *   shows the stored address's host and asks the backend-address dialog (`confirmBackendUrlChange`) first: the value
 *   may have been written outside the migration (security review F3). Declining deletes nothing.
 * - The operator check (W3) runs before each of the two writes.
 * Then the self-test runs once with the login of step 9. Test names and messages are the backend's plain text.
 */
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { confirmBackendUrlChange } from '@/admin/backend-url-confirm';
import { useServices } from '@/app/services';
import type { SelfTestResult } from '@/backend/api';
import { CtForbiddenError } from '@/ct/errors';
import type { SetupContext } from '@/setup/facts';
import { deleteSetupCompleted } from '@/setup/provision/categories';
import Banner from '@/ui/Banner.vue';
import Pill from '@/ui/Pill.vue';
import StatusLine from '@/ui/StatusLine.vue';
import { useConfirm } from '@/ui/useConfirm';
import type { MigrationSession } from '../session';

const props = defineProps<{
    session: MigrationSession;
    context: SetupContext;
    recheck: () => Promise<boolean>;
    /** The `backendUrl` stored in `settings` when the page was planned (a resume of step 10), if any. */
    storedBackendUrl?: string | undefined;
    /** Called right after `settings` name the new backend and client (also when the page was left during the save). */
    written: (values: { backendUrl: string; oauthClientId: string }) => void;
}>();
const emit = defineEmits<{ finished: []; next: [] }>();
const { t } = useI18n();
const services = useServices();
const confirm = useConfirm();

const running = ref(false);
const finished = ref(false);
const error = ref<string | null>(null);
const selfTest = shallowRef<SelfTestResult | null>(null);
const selfTestFailed = ref(false);
const cronMissed = ref(false);
const declined = ref(false);
let alive = true;
onBeforeUnmount(() => (alive = false));

/** This session's binding check passed for exactly this address and client. */
const boundHere = (backendUrl: string | undefined, oauthClientId: string | undefined): boolean =>
    props.session.binding === 'ok' && props.session.backendUrl === backendUrl && props.session.oauth?.identifier === oauthClientId;

/** The host of the stored address, shown before it is accepted on a resume (F3); `null` when this session checked it. */
const storedHost = computed(() => {
    const url = props.storedBackendUrl;
    if (url === undefined || (props.session.binding === 'ok' && props.session.backendUrl === url)) return null;
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
});

class Declined extends Error {}

/**
 * Writes `backendUrl` unless `settings` hold it already; returns the address written now, or null. A stored address
 * this session didn't check is accepted only after the operator confirmed it in the backend-address dialog.
 */
async function writeBackendUrl(): Promise<string | null> {
    const { store } = services;
    const read = await store.readSettings();
    if (read.state !== 'ok') throw new Error(`settings can't be read: ${read.state}`);
    const stored = read.value.backendUrl;
    if (stored !== undefined) {
        if (!boundHere(stored, read.value.oauthClientId) && !(await confirmBackendUrlChange(confirm, t, stored, null))) throw new Declined();
        return null;
    }
    const { backendUrl, oauth, binding } = props.session;
    if (!backendUrl || !oauth || binding !== 'ok') throw new Error('the binding check has not passed');
    // Another tab changed the client meanwhile: this address isn't bound to it.
    if (read.value.oauthClientId !== oauth.identifier) throw new Error('settings no longer hold the client of this migration');
    await store.saveSettings({ ...read.value, backendUrl }, read.value.revision);
    props.written({ backendUrl, oauthClientId: oauth.identifier });
    return backendUrl;
}

async function finish(): Promise<void> {
    if (running.value) return;
    running.value = true;
    error.value = null;
    declined.value = false;
    let wrote: string | null;
    // Read before `finished`: the wizard drops the session's step-8 result with its secrets.
    const missed = props.session.done?.conflict === true;
    try {
        if (!(await props.recheck())) return;
        wrote = await writeBackendUrl();
        if (!(await props.recheck())) return;
        await deleteSetupCompleted(services.ct, props.context, props.context.me.id);
        if (!alive) return;
        finished.value = true;
        cronMissed.value = wrote !== null && missed;
        emit('finished');
    } catch (e) {
        if (!alive) return;
        if (e instanceof Declined) declined.value = true;
        else error.value = e instanceof CtForbiddenError ? t('setup.forbidden') : t('setup.failed');
        return;
    } finally {
        if (alive) running.value = false;
    }
    if (wrote === null) return;
    try {
        const result = await services.backend(wrote).selfTest();
        if (alive) selfTest.value = result;
    } catch {
        if (alive) selfTestFailed.value = true;
    }
}
</script>

<template>
    <template v-if="finished">
        <Banner kind="info">
            <p>{{ t('migration.done.finished') }}</p>
        </Banner>
        <section
            v-if="selfTest"
            class="cps-migration__selftest"
        >
            <p>{{ t('setup.done.selfTest') }}</p>
            <ul>
                <li
                    v-for="(test, i) in selfTest.tests"
                    :key="i"
                >
                    <Pill :kind="test.status === 'ok' ? 'ok' : 'error'">
                        {{ test.status === 'ok' ? t('setup.done.ok') : t('setup.done.fail') }}
                    </Pill>
                    <bdi>{{ test.name }}</bdi>
                </li>
            </ul>
        </section>
        <Banner
            v-if="selfTestFailed"
            kind="warning"
        >
            <p>{{ t('setup.done.selfTestFailed') }}</p>
        </Banner>
        <Banner
            v-if="cronMissed"
            kind="warning"
        >
            <p>{{ t('setup.done.cronMissed') }}</p>
        </Banner>
        <div class="cps-form-actions">
            <button
                type="button"
                class="cps-btn cps-btn--primary"
                @click="emit('next')"
            >
                {{ t('migration.done.next') }}
            </button>
        </div>
    </template>
    <template v-else>
        <p>{{ t('migration.done.intro') }}</p>
        <Banner
            v-if="storedHost !== null"
            kind="warning"
        >
            <p>{{ t('migration.done.storedAddress') }} <strong class="cps-migration__stored-host"><bdi>{{ storedHost }}</bdi></strong></p>
        </Banner>
        <Banner
            v-if="declined"
            kind="info"
        >
            <p>{{ t('migration.done.declined') }}</p>
        </Banner>
        <StatusLine
            v-if="running"
            kind="loading"
            :text="t('migration.done.working')"
        />
        <Banner
            v-if="error"
            kind="error"
        >
            <p>{{ error }}</p>
        </Banner>
        <div class="cps-form-actions">
            <button
                type="button"
                class="cps-btn cps-btn--primary"
                :disabled="running"
                @click="finish"
            >
                {{ t('migration.done.submit') }}
            </button>
        </div>
    </template>
</template>

<style scoped>
.cps-migration__selftest p {
    margin: 0 0 var(--cps-space-2);
}
.cps-migration__selftest ul {
    margin: 0;
    padding: 0;
    list-style: none;
}
.cps-migration__selftest li {
    display: flex;
    align-items: center;
    gap: var(--cps-space-2);
}
</style>
