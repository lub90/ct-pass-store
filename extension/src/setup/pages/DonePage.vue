<script setup lang="ts">
/**
 * Step 10 „Fertig“ (wizard spec 5): the last write of the setup (E6), only after a passed binding check (checked here
 * again, defence in depth):
 * - setup: `backendUrl` into `settings`, only while `settings` still hold the client of step 7;
 * - reconnect (wizard spec 6 item 2): the new `oauthClientId` and `backendUrl` in one save, only while `settings` still hold the
 *   client this reconnect replaces.
 * Then the replaced client is deleted (settings no longer name it), the wizard ends (its secrets are dropped) and the
 * self-test `GET /v1/test` runs once with the login of step 9 (the operator is an admin, W11). The created objects
 * stay listed below the page. Test names and messages are the backend's plain text.
 */
import { onBeforeUnmount, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../../app/services';
import type { SelfTestResult } from '../../backend/api';
import { CtForbiddenError, CtHttpError } from 'ct-utils';
import { Banner, Pill, StatusLine } from 'ct-extension-utils';
import CronMissed from '@/wizard/CronMissed.vue';
import { staleOAuthClient, type SetupFacts, type SetupMode } from '../plan';
import { deleteBackendOAuthClient } from '../provision/oauth-client';
import type { SetupSession } from '../session';

const props = defineProps<{
    session: SetupSession;
    facts: SetupFacts;
    mode: SetupMode;
    recheck: () => Promise<boolean>;
    /**
     * Called right after `settings` name the new backend and client, also when the page was left during the save (an
     * unmounted page can't emit): the app must follow what is stored.
     */
    written: (values: { backendUrl: string; oauthClientId: string }) => void;
}>();
const emit = defineEmits<{ finished: [] }>();
const { t } = useI18n();
const services = useServices();

const running = ref(false);
const finished = ref(false);
const error = ref<string | null>(null);
const selfTest = shallowRef<SelfTestResult | null>(null);
const selfTestFailed = ref(false);
/** Step 8 ended with `409` (the `201` got lost): the cron token was never shown here. Kept past the wizard's end. */
const cronMissed = ref(false);
/** The replaced client couldn't be deleted: the operator deletes it in ChurchTools. */
const leftOver = ref<string | null>(null);
let alive = true;
onBeforeUnmount(() => (alive = false));

async function finish(): Promise<void> {
    const { backendUrl, oauth, binding } = props.session;
    if (running.value || !backendUrl || !oauth || binding !== 'ok') return;
    const stale = staleOAuthClient(props.facts, props.session, props.mode);
    running.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        const { store } = services;
        const read = await store.readSettings();
        // Another tab changed the client meanwhile: this address isn't bound to it.
        const expected = props.mode === 'reconnect' ? props.session.staleOAuthIdentifier : oauth.identifier;
        if (read.state !== 'ok') throw new Error("settings can't be read");
        // An earlier try stored both, but its answer got lost: nothing left to write.
        const saved = read.value.backendUrl === backendUrl && read.value.oauthClientId === oauth.identifier;
        if (!saved) {
            if (expected === undefined || read.value.oauthClientId !== expected) throw new Error('settings no longer hold the client of this setup');
            await store.saveSettings({ ...read.value, oauthClientId: oauth.identifier, backendUrl }, read.value.revision);
        }
        // Read before `finished`: the wizard drops the session's step-8 result with its secrets.
        const missed = props.session.done?.conflict === true;
        props.written({ backendUrl, oauthClientId: oauth.identifier });
        if (!alive) return;
        finished.value = true;
        cronMissed.value = missed;
        emit('finished');
    } catch (e) {
        if (alive) error.value = e instanceof CtForbiddenError ? t('setup.forbidden') : t('setup.failed');
        return;
    } finally {
        if (alive) running.value = false;
    }
    if (stale?.deleteWhen === 'afterBinding') {
        try {
            await deleteBackendOAuthClient(services.ct, stale.identifier);
        } catch (e) {
            if (alive && !(e instanceof CtHttpError && e.status === 404)) leftOver.value = stale.identifier;
        }
    }
    try {
        const result = await services.backend(backendUrl).selfTest();
        if (alive) selfTest.value = result;
    } catch {
        if (alive) selfTestFailed.value = true;
    }
}

function reload(): void {
    if (services.reloadPage) services.reloadPage();
    else window.location.reload();
}
</script>

<template>
    <template v-if="finished">
        <Banner kind="info">
            <p>{{ t('setup.done.finished') }}</p>
        </Banner>
        <section
            v-if="selfTest"
            class="cps-setup__selftest"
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
            v-if="leftOver"
            kind="warning"
        >
            <p>{{ t('setup.done.leftOver', { id: leftOver }) }}</p>
        </Banner>
        <Banner
            v-if="selfTestFailed"
            kind="warning"
        >
            <p>{{ t('setup.done.selfTestFailed') }}</p>
        </Banner>
        <CronMissed v-if="cronMissed" />
        <p>{{ t('setup.done.backup') }}</p>
        <div class="ceu-form-actions">
            <button
                type="button"
                class="ceu-btn ceu-btn--primary"
                @click="reload"
            >
                {{ t('setup.done.reload') }}
            </button>
        </div>
    </template>
    <template v-else>
        <p>{{ t('setup.done.intro') }}</p>
        <StatusLine
            v-if="running"
            kind="loading"
            :text="t('setup.done.working')"
        />
        <Banner
            v-if="error"
            kind="error"
        >
            <p>{{ error }}</p>
        </Banner>
        <div class="ceu-form-actions">
            <button
                type="button"
                class="ceu-btn ceu-btn--primary"
                :disabled="running"
                @click="finish"
            >
                {{ t('setup.done.submit') }}
            </button>
        </div>
    </template>
</template>

<style scoped>
.cps-setup__selftest p {
    margin: 0 0 var(--ceu-space-2);
}
.cps-setup__selftest ul {
    margin: 0;
    padding: 0;
    list-style: none;
}
.cps-setup__selftest li {
    display: flex;
    align-items: center;
    gap: var(--ceu-space-2);
}
</style>
