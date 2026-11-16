<script setup lang="ts">
/**
 * After a restore (wizard spec 8.2 step 6): the rights and the connection. Runs once when shown.
 * 1. The groups of the restored `access` whose rights don't read back (after a reinstall the module has new IDs and no
 *    module rights) get the group rows of the table again, one `bulk` per group, read back.
 * 2. A restored service user without S1–S4 gets them under part A's rule E16: automatically only when its login is one
 *    the wizard creates (`ctpassstore-api`, `-2` … `-9`); any other person only after the operator saw its name and
 *    login in a dialog and confirmed. A person holding rights the backend refuses gets nothing (`grantServiceUser`
 *    checks before any grant).
 * 3. The self-check (`GET /v1/test`) against the restored backend address; if it fails, or a step above did, the page
 *    offers the reconnect (section 6).
 * The operator check runs before each grant. Names and logins are ChurchTools data, shown as plain text.
 */
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../app/services';
import type { SelfTestResult } from '../backend/api';
import { CtForbiddenError, CtHttpError } from '../ct/errors';
import type { AccessV2 } from '../model/schemas';
import type { SetupContext } from '../setup/facts';
import { GroupWithoutRolesError } from '../setup/provision/groups';
import { describeServiceUser, grantServiceUser, ServiceUserRightsNotEffectiveError, type StoredServiceUser } from '../setup/provision/service-user';
import Banner from '../ui/Banner.vue';
import Pill from '../ui/Pill.vue';
import StatusLine from '../ui/StatusLine.vue';
import { useConfirm } from '../ui/useConfirm';
import { grantGroup, GroupRightsNotEffectiveError, groupsMissingRights, readBackGroupRights, restoreRightIds, serviceUserMissingRights } from './reinstall';

const props = defineProps<{
    /** The restored `access` (the file's first value); `null` when the file had none. */
    access: AccessV2 | null;
    /** The restored backend address; `null` when the file had none. */
    backendUrl: string | null;
    context: SetupContext;
    recheck: () => Promise<boolean>;
}>();
const { t } = useI18n();
const services = useServices();
const confirm = useConfirm();

const running = ref(true);
/** Something was missing and granted again; `false`: everything was there. */
const reinstalled = ref(false);
const granted = ref<string[]>([]);
const error = ref<string | null>(null);
const selfTest = shallowRef<SelfTestResult | null>(null);
const selfTestFailed = ref(false);
/** No login for the restored address in this tab: the self-check runs after the reload. */
const selfTestLater = ref(false);
const noBackend = ref(false);
const reconnect = ref(false);
let alive = true;
onBeforeUnmount(() => (alive = false));

/** Stops the flow: the operator check failed, or the operator declined. */
class Stop extends Error {
    text: string;
    constructor(text: string) {
        super(text);
        this.text = text;
    }
}

async function ensureOperator(): Promise<void> {
    if (!(await props.recheck())) throw new Stop(t('state.needsOperator'));
}

async function grantRights(access: AccessV2): Promise<void> {
    const { ct } = services;
    const ids = await restoreRightIds(ct, props.context.moduleId, access);
    const roles = await groupsMissingRights(ct, ids, access);
    const serviceUser = access.serviceUser;
    let person: number | null = null;
    if (serviceUser) {
        let missing: boolean;
        try {
            missing = await serviceUserMissingRights(ct, serviceUser.personId, ids);
        } catch (e) {
            if (e instanceof CtHttpError && e.status === 404) throw new Stop(t('backup.rights.serviceUserGone'));
            throw e;
        }
        if (missing) person = serviceUser.personId;
    }
    if (roles.length === 0 && person === null) return;
    if (alive) reinstalled.value = true;

    for (const role of roles) {
        await ensureOperator();
        await grantGroup(ct, role, access, ids);
        if (alive) granted.value.push(t('backup.rights.grantedGroup', { role: t(`backup.rights.roles.${role}`) }));
    }
    if (roles.length > 0) await readBackGroupRights(ct, ids, access);

    if (person !== null) {
        let named: StoredServiceUser;
        try {
            named = await describeServiceUser(ct, person);
        } catch (e) {
            if (e instanceof CtHttpError && e.status === 404) throw new Stop(t('backup.rights.serviceUserGone'));
            throw e;
        }
        if (named.cmsUserId === '') throw new Stop(t('setup.serviceUser.withoutLogin'));
        if (!named.ours) {
            // E16: `access` may be written by others (and a backup file by anyone): a person the wizard didn't create
            // gets the service user's rights only after the operator saw who it is.
            const answer = await confirm({
                title: t('backup.rights.foreignTitle'),
                subject: { name: `${named.firstName} ${named.lastName}`.trim(), detail: t('backup.rights.foreignDetail', { login: named.cmsUserId, id: named.personId }) },
                text: t('backup.rights.foreignText'),
                confirmLabel: t('backup.rights.foreignConfirm'),
                cancelLabel: t('common.cancel'),
                danger: true,
            });
            if (!answer.confirmed) throw new Stop(t('backup.rights.foreignDeclined'));
        }
        await ensureOperator();
        await grantServiceUser(ct, person, ids);
        if (alive) granted.value.push(t('backup.rights.grantedServiceUser', { login: named.cmsUserId }));
    }
}

