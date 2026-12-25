<script setup lang="ts">
/**
 * An open group change on „Zugriff“ (extension spec 16.5): `access` holds the new group already, but the old one may
 * still have its rights, or is still to be deleted. Shown from the stored value to everyone who sees the page, so in
 * any session; only the operator can finish it. Before a delete it asks, naming the group: the value may be old or
 * come from a backup. The operator can also finish and keep the group.
 *
 * The outcome goes to the page, which reads again: `done`, or `failed` with the error (shown here as `failure`).
 * The group's name is ChurchTools data, shown as plain text (isolated).
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { CtForbiddenError, CtHttpError } from 'ct-utils';
import { Banner, StatusLine, isolate, useConfirm } from 'ct-extension-utils';
import { useServices } from '../../app/services';
import { EXTENSION_KEY } from '../../config';
import { ConflictError } from '../../model/errors';
import type { AccessV2, PendingGroupChange } from '../../model/schemas';
import { loadOperator } from '../../setup/facts';
import { finishGroupChange, GroupChangedElsewhereError, GroupChangeError, NotOperatorError, OAuthClientUnknownError } from '../../setup/group-change';

const props = defineProps<{ pending: PendingGroupChange; groups: AccessV2['groups']; operator: boolean; failure: unknown }>();
const emit = defineEmits<{ done: []; failed: [error: unknown] }>();
const { t } = useI18n();
const services = useServices();
const confirm = useConfirm();

const running = ref(false);
/** `unknown`: not readable (no right, or ChurchTools didn't answer); `count: null`: only its members aren't. */
const old = shallowRef<{ name: string; count: number | null } | 'gone' | 'unknown' | null>(null);
let alive = true;
onBeforeUnmount(() => {
    alive = false;
});
const isGone = (e: unknown): boolean => e instanceof CtHttpError && e.status === 404;
onMounted(async () => {
    const { ct } = services;
    const id = props.pending.oldGroupId;
    try {
        const g = await ct.group(id);
        old.value = { name: g.name, count: g.memberCount };
    } catch (e) {
        if (isGone(e)) {
            old.value = 'gone';
            return;
        }
        try {
            old.value = { name: (await ct.groupDetails(id)).name, count: null };
        } catch (again) {
            old.value = isGone(again) ? 'gone' : 'unknown';
        }
    }
});

const known = computed(() => (typeof old.value === 'object' ? old.value : null));
const groupText = computed(() => {
    const id = props.pending.oldGroupId;
    return known.value ? t('access.pending.group', { name: isolate(known.value.name), id }) : t('access.pending.groupById', { id });
});
/** The delete is still to do; never for a group that has a role again (`finishGroupChange` skips it too). */
const deletes = computed(() => {
    const { deleteOld, oldGroupId } = props.pending;
    return deleteOld && old.value !== 'gone' && props.groups.users.groupId !== oldGroupId && props.groups.admins.groupId !== oldGroupId;
});

const failureText = computed<string | null>(() => {
    const error = props.failure;
    if (error === null) return null;
    const cause = error instanceof GroupChangeError ? error.cause : error;
    if (cause instanceof NotOperatorError) return t('access.change.notOperator');
    if (cause instanceof GroupChangedElsewhereError || cause instanceof ConflictError) return t('access.pending.elsewhere');
    if (cause instanceof OAuthClientUnknownError) return t('access.change.oauthUnknown');
    // The revoke takes the admins' „view group“ on the old group, so a later try may lack it: say what to grant.
    if (cause instanceof CtForbiddenError && cause.missing === 'view group') return t('access.groupHidden', { id: props.pending.oldGroupId });
    return error instanceof GroupChangeError ? t('access.pending.failed', { step: t(`access.change.steps.${error.step}`) }) : t('access.change.failed');
});

async function askDelete(): Promise<boolean> {
    const id = props.pending.oldGroupId;
    const count = known.value?.count;
    const members = typeof count === 'number' ? t('access.change.oldMembers', { n: count }, count) : t('access.change.oldMembersUnknown');
    const answer = await confirm({
        title: t('access.pending.confirmTitle'),
        text: `${t('access.pending.confirmText')} ${members}`,
        confirmLabel: t('access.pending.finishDelete'),
        cancelLabel: t('common.cancel'),
        danger: true,
        subject: { name: known.value ? isolate(known.value.name) : t('access.pending.groupById', { id }), detail: `ID ${id}` },
    });
    return answer.confirmed;
}

async function finish(keepOld: boolean): Promise<void> {
    if (running.value || !props.operator) return;
    running.value = true;
    // Decided here: only a delete that was asked about runs, whatever `access` says by then.
    const remove = deletes.value && !keepOld;
    try {
        // Left the page or read again meanwhile: nothing is sent.
        if (remove && (!(await askDelete()) || !alive)) return;
        const moduleId = await services.ct.moduleId(EXTENSION_KEY);
        if (moduleId === null) throw new Error('The module is missing');
        const me = (await services.ct.whoami()).id;
        await finishGroupChange(services.ct, services.store, { moduleId, pending: { ...props.pending }, keepOld: !remove }, async () => (await loadOperator(services.ct, me)).operator);
        emit('done');
    } catch (e) {
        emit('failed', e);
    } finally {
        running.value = false;
    }
}
</script>

<template>
    <Banner
        kind="warning"
        class="cps-pendingchange"
        :title="t('access.pending.title')"
    >
        <p>
            {{ t('access.pending.text', { role: t(`access.roles.${pending.role}`), group: groupText }) }}
            <template v-if="deletes">
                {{ t('access.pending.delete') }}
            </template>
        </p>
        <p>{{ operator ? t('access.pending.blocked') : t('access.pending.ask') }}</p>
        <p
            v-if="failureText"
            role="alert"
        >
            {{ failureText }}
        </p>
        <div
            v-if="operator"
            class="ceu-form-actions"
        >
            <button
                type="button"
                class="ceu-btn"
                :class="deletes ? 'ceu-btn--danger' : 'ceu-btn--primary'"
                :disabled="running || old === null"
                @click="finish(false)"
            >
                {{ deletes ? t('access.pending.finishDelete') : t('access.pending.finish') }}
            </button>
            <button
                v-if="deletes"
                type="button"
                class="ceu-btn ceu-btn--ghost"
                :disabled="running || old === null"
                @click="finish(true)"
            >
                {{ t('access.pending.finishKeep') }}
            </button>
        </div>
        <StatusLine
            v-if="running"
            kind="loading"
            :text="t('access.pending.working')"
        />
    </Banner>
</template>
