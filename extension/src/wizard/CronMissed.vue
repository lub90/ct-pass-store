<script setup lang="ts">
/**
 * Last page of the setup and the migration, when step 8 ended with `409` (the `201` got lost): the web-cron token was
 * never shown. Says so and links to the operations guide, which the release zips don't contain.
 */
import { useI18n } from 'vue-i18n';
import { Banner } from 'ct-extension-utils';
import { webCronUrl } from '@/app/links';
import { useAppState } from '@/app/useAppState';

const { t } = useI18n();
const { appVersion } = useAppState();
</script>

<template>
    <Banner
        kind="warning"
        class="cps-cron-missed"
    >
        <p>{{ t('setup.done.cronMissed') }}</p>
        <p>
            <a
                class="ceu-link"
                :href="webCronUrl(appVersion)"
                target="_blank"
                rel="noopener noreferrer"
            >{{ t('setup.done.cronGuide') }}</a>
        </p>
    </Banner>
</template>
