<script setup lang="ts">
/**
 * Migration step 4 „Kategorien“ (wizard spec 7): creates what is missing of the four categories (`access` on an old
 * installation; `ensureCategories` reuses what exists, so a resume never creates one twice), grants the operator O1
 * (read back), and makes sure the old layout's marker `setupCompleted` exists with `{"setupCompleted": true}`, so the
 * state stays `migration-needed` after `settings` become layout 2 in step 9. The key in `encryptionSettings` stays.
 */
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '@/app/services';
import { CtForbiddenError } from '@/ct/errors';
import type { SetupContext } from '@/setup/facts';
import { ensureCategories, ensureSetupCompletedMarker, grantOperator, OperatorRightsNotEffectiveError } from '@/setup/provision/categories';
import { CATEGORY_NAMES } from '@/setup/rights';
import type { CreatedObject } from '@/setup/session';
import Banner from '@/ui/Banner.vue';
import Pill from '@/ui/Pill.vue';
import StatusLine from '@/ui/StatusLine.vue';
import type { MigrationFacts } from '../plan';

const props = defineProps<{ facts: MigrationFacts; context: SetupContext; recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ created: [object: CreatedObject]; done: [] }>();
const { t } = useI18n();
const services = useServices();

const running = ref(false);
const error = ref<string | null>(null);

async function run(): Promise<void> {
    if (running.value) return;
    running.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        const { ct } = services;
        const { ids, created } = await ensureCategories(ct, props.context.moduleId);
        for (const name of created) emit('created', { type: 'category', name, id: ids[name] });
        await grantOperator(ct, props.context.me.id, { catalog: await ct.permissionDefinitions(), categories: ids, departmentIds: [] });
        emit('created', { type: 'rights', name: 'O1', id: props.context.me.id });
        await ensureSetupCompletedMarker(ct, props.context.moduleId);
        emit('done');
    } catch (e) {
        if (e instanceof OperatorRightsNotEffectiveError) error.value = t('setup.categories.notEffective', { rights: e.missing.join(', ') });
        else if (e instanceof CtForbiddenError) error.value = t('setup.forbidden');
        else error.value = t('setup.failed');
    } finally {
        running.value = false;
    }
}
</script>

<template>
    <p>{{ t('migration.categories.intro') }}</p>
    <ul class="cps-migration__categories">
        <li
            v-for="name in CATEGORY_NAMES"
            :key="name"
        >
            <code>{{ name }}</code>
            <Pill :kind="facts.categories[name] ? 'ok' : 'neutral'">
                {{ facts.categories[name] ? t('setup.categories.ready') : t('setup.categories.todo') }}
            </Pill>
        </li>
    </ul>
    <p v-if="facts.encryptionSettingsEmpty === false">
        {{ t('migration.categories.keyKept') }}
    </p>
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('migration.categories.working')"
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
            @click="run"
        >
            {{ t('migration.categories.prepare') }}
        </button>
    </div>
</template>

<style scoped>
.cps-migration__categories {
    display: flex;
    flex-direction: column;
    gap: var(--cps-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
}
.cps-migration__categories li {
    display: flex;
    align-items: center;
    gap: var(--cps-space-3);
}
</style>