function failure(e: unknown): string {
    if (e instanceof Stop) return e.text;
    if (e instanceof GroupRightsNotEffectiveError) return t('backup.rights.groupNotEffective', { role: t(`backup.rights.roles.${e.role}`), rights: e.rights.join(', ') });
    if (e instanceof GroupWithoutRolesError || (e instanceof CtHttpError && e.status === 404)) return t('backup.rights.groupGone');
    if (e instanceof ServiceUserRightsNotEffectiveError) {
        return e.excess.length > 0 ? t('setup.serviceUser.excess', { rights: e.excess.join(', ') }) : t('setup.serviceUser.notEffective', { rights: e.failed.join(', ') });
    }
    if (e instanceof CtForbiddenError) return t('setup.forbidden');
    return t('backup.rights.failed');
}

async function run(): Promise<void> {
    try {
        if (props.access) await grantRights(props.access);
    } catch (e) {
        if (!alive) return;
        error.value = failure(e);
        reconnect.value = true;
        running.value = false;
        return;
    }
    // `GET /v1/test` needs the login of that backend. After a reinstall (the app started without an address) or a
    // changed address there is none in this tab: the address isn't contacted before the reload (as on „Backend &
    // Status“), and the check runs after it. The reconnect is offered only when a check with a login failed.
    if (props.backendUrl === null || services.auth.tokenFor(props.backendUrl) === null) {
        if (alive) {
            selfTestLater.value = props.backendUrl !== null;
            noBackend.value = props.backendUrl === null;
            running.value = false;
        }
        return;
    }
    try {
        const result = await services.backend(props.backendUrl).selfTest();
        if (!alive) return;
        selfTest.value = result;
        selfTestFailed.value = result.tests.some((test) => test.status !== 'ok');
    } catch {
        if (alive) selfTestFailed.value = true;
    } finally {
        if (alive) {
            reconnect.value ||= selfTestFailed.value;
            running.value = false;
        }
    }
}
onMounted(run);
</script>

<template>
    <section class="cps-restore-rights">
        <h3>{{ t('backup.rights.title') }}</h3>
        <StatusLine
            v-if="running"
            kind="loading"
            :text="t('backup.rights.checking')"
        />
        <p v-if="!running && !error && !reinstalled && access">
            {{ t('backup.rights.intact') }}
        </p>
        <p v-if="reinstalled">
            {{ t('backup.rights.reinstall') }}
        </p>
        <ul v-if="granted.length > 0">
            <li
                v-for="(line, i) in granted"
                :key="i"
            >
                {{ line }}
            </li>
        </ul>
        <Banner
            v-if="error"
            kind="error"
        >
            <p>{{ error }}</p>
        </Banner>
        <section
            v-if="selfTest"
            class="cps-restore-rights__selftest"
        >
            <p>{{ t('backup.rights.selfTest') }}</p>
            <ul>
                <li
                    v-for="(test, i) in selfTest.tests"
                    :key="i"
                >
                    <Pill :kind="test.status === 'ok' ? 'ok' : 'error'">
                        {{ test.status === 'ok' ? t('setup.done.ok') : t('setup.done.fail') }}
                    </Pill>
                    <bdi>{{ test.name }}</bdi>
                </li>
            </ul>
        </section>
        <Banner
            v-if="selfTestFailed"
            kind="warning"
        >
            <p>{{ t('backup.rights.selfTestFailed') }}</p>
        </Banner>
        <p v-if="selfTestLater">
            {{ t('backup.rights.selfTestLater') }}
        </p>
        <Banner
            v-if="noBackend"
            kind="warning"
        >
            <p>{{ t('backup.rights.noBackend') }}</p>
        </Banner>
        <p v-if="reconnect">
            <RouterLink
                to="/settings/setup"
                class="cps-link"
            >
                {{ t('backup.rights.reconnect') }}
            </RouterLink>
        </p>
    </section>
</template>

<style scoped>
.cps-restore-rights {
    display: flex;
    flex-direction: column;
    gap: var(--cps-space-2);
}
.cps-restore-rights h3,
.cps-restore-rights p,
.cps-restore-rights ul {
    margin: 0;
}
</style>
