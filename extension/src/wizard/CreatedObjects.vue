<script setup lang="ts">
/**
 * What the setup or the migration created (wizard spec 5 rule 3), one line each. Until `settings` name the new backend,
 * a stopped wizard may be cleaned up by hand with this list; from then on the installation runs on these objects, and
 * the note says so.
 */
import { useI18n } from 'vue-i18n';

defineProps<{ created: string[]; inUse: boolean }>();
const { t } = useI18n();
</script>

<template>
    <footer
        v-if="created.length > 0"
        class="cps-setup__created"
    >
        <h3>{{ t('setup.created.title') }}</h3>
        <p>{{ inUse ? t('setup.created.inUse') : t('setup.created.intro') }}</p>
        <ul>
            <li
                v-for="(line, i) in created"
                :key="i"
            >
                <bdi>{{ line }}</bdi>
            </li>
        </ul>
    </footer>
</template>

<style scoped>
.cps-setup__created {
    margin-top: var(--ceu-space-4);
    padding-top: var(--ceu-space-3);
    border-top: 1px solid var(--ceu-divider);
    font-size: var(--ceu-size-sm);
}
.cps-setup__created h3 {
    margin: 0 0 var(--ceu-space-2);
    font-size: var(--ceu-size-sm);
    font-weight: var(--ceu-weight-strong);
}
.cps-setup__created p,
.cps-setup__created ul {
    margin: 0 0 var(--ceu-space-2);
}
</style>
