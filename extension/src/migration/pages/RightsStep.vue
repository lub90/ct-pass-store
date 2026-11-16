<script setup lang="ts">
/**
 * Migration step 7 „Rechte aufräumen“ (wizard spec 7, Review Focus 5): every assignment of a `ctpassstore` right the
 * new installation doesn't need (`cleanupCandidates`, which leaves out O1, the new service user's S1–S3 and the
 * groups' table rows). Preselected for removal: every write right and every right on `encryptionSettings` or
 * `passwordStore`; view rights are listed, not preselected. After the operator confirms, `applyCleanup` removes only
 * the ticked items of that listing (never a whole assignment, W24). Holders this step can't change are listed as
 * information. Only a refused listing (403) offers skipping (the last page then says to remove the old rights by
 * hand); any other load error offers a retry. Confirming with nothing ticked continues without a write. Names are ChurchTools data, shown as plain text. The operator's
 * own rights on `setupCompleted` (from the backup and step 4) aren't listed: step 10 deletes the category with them.
 */
import { computed, onMounted, reactive, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '@/app/services';
import { CtForbiddenError } from '@/ct/errors';
import { categoryIds, type SetupContext } from '@/setup/facts';
import { NotOperatorError } from '@/setup/group-change';
import { useConfirm } from '@/ui/useConfirm';
import Banner from '@/ui/Banner.vue';
import StatusLine from '@/ui/StatusLine.vue';
import type { MigrationFacts } from '../plan';
import { applyCleanup, cleanupCandidates, CleanupNotEffectiveError, HoldersForbiddenError, type CleanupCandidates, type CleanupItem } from '../rights-cleanup';

const props = defineProps<{ facts: MigrationFacts; context: SetupContext; recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ done: [result: 'cleaned' | 'skipped'] }>();
const { t } = useI18n();
const services = useServices();
const confirm = useConfirm();

const loading = ref(false);
const forbidden = ref(false);
const error = ref<string | null>(null);
const listing = shallowRef<CleanupCandidates | null>(null);
/** Ticked items by index into `listing.items`. */
const ticked = reactive<Record<number, boolean>>({});
const running = ref(false);

async function load(): Promise<void> {
    const groups = props.facts.access?.groups;
    if (!groups) return;
    loading.value = true;
    forbidden.value = false;
    error.value = null;
    try {
        const { ct } = services;
        const ids = { catalog: await ct.permissionDefinitions(), categories: await categoryIds(ct, props.context.moduleId), departmentIds: [] };
        const marker = (await ct.categories(props.context.moduleId)).find((c) => c.name === 'setupCompleted')?.id;
        const found = await cleanupCandidates(
            ct,
            ids,
            { operatorId: props.context.me.id, serviceUserId: props.facts.access?.serviceUser?.personId ?? null, groups: { users: groups.users.groupId, admins: groups.admins.groupId } },
            marker === undefined ? [] : [marker],
        );
        // The operator's own rights on the marker came from the backup (step 2) and step 4; they go with it in step 10.
        const items = found.items.filter((item) => !(marker !== undefined && item.domain.type === 'person' && item.domain.id === props.context.me.id && item.dataId === marker));
        items.forEach((item, i) => (ticked[i] = item.preselected));
        listing.value = { ...found, items };
    } catch (e) {
        if (e instanceof HoldersForbiddenError) forbidden.value = true;
        else error.value = t('setup.failed');
    } finally {
        loading.value = false;
    }
}
onMounted(load);

const selected = computed<CleanupItem[]>(() => (listing.value?.items ?? []).filter((_, i) => ticked[i] === true));

const where = (item: CleanupItem): string => {
    if (item.categories === null) return t('migration.rights.flag');
    if (item.dataId === -1) return t('migration.rights.all');
    return item.categories.length > 0 ? item.categories.join(', ') : t('migration.rights.other');
};
const unlistedWhere = (categories: string[] | null): string => (categories === null || categories.length === 0 ? '' : ` – ${categories.join(', ')}`);

async function remove(): Promise<void> {
    const items = selected.value;
    if (running.value) return;
    // The operator kept every listed right: nothing to write.
    if (items.length === 0) {
        emit('done', 'cleaned');
        return;
    }
    const answer = await confirm({
        title: t('migration.rights.confirmTitle'),
        text: t('migration.rights.confirmText', { n: items.length }),
        confirmLabel: t('migration.rights.confirm'),
        cancelLabel: t('migration.rights.cancel'),
        danger: true,
    });
    if (!answer.confirmed) return;
    running.value = true;
    error.value = null;
    try {
        await applyCleanup(services.ct, items, props.recheck);
        emit('done', 'cleaned');
    } catch (e) {
        // The operator check failed: the wizard shows the requirements page instead.
        if (e instanceof NotOperatorError) return;
        let message: string;
        if (e instanceof CleanupNotEffectiveError) message = t('migration.rights.notEffective', { domains: e.domains.map((d) => d.label).join(', ') });
        else if (e instanceof CtForbiddenError) message = t('setup.forbidden');
        else message = t('setup.failed');
        // What was removed is gone now: the listing is read again. `load` clears the error, so it is set after (I5).
        await load();
        error.value = message;
    } finally {
        running.value = false;
    }
}
</script>

<template>
    <p>{{ t('migration.rights.intro') }}</p>
    <StatusLine
        v-if="loading"
        kind="loading"
        :text="t('migration.rights.loading')"
    />
    <Banner
        v-if="forbidden"
        kind="warning"
    >
        <p>{{ t('migration.rights.forbidden') }}</p>
    </Banner>
    <template v-if="listing && !loading">
        <p v-if="listing.items.length === 0">
            {{ t('migration.rights.none') }}
        </p>
        <ul
            v-else
            class="cps-migration__rights"
        >
            <li
                v-for="(item, i) in listing.items"
                :key="i"
                class="cps-migration__right"
            >
                <label>
                    <input
                        v-model="ticked[i]"
                        type="checkbox"
                    >
                    <span>{{ t(`migration.rights.types.${item.domain.type}`) }} <bdi>{{ item.domain.label }}</bdi>: <code>{{ item.right }}</code> – {{ where(item) }}</span>
                </label>
            </li>
        </ul>
        <template v-if="listing.unlisted.length > 0">
            <p>{{ t('migration.rights.unlisted') }}</p>
            <ul class="cps-migration__rights">
                <li
                    v-for="(holder, i) in listing.unlisted"
                    :key="i"
                >
                    {{ t('migration.rights.unlistedItem', { id: holder.personId, right: holder.right, origin: holder.originType }) }}{{ unlistedWhere(holder.categories) }}
                </li>
            </ul>
        </template>
    </template>
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('migration.rights.working')"
    />
    <Banner
        v-if="error"
        kind="error"
    >
        <p>{{ error }}</p>
        <div
            v-if="!listing"
            class="cps-form-actions"
        >
            <button
                type="button"
                class="cps-btn cps-btn--ghost"
                @click="load"
            >
                {{ t('setup.retry') }}
            </button>
        </div>
    </Banner>
    <div class="cps-form-actions">
        <button
            v-if="forbidden"
            type="button"
            class="cps-btn"
            @click="emit('done', 'skipped')"
        >
            {{ t('migration.rights.skip') }}
        </button>
        <button
            v-else-if="listing && listing.items.length === 0 && !loading"
            type="button"
            class="cps-btn cps-btn--primary"
            @click="emit('done', 'cleaned')"
        >
            {{ t('setup.next') }}
        </button>
        <button
            v-else-if="listing"
            type="button"
            class="cps-btn cps-btn--primary"
            :disabled="running || loading"
            @click="remove"
        >
            {{ t('migration.rights.submit') }}
        </button>
    </div>
</template>

<style scoped>
.cps-migration__rights {
    display: flex;
    flex-direction: column;
    gap: var(--cps-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
}
.cps-migration__right label {
    display: flex;
    align-items: flex-start;
    gap: var(--cps-space-2);
}
</style>
