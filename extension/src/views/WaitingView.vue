<script setup lang="ts">
/**
 * The waiting text for everyone but the operator, who gets the wizard instead (spec 3.3, 5.2): on `setup-needed`, and
 * on an outdated installation while a migration's hook in `App.vue` shows it there.
 */
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>

<template>
    <p>{{ t('state.waiting') }}</p>
</template>
