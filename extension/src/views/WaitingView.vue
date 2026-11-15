<script setup lang="ts">
/**
 * `setup-needed` for everyone but the operator (who gets the setup wizard instead) and `migration-needed` (spec 3.3,
 * 5.2): the waiting text; operators in `migration-needed` also learn that the migration assistant (wizard spec part B)
 * isn't available yet.
 */
import { useI18n } from 'vue-i18n';
import Banner from '../ui/Banner.vue';

defineProps<{ operator: boolean }>();
const { t } = useI18n();
</script>

<template>
    <p>{{ t('state.waiting') }}</p>
    <Banner
        v-if="operator"
        kind="info"
    >
        <p>{{ t('state.migrationNote') }}</p>
    </Banner>
</template>
