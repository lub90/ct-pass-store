<script setup lang="ts">
/**
 * What a layout-2 restore changes in `access`, shown in the comparison before the typed host:
 * the users and admins groups (ID, name, active member count) and the service user (name, login), each now and from
 * the file, and the machine clients added, removed or changed (id, name, creator, key fingerprints, as on „Zugriff“),
 * the unchanged ones counted. An open group change (spec 16.5) that the restore drops or brings is named. What differs from now is marked. After a reinstall nothing is there now: all is new.
 *
 * The names are read once, when shown (a new plan mounts this anew): read-only, with the operator's rights, through
 * the restore's throttle. A group or person ChurchTools doesn't show (404, no right, any error) is „unbekannt“ by its
 * ID; the page goes on. Every name, login and id is ChurchTools or file data: plain text, isolated (`<bdi>`). Once
 * every lookup has answered it emits `settled`: the restore waits for it when anything in `access` changes.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { cut } from '../admin/machine-clients';
import { useServices } from '../app/services';
import type { AccessChange, ShownClient } from './plan';
import { throttle } from './throttle';
import { Pill, isolate } from 'ct-extension-utils';

const props = defineProps<{ change: AccessChange }>();
/** Every lookup has answered (a name, or „unbekannt“ after any error); right away when there is none. */
const emit = defineEmits<{ settled: [] }>();
const { t } = useI18n();
const services = useServices();

/** Creators looked up by name at most; any further one is shown by its ID. */
const MAX_CREATORS = 10;
const MAX_SHOWN_ID = 40;

type Looked<T> = { state: 'loading' } | { state: 'unknown' } | ({ state: 'ok' } & T);
const groups = ref<Record<number, Looked<{ name: string; count: number }>>>({});
const persons = ref<Record<number, Looked<{ name: string; login: string }>>>({});
const creators = ref<Record<number, string | null>>({});
let alive = true;
onBeforeUnmount(() => (alive = false));

const distinct = (ids: (number | null | undefined)[]): number[] => [...new Set(ids.filter((id): id is number => typeof id === 'number'))];
const allClients = (): ShownClient[] => [...props.change.clients.added, ...props.change.clients.removed, ...props.change.clients.changed];

onMounted(() => {
    const { ct } = services;
    const queued = throttle(9);
    const { brought, dropped } = props.change.pending;
    const groupIds = distinct([...props.change.groups.flatMap((g) => [g.file, g.current]), brought?.oldGroupId, ...dropped.map((p) => p.oldGroupId)]);
    const personIds = distinct([props.change.serviceUser.file, props.change.serviceUser.current]);
    const creatorIds = distinct(allClients().map((c) => c.createdBy)).slice(0, MAX_CREATORS);
    groups.value = Object.fromEntries(groupIds.map((id) => [id, { state: 'loading' }]));
    persons.value = Object.fromEntries(personIds.map((id) => [id, { state: 'loading' }]));
    const lookups: Promise<unknown>[] = [];
    for (const id of groupIds) {
        lookups.push(
            queued(() => ct.group(id)).then(
                (g) => alive && (groups.value = { ...groups.value, [id]: { state: 'ok', name: g.name, count: g.memberCount } }),
                () => alive && (groups.value = { ...groups.value, [id]: { state: 'unknown' } }),
            ),
        );
    }
    for (const id of personIds) {
        lookups.push(
            queued(() => ct.personLogin(id)).then(
                (p) => alive && (persons.value = { ...persons.value, [id]: { state: 'ok', name: `${p.firstName} ${p.lastName}`.trim(), login: p.cmsUserId } }),
                () => alive && (persons.value = { ...persons.value, [id]: { state: 'unknown' } }),
            ),
        );
    }
    for (const id of creatorIds) {
        lookups.push(
            queued(() => ct.person(id)).then(
                (p) => alive && (creators.value = { ...creators.value, [id]: p.name || null }),
                () => alive && (creators.value = { ...creators.value, [id]: null }),
            ),
        );
    }
    // Each lookup handles its own failure, so this settles once all have answered.
    void Promise.all(lookups).then(() => alive && emit('settled'));
});

const okGroup = (id: number) => {
    const g = groups.value[id];
    return g?.state === 'ok' ? g : null;
};
const groupText = (id: number): string => {
    const g = okGroup(id);
    return g ? t('access.pending.group', { name: isolate(g.name), id }) : t('access.pending.groupById', { id });
};
const okPerson = (id: number) => {
    const p = persons.value[id];
    return p?.state === 'ok' ? p : null;
};
const roleLabel = (part: 'users' | 'admins' | 'serviceUser'): string => t(`backup.restore.access.${part}`);
const creatorName = (id: number): string => creators.value[id] ?? t('access.personById', { id });
const shownId = (id: string): string => cut(id, MAX_SHOWN_ID);
const lists = [
    { kind: 'added', title: 'backup.restore.access.added' },
    { kind: 'removed', title: 'backup.restore.access.removed' },
    { kind: 'changed', title: 'backup.restore.access.changed' },
] as const;
</script>

