<script setup lang="ts">
/**
 * `setup-needed` and `migration-needed` (spec 3.3, 5.2): everyone sees the waiting text; operator people also
 * learn that the setup assistant sets it up and isn't available yet (it replaces this page then).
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
        <p>{{ t('state.setupNote') }}</p>
    </Banner>
</template>
