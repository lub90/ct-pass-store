<script setup lang="ts">
/**
 * The hint on the setup's backend step for an old installation (v0.0.0): a planted layout-2 value can bring the setup
 * instead of the migration (security review Q3b).
 */
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
</script>

<template>
    <p class="cps-setup__old-installation">
        {{ t('setup.backend.oldInstallation') }}
    </p>
</template>