<template>
    <section class="cps-restore__access">
        <h4>{{ t('backup.restore.access.title') }}</h4>
        <p
            v-if="change.noCurrent"
            class="cps-restore__access-new"
        >
            {{ t('backup.restore.access.noCurrent') }}
        </p>
        <table class="cps-restore__compare">
            <thead>
                <tr>
                    <th scope="col">
                        {{ t('backup.restore.access.part') }}
                    </th>
                    <th scope="col">
                        {{ t('backup.restore.now') }}
                    </th>
                    <th scope="col">
                        {{ t('backup.restore.fromFile') }}
                    </th>
                </tr>
            </thead>
            <tbody>
                <tr
                    v-for="group in change.groups"
                    :key="group.role"
                    :data-part="group.role"
                    :class="{ 'cps-restore__differs': group.differs }"
                >
                    <th scope="row">
                        {{ roleLabel(group.role) }}
                        <Pill
                            v-if="group.differs"
                            kind="warning"
                        >
                            {{ t('backup.restore.differs') }}
                        </Pill>
                    </th>
                    <td
                        v-for="side in (['current', 'file'] as const)"
                        :key="side"
                        :class="side === 'current' ? 'cps-restore__now' : 'cps-restore__file'"
                    >
                        <template v-if="group[side] === null">
                            {{ t('backup.restore.access.noGroup') }}
                        </template>
                        <template v-else>
                            {{ t('backup.restore.access.id', { id: group[side] }) }}
                            ·
                            <template v-if="okGroup(group[side]!)">
                                <bdi>{{ okGroup(group[side]!)!.name }}</bdi>
                                · {{ t('access.members', { n: okGroup(group[side]!)!.count }, okGroup(group[side]!)!.count) }}
                            </template>
                            <template v-else-if="groups[group[side]!]?.state === 'unknown'">
                                {{ t('backup.restore.access.unknownGroup') }}
                            </template>
                            <template v-else>
                                {{ t('state.loading') }}
                            </template>
                        </template>
                    </td>
                </tr>
                <tr
                    data-part="serviceUser"
                    :class="{ 'cps-restore__differs': change.serviceUser.differs }"
                >
                    <th scope="row">
                        {{ roleLabel('serviceUser') }}
                        <Pill
                            v-if="change.serviceUser.differs"
                            kind="warning"
                        >
                            {{ t('backup.restore.differs') }}
                        </Pill>
                    </th>
                    <td
                        v-for="side in (['current', 'file'] as const)"
                        :key="side"
                        :class="side === 'current' ? 'cps-restore__now' : 'cps-restore__file'"
                    >
                        <template v-if="change.serviceUser[side] === null">
                            {{ t('backup.restore.access.noServiceUser') }}
                        </template>
                        <template v-else>
                            <template v-if="okPerson(change.serviceUser[side]!)">
                                <bdi>{{ okPerson(change.serviceUser[side]!)!.name }}</bdi>
                                · {{ t('backup.restore.access.login') }} <bdi>{{ okPerson(change.serviceUser[side]!)!.login }}</bdi>
                                ·
                            </template>
                            <template v-else-if="persons[change.serviceUser[side]!]?.state === 'unknown'">
                                {{ t('backup.restore.access.unknownPerson') }} ·
                            </template>
                            <template v-else>
                                {{ t('state.loading') }} ·
                            </template>
                            {{ t('backup.restore.access.id', { id: change.serviceUser[side] }) }}
                        </template>
                    </td>
                </tr>
            </tbody>
        </table>
        <p
            v-for="(pending, i) in change.pending.dropped"
            :key="i"
            class="cps-restore__pending-dropped"
        >
            {{ t('backup.restore.access.pendingDropped', { role: t(`access.roles.${pending.role}`), group: groupText(pending.oldGroupId) }) }}
        </p>
        <p
            v-if="change.pending.brought"
            class="cps-restore__pending-file"
        >
            {{ t('backup.restore.access.pendingFile', { role: t(`access.roles.${change.pending.brought.role}`), group: groupText(change.pending.brought.oldGroupId) }) }}
            <template v-if="change.pending.brought.deleteOld">
                {{ t('backup.restore.access.pendingFileDelete') }}
            </template>
        </p>
        <template
            v-for="list in lists"
            :key="list.kind"
        >
            <div
                v-if="change.clients[list.kind].length > 0"
                :class="`cps-restore__clients-${list.kind}`"
            >
                <p class="cps-restore__clients-title">
                    {{ t(list.title) }}
                    <Pill kind="warning">
                        {{ t('backup.restore.differs') }}
                    </Pill>
                </p>
                <ul>
                    <li
                        v-for="client in change.clients[list.kind]"
                        :key="client.id"
                    >
                        <bdi>{{ client.name ?? '–' }}</bdi>
                        {{ ' ' }}<span class="cps-restore__client-id"><bdi>{{ shownId(client.id) }}</bdi></span>
                        · {{ client.canRead ? t('access.canRead') : t('access.canNothing') }}
                        <template v-if="client.createdBy !== undefined">
                            · {{ t('backup.restore.access.createdBy') }} <bdi>{{ creatorName(client.createdBy) }}</bdi>
                        </template>
                        · {{ t('access.fingerprints') }}
                        <code
                            v-for="(fp, i) in client.fingerprints"
                            :key="i"
                        >{{ fp ?? t('access.keyInvalid') }}</code>
                    </li>
                </ul>
            </div>
        </template>
        <p class="cps-restore__clients-unchanged">
            {{ t('backup.restore.access.unchanged', { n: change.clients.unchanged }, change.clients.unchanged) }}
        </p>
    </section>
</template>

<style scoped>
.cps-restore__access {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-2);
}
.cps-restore__access h4,
.cps-restore__access p,
.cps-restore__access ul {
    margin: 0;
}
.cps-restore__compare {
    border-collapse: collapse;
    width: 100%;
}
.cps-restore__compare th,
.cps-restore__compare td {
    padding: var(--ceu-space-1) var(--ceu-space-2);
    text-align: start;
    border-bottom: 1px solid var(--ceu-divider);
}
.cps-restore__differs td {
    font-weight: 600;
}
.cps-restore__client-id {
    color: var(--ceu-text-muted);
}
.cps-restore__access code {
    margin-inline-start: var(--ceu-space-1);
}
</style>
