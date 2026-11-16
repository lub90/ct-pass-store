<script setup lang="ts">
/**
 * Step 1 „Voraussetzungen“ (wizard spec 5, W3): what the person lacks to be the operator, each with where to set it in
 * ChurchTools. Without `create custom category` the super-admin check isn't made (`loadOperatorStatus` saves the call
 * ChurchTools refuses to non-admins), so `superAdmin: false` then means "unknown" and the page says so instead of
 * claiming the person is no super admin.
 */
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Banner } from 'ct-extension-utils';
import type { OperatorStatus } from '@/setup/provision/operator';

const props = defineProps<{ status: OperatorStatus; busy: boolean }>();
const emit = defineEmits<{ recheck: [] }>();
const { t } = useI18n();

/** `create custom category` first: without it nothing else can be checked. */
const missing = computed(() => {
    const items: { text: string; path: string }[] = [];
    const module = t('setup.requirements.paths.module');
    if (props.status.missing.includes('create custom category')) items.push({ text: t('setup.requirements.createCategory'), path: module });
    if (props.status.missing.includes('view')) items.push({ text: t('setup.requirements.view'), path: module });
    if (!props.status.missing.includes('create custom category') && !props.status.superAdmin) {
        items.push({ text: t('setup.requirements.superAdmin'), path: t('setup.requirements.paths.superAdmin') });
    }
    return items;
});
const superAdminUnknown = computed(() => props.status.missing.includes('create custom category'));
</script>

<template>
    <p>{{ t('setup.requirements.intro') }}</p>
    <Banner
        kind="warning"
        :title="t('setup.requirements.missingTitle')"
    >
        <ul class="cps-setup__missing">
            <li
                v-for="(item, i) in missing"
                :key="i"
            >
                {{ item.text }}
                <span class="cps-setup__path">{{ t('setup.requirements.path', { path: item.path }) }}</span>
            </li>
        </ul>
        <p v-if="superAdminUnknown">
            {{ t('setup.requirements.superAdminUnknown') }}
        </p>
    </Banner>
    <div class="ceu-form-actions">
        <button
            type="button"
            class="ceu-btn ceu-btn--primary"
            :disabled="busy"
            @click="emit('recheck')"
        >
            {{ t('setup.requirements.recheck') }}
        </button>
    </div>
</template>

<style scoped>
.cps-setup__missing {
    margin: 0;
    padding-left: var(--ceu-space-5);
}
.cps-setup__path {
    display: block;
    color: var(--ceu-text-muted);
}
</style>
