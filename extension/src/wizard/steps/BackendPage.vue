<script setup lang="ts">
/**
 * Step 2 „Backend“ (wizard spec 5): the backend address (the rules of „Backend & Status“, `normalizeBackendUrl`) and
 * the pre-check `GET /v1/setup` (`precheck`). Nothing is written: the address stays in the wizard session and goes to
 * `settings` only in the last step. A typed address that breaks the rules is never contacted. The request carries no
 * token (`services.backend` gives one only to the configured backend, and there is none yet; `getSetup` never sends one).
 * Check names and the technical detail are the backend's plain text.
 *
 * Migration (wizard spec 7 step 3, W10, rule 4): the guide says to delete every file of the old backend first, upload
 * the new version and continue right away (ct-radius stops until it is updated); the old `backendUrl` is prefilled.
 */
import { computed, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { normalizeBackendUrl } from '../../admin/backend-url';
import { useServices } from '../../app/services';
import Banner from '../../ui/Banner.vue';
import Field from '../../ui/Field.vue';
import StatusLine from '../../ui/StatusLine.vue';
import { precheck, type PrecheckOutcome } from '@/setup/provision/connect';
import type { WizardMode } from '../mode';

const props = defineProps<{ appVersion: string; mode?: WizardMode; initialUrl?: string }>();
const emit = defineEmits<{ done: [url: string] }>();
const { t } = useI18n();
const services = useServices();

const URL_ERRORS = { 'not-https': 'notHttps', credentials: 'credentials', query: 'query', fragment: 'fragment', invalid: 'invalid', invisible: 'invisible', 'host-encoding': 'hostEncoding' } as const;

const input = ref(props.initialUrl ?? '');
const checked = computed(() => normalizeBackendUrl(input.value));
const urlError = computed(() => (input.value === '' || checked.value.ok ? undefined : t(`backend.urlErrors.${URL_ERRORS[checked.value.reason]}`)));
const running = ref(false);
const outcome = shallowRef<Exclude<PrecheckOutcome, { kind: 'ok' }> | null>(null);
const failed = ref(false);

async function check(): Promise<void> {
    const typed = checked.value;
    if (!typed.ok || running.value) return;
    running.value = true;
    outcome.value = null;
    failed.value = false;
    try {
        const result = await precheck(typed.url, props.appVersion, (url) => services.backend(url));
        if (result.kind === 'ok') emit('done', typed.url);
        else outcome.value = result;
    } catch {
        failed.value = true;
    } finally {
        running.value = false;
    }
}
</script>

<template>
    <Banner
        v-if="mode === 'migration'"
        kind="info"
    >
        <p>{{ t('migration.backend.guide') }}</p>
        <p>{{ t('migration.backend.ctRadius') }}</p>
    </Banner>
    <p>{{ t('setup.backend.intro') }}</p>
    <Field
        id="cps-setup-backend-url"
        v-slot="{ id, describedby, invalid }"
        :label="t('backend.urlLabel')"
        :help="t('backend.urlHelp')"
        :error="urlError"
    >
        <input
            :id="id"
            v-model="input"
            class="cps-setup__url"
            type="text"
            inputmode="url"
            autocomplete="off"
            spellcheck="false"
            :aria-describedby="describedby"
            :aria-invalid="invalid"
        >
    </Field>
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('setup.backend.checking')"
    />
    <Banner
        v-if="outcome"
        kind="error"
    >
        <template v-if="outcome.kind === 'certificate'">
            <p>{{ t('setup.backend.certificate') }}</p>
        </template>
        <template v-else-if="outcome.kind === 'not-ctpassstore'">
            <p>{{ t('setup.backend.notCtPassStore') }}</p>
        </template>
        <template v-else-if="outcome.kind === 'configured'">
            <p>{{ t('setup.backend.configured') }}</p>
            <p>{{ t('setup.backend.configuredCauses') }}</p>
        </template>
        <template v-else-if="outcome.kind === 'misconfigured'">
            <p>{{ t('setup.backend.misconfigured') }}</p>
            <details v-if="outcome.detail">
                <summary>{{ t('state.details') }}</summary>
                <p>{{ outcome.detail }}</p>
            </details>
        </template>
        <template v-else-if="outcome.kind === 'version'">
            <p>{{ t('setup.backend.version', { backend: outcome.detail ?? '?', app: appVersion }) }}</p>
        </template>
        <template v-else-if="outcome.kind === 'tests'">
            <p>{{ t('setup.backend.tests') }}</p>
            <ul class="cps-setup__failed">
                <li
                    v-for="(name, i) in outcome.failed"
                    :key="i"
                >
                    <bdi>{{ name }}</bdi>
                </li>
            </ul>
        </template>
    </Banner>
    <Banner
        v-if="failed"
        kind="error"
    >
        <p>{{ t('setup.failed') }}</p>
    </Banner>
    <div class="cps-form-actions">
        <button
            type="button"
            class="cps-btn cps-btn--primary"
            :disabled="!checked.ok || running"
            @click="check"
        >
            {{ t('setup.backend.check') }}
        </button>
    </div>
</template>

<style scoped>
.cps-setup__url {
    width: 100%;
    max-width: 32rem;
}
.cps-setup__failed {
    margin: 0;
    padding-left: var(--cps-space-5);
}
</style>
