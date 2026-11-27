<script setup lang="ts">
/**
 * „Sicherung“ (wizard spec 8.1, operators only): downloads one JSON file with the stored values of every category of the
 * module. The file holds the encrypted entries and the public key, no secret. The operator check (W3) runs again right
 * before the read, which first adds the operator's own read rights (`collectBackup`); a file the restore would refuse is
 * not offered (`collectBackup`'s self-check, I3). The backup of an outdated installation is collected through the
 * migration's support, if any (`OUTDATED_BACKUP`); without it, the page says the installation is outdated. Restoring is
 * `RestorePanel`.
 */
import { onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../app/services';
import { loadContext, loadOperator } from '../setup/facts';
import { Banner, PageHeader, StatusLine } from 'ct-extension-utils';
import { collectBackup, downloadBackup } from './collect';
import { backupFailureText } from './failure-text';
import { OUTDATED_BACKUP } from './outdated';
import RestorePanel from './RestorePanel.vue';

const { t } = useI18n();
const services = useServices();

const busy = ref(false);
const done = ref(false);
const error = ref<string | null>(null);
let alive = true;
onBeforeUnmount(() => (alive = false));

async function take(): Promise<void> {
    if (busy.value) return;
    busy.value = true;
    done.value = false;
    error.value = null;
    try {
        const { ct } = services;
        const context = await loadContext(ct);
        if (!(await loadOperator(ct, context.me.id)).operator) {
            if (alive) error.value = t('state.needsOperator');
            return;
        }
        const file = await collectBackup(ct, context, context.me.id, new Date(), services.ctBaseUrl, OUTDATED_BACKUP);
        downloadBackup(file);
        if (alive) done.value = true;
    } catch (e) {
        if (alive) error.value = backupFailureText(t, e);
    } finally {
        if (alive) busy.value = false;
    }
}
</script>

<template>
    <section class="cps-backup">
        <PageHeader
            icon="settings"
            :title="t('pages.backup')"
            :intro="t('backup.intro')"
        />
        <Banner kind="info">
            <p>{{ t('backup.safePlace') }}</p>
        </Banner>
        <StatusLine
            v-if="busy"
            kind="loading"
            :text="t('backup.taking')"
        />
        <Banner
            v-if="error"
            kind="error"
        >
            <p>{{ error }}</p>
        </Banner>
        <Banner
            v-if="done"
            kind="info"
        >
            <p>{{ t('backup.done') }}</p>
        </Banner>
        <div class="ceu-form-actions">
            <button
                type="button"
                class="ceu-btn"
                :disabled="busy"
                @click="take"
            >
                {{ t('backup.take') }}
            </button>
        </div>
        <RestorePanel />
    </section>
</template>

<style scoped>
.cps-backup {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-3);
}
.cps-backup p {
    margin: 0;
}
</style>
