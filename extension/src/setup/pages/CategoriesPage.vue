<script setup lang="ts">
/**
 * Step 3 „Kategorien“ (wizard spec 5): creates the missing ones of the four categories (`ensureCategories`, which first
 * lets the operator see all of them, so an interrupted run or a second tab never creates one twice) and grants the
 * operator O1 (`grantOperator`, read back). Each created category is noted right away (spec 5 rule 3).
 */
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../../app/services';
import { CtForbiddenError } from '../../ct/errors';
import Banner from '../../ui/Banner.vue';
import Pill from '../../ui/Pill.vue';
import StatusLine from '../../ui/StatusLine.vue';
import type { SetupContext } from '../facts';
import type { SetupFacts } from '../plan';
import { ensureCategories, grantOperator, OperatorRightsNotEffectiveError } from '../provision/categories';
import { CATEGORY_NAMES } from '../rights';
import type { CreatedObject } from '../session';

const props = defineProps<{ facts: SetupFacts; context: SetupContext; recheck: () => Promise<boolean> }>();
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
    <p>{{ t('setup.categories.intro') }}</p>
    <ul class="cps-setup__categories">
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
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('setup.categories.creating')"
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
            {{ t('setup.categories.create') }}
        </button>
    </div>
</template>

<style scoped>
.cps-setup__categories {
    display: flex;
    flex-direction: column;
    gap: var(--cps-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
}
.cps-setup__categories li {
    display: flex;
    align-items: center;
    gap: var(--cps-space-3);
}
</style>
