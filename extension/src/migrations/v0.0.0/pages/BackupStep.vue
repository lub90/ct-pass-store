<script setup lang="ts">
/**
 * Migration step 2 „Sicherung“ (wizard spec 7, maintainer 2026-11-16): before any write, the backup of every existing
 * category (part C's `collectBackup` with this migration's support `V000_BACKUP`, `layout: "old"` on an old instance)
 * is created and handed to the browser as a download. „Weiter“ only after the download **and** the ticked checkbox.
 * Reading only: `collectBackup` adds the operator's own read rights and never revokes any; the operator check (W3) runs
 * right before it.
 *
 * The file is checked by the restore's own reader before it is offered (security review F5, in `collectBackup` since I3):
 * a backup the restore would refuse is never offered nor counted, and the page names the category that doesn't fit.
 */
import { onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '@/app/services';
import { collectBackup, downloadBackup } from '@/backup/collect';
import { backupFailureText } from '@/backup/failure-text';
import type { SetupContext } from '@/setup/facts';
import { V000_BACKUP } from '../backup';
import { Banner, StatusLine } from 'ct-extension-utils';

const props = defineProps<{ context: SetupContext; recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ downloaded: []; done: [] }>();
const { t } = useI18n();
const services = useServices();

const running = ref(false);
const downloaded = ref(false);
const confirmed = ref(false);
const error = ref<string | null>(null);
let alive = true;
onBeforeUnmount(() => (alive = false));

async function create(): Promise<void> {
    if (running.value) return;
    running.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        const file = await collectBackup(services.ct, props.context, props.context.me.id, new Date(), services.ctBaseUrl, V000_BACKUP);
        downloadBackup(file);
        if (!alive) return;
        downloaded.value = true;
        emit('downloaded');
    } catch (e) {
        if (alive) error.value = backupFailureText(t, e);
    } finally {
        if (alive) running.value = false;
    }
}

function next(): void {
    if (downloaded.value && confirmed.value) emit('done');
}
</script>

<template>
    <p>{{ t('migration.backup.intro') }}</p>
    <Banner kind="info">
        <p>{{ t('backup.safePlace') }}</p>
    </Banner>
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('migration.backup.creating')"
    />
    <Banner
        v-if="error"
        kind="error"
    >
        <p>{{ error }}</p>
    </Banner>
    <p v-if="downloaded">
        {{ t('migration.backup.downloaded') }}
    </p>
    <div class="ceu-form-actions">
        <button
            type="button"
            class="ceu-btn"
            :disabled="running"
            @click="create"
        >
            {{ t('migration.backup.create') }}
        </button>
    </div>
    <label class="cps-migration__backup-confirm">
        <input
            v-model="confirmed"
            type="checkbox"
            :disabled="!downloaded"
        >
        {{ t('migration.backup.confirm') }}
    </label>
    <div class="ceu-form-actions">
        <button
            type="button"
            class="ceu-btn ceu-btn--primary"
            :disabled="!downloaded || !confirmed"
            @click="next"
        >
            {{ t('setup.next') }}
        </button>
    </div>
</template>

<style scoped>
.cps-migration__backup-confirm {
    display: flex;
    align-items: flex-start;
    gap: var(--ceu-space-2);
}
/* Fingers: the label is the checkbox's target (44 px, also when its text wraps to two lines). */
@media (pointer: coarse) {
    .cps-migration__backup-confirm {
        min-height: 44px;
        align-items: center;
    }
}
</style>
