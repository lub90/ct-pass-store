<script setup lang="ts">
/**
 * Step „Kategorien“ shared by the setup (wizard spec 5 step 3) and the migration's support: creates the missing ones of
 * the four categories (`ensureCategories`, which first lets the operator see all of them, so an interrupted run or a
 * second tab never creates one twice) and grants the operator O1 (`grantOperator`, read back). Each created category
 * is noted right away (spec 5 rule 3). Then the wizard's own `finish` runs, and only after it `done`; its errors show
 * like the page's own. The wizard gives its texts (default: the setup's) and a `note` after the list.
 */
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '@/app/services';
import { CtForbiddenError } from 'ct-utils';
import { Banner, Pill, StatusLine } from 'ct-extension-utils';
import type { SetupContext } from '@/setup/facts';
import type { SetupFacts } from '@/setup/plan';
import { ensureCategories, grantOperator, OperatorRightsNotEffectiveError } from '@/setup/provision/categories';
import { CATEGORY_NAMES } from '@/setup/rights';
import type { CreatedObject } from '@/setup/session';

/** The wizard's texts: the intro above the list, the status while it runs, the button. */
export interface CategoriesTexts {
    intro: string;
    working: string;
    action: string;
}

const props = defineProps<{
    facts: Pick<SetupFacts, 'categories'>;
    context: SetupContext;
    recheck: () => Promise<boolean>;
    texts?: CategoriesTexts;
    /** Runs after O1 is granted and before `done`. */
    finish?: () => Promise<void>;
}>();
const emit = defineEmits<{ created: [object: CreatedObject]; done: [] }>();
const { t } = useI18n();
const services = useServices();

const shown = computed<CategoriesTexts>(
    () => props.texts ?? { intro: t('setup.categories.intro'), working: t('setup.categories.creating'), action: t('setup.categories.create') },
);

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
        emit('created', { type: 'rights', name: props.context.me.name, id: props.context.me.id });
        await props.finish?.();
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
    <p>{{ shown.intro }}</p>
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
    <slot name="note" />
    <StatusLine
        v-if="running"
        kind="loading"
        :text="shown.working"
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
            @click="run"
        >
            {{ shown.action }}
        </button>
    </div>
</template>

<style scoped>
.cps-setup__categories {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
}
.cps-setup__categories li {
    display: flex;
    align-items: center;
    gap: var(--ceu-space-3);
}
</style>
