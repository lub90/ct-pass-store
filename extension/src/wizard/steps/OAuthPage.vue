<script setup lang="ts">
/**
 * Step 7 „OAuth-Client“ (wizard spec 5): the confidential client „CtPassStore <date> <time>“ (names are unique in ChurchTools) with the redirect
 * `https://<instance>/ccm/ctpassstore/auth/callback`, and the login right for it (U3, A1) on every role of the users
 * and the admins group, read back.
 *
 * The client it replaces (`staleOAuthClient`): deleted before the new one is created while nothing uses it (spec 5
 * rule 2), else remembered and deleted only after the binding check (reconnect, spec 6). The secret lives in this
 * page's memory until it is handed to the wizard session; a client whose grant failed is kept for the next try.
 */
import { onBeforeUnmount, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../../app/services';
import { instanceBaseUrl } from '../../ct/client';
import { CtForbiddenError, CtHttpError } from '../../ct/errors';
import Banner from '../../ui/Banner.vue';
import StatusLine from '../../ui/StatusLine.vue';
import { staleOAuthClient, type SetupFacts } from '@/setup/plan';
import { createBackendOAuthClient, deleteBackendOAuthClient, grantLogin, httpsOrigin, InstanceNotHttpsError, LoginRightNotEffectiveError, OAuthClientNameTakenError, type BackendOAuthClient } from '@/setup/provision/oauth-client';
import type { CreatedObject, SetupSession } from '@/setup/session';
import { setupModeOf, type WizardMode } from '../mode';

const props = defineProps<{ facts: SetupFacts; session: SetupSession; mode: WizardMode; recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ created: [object: CreatedObject]; done: [result: { identifier: string; secret: string; stale?: string }] }>();
const { t } = useI18n();
const services = useServices();

const running = ref(false);
const error = ref<string | null>(null);
/** Created, but its login right isn't granted yet. */
const pending = shallowRef<{ client: BackendOAuthClient; stale?: string } | null>(null);
let alive = true;
onBeforeUnmount(() => {
    alive = false;
    pending.value = null;
});

async function deleteIfThere(identifier: string): Promise<void> {
    try {
        await deleteBackendOAuthClient(services.ct, identifier);
    } catch (e) {
        if (!(e instanceof CtHttpError && e.status === 404)) throw e;
    }
}

async function create(): Promise<{ client: BackendOAuthClient; stale?: string }> {
    const origin = httpsOrigin(services.ctBaseUrl ?? instanceBaseUrl());
    if (origin === null) throw new InstanceNotHttpsError();
    const stale = staleOAuthClient(props.facts, props.session, setupModeOf(props.mode));
    if (stale?.deleteWhen === 'beforeCreate') await deleteIfThere(stale.identifier);
    const client = await createBackendOAuthClient(services.ct, origin);
    emit('created', { type: 'oauthClient', name: client.name, id: client.identifier });
    return stale?.deleteWhen === 'afterBinding' ? { client, stale: stale.identifier } : { client };
}

async function run(): Promise<void> {
    if (running.value) return;
    running.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        const groups = props.facts.access?.groups;
        if (!groups) throw new Error('access holds no groups');
        const { ct } = services;
        pending.value ??= await create();
        const { client, stale } = pending.value;
        const roleIds: number[] = [];
        for (const groupId of [groups.users.groupId, groups.admins.groupId]) roleIds.push(...(await ct.groupRoles(groupId)).map((r) => r.id));
        await grantLogin(ct, roleIds, client.id, await ct.permissionDefinitions());
        pending.value = null;
        emit('done', { identifier: client.identifier, secret: client.secret, ...(stale ? { stale } : {}) });
    } catch (e) {
        if (!alive) return;
        if (e instanceof InstanceNotHttpsError) error.value = t('setup.oauth.notHttps');
        else if (e instanceof LoginRightNotEffectiveError) error.value = t('setup.oauth.notEffective');
        else if (e instanceof OAuthClientNameTakenError) error.value = t('setup.oauth.nameTaken');
        else if (e instanceof CtForbiddenError) error.value = t('setup.forbidden');
        else error.value = t('setup.failed');
    } finally {
        if (alive) running.value = false;
    }
}
</script>

<template>
    <p>{{ t('setup.oauth.intro') }}</p>
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('setup.oauth.working')"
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
            {{ t('setup.oauth.create') }}
        </button>
    </div>
</template>
