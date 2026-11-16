<script setup lang="ts">
/**
 * Migration step 6 „Maschinen-Clients“ (wizard spec 7): the valid entries of the old `settings.machineClients` go into
 * `access.machineClients`; invalid ones and every member of a duplicate id or shared key are listed with the reason
 * and dropped (`machineClientsOf`). `readAccessUsers` is dropped, with the ct-radius note.
 *
 * The write merges by client id and never adds an id that `access` already holds, so the page reappearing after a
 * reload (or a second tab) never duplicates a client. `access` is read fresh right before the save, with its revision.
 * Client names and ids are stored data, shown as plain text.
 */
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '@/app/services';
import { CtForbiddenError } from '@/ct/errors';
import Banner from '@/ui/Banner.vue';
import StatusLine from '@/ui/StatusLine.vue';
import { machineClientsOf } from '../convert';
import type { MigrationFacts } from '../plan';

const props = defineProps<{ facts: MigrationFacts; recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ done: [] }>();
const { t } = useI18n();
const services = useServices();

const clients = computed(() => machineClientsOf(props.facts.oldSettings));
const idOf = (client: unknown): string => {
    const id = typeof client === 'object' && client !== null ? (client as { id?: unknown }).id : undefined;
    return typeof id === 'string' && id !== '' ? id : t('migration.clients.unnamed');
};

const running = ref(false);
const error = ref<string | null>(null);

async function run(): Promise<void> {
    if (running.value) return;
    running.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        const { valid } = clients.value;
        if (valid.length > 0) {
            const { store } = services;
            const read = await store.readAccess();
            if (read.state !== 'ok') throw new Error(`access can't be written: ${read.state}`);
            const present = new Set(read.value.machineClients.map((client) => client.id));
            const added = valid.filter((client) => !present.has(client.id));
            if (added.length > 0) await store.saveAccess({ ...read.value, machineClients: [...read.value.machineClients, ...added] }, read.value.revision);
        }
        emit('done');
    } catch (e) {
        error.value = e instanceof CtForbiddenError ? t('setup.forbidden') : t('setup.failed');
    } finally {
        running.value = false;
    }
}
</script>

<template>
    <p>{{ t('migration.clients.intro') }}</p>
    <h3 class="cps-migration__subhead">
        {{ t('migration.clients.moved') }}
    </h3>
    <ul
        v-if="clients.valid.length > 0"
        class="cps-migration__clients"
    >
        <li
            v-for="client in clients.valid"
            :key="client.id"
        >
            <bdi>{{ client.id }}</bdi>
        </li>
    </ul>
    <p v-else>
        {{ t('migration.clients.none') }}
    </p>
    <template v-if="clients.dropped.length > 0">
        <h3 class="cps-migration__subhead">
            {{ t('migration.clients.dropped') }}
        </h3>
        <ul class="cps-migration__clients cps-migration__dropped">
            <li
                v-for="(entry, i) in clients.dropped"
                :key="i"
            >
                <bdi>{{ idOf(entry.client) }}</bdi>: {{ t(`migration.clients.reasons.${entry.reason}`) }}
            </li>
        </ul>
    </template>
    <Banner kind="info">
        <p>{{ t('migration.clients.readAccess') }}</p>
    </Banner>
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('migration.clients.working')"
    />
    <Banner
        v-if="error"
        kind="error"
    >
        <p>{{ error }}</p>
    </Banner>
    <div class="cps-form-actions">
        <button
            type="button"
            class="cps-btn cps-btn--primary"
            :disabled="running"
            @click="run"
        >
            {{ t('migration.clients.submit') }}
        </button>
    </div>
</template>

<style scoped>
.cps-migration__subhead {
    margin: 0;
    font-size: var(--cps-size-sm);
    font-weight: var(--cps-weight-strong);
}
.cps-migration__clients {
    margin: 0;
    padding-left: var(--cps-space-5);
}
</style>
