<script setup lang="ts">
/**
 * `setup-needed` and `outdated-installation` for everyone but the operator (who gets the setup or the migration wizard
 * instead, spec 3.3, 5.2): the waiting text.
 */
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>

<template>
    <p>{{ t('state.waiting') }}</p>
</template>
