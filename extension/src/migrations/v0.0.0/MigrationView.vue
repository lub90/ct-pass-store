<script setup lang="ts">
/**
 * The migration wizard (wizard spec 7): converts an old CtPassStore installation to layout 2. Shown by `App.vue` in
 * `outdated-installation` to the operator only. Like the setup wizard it reads what ChurchTools has (`loadMigrationFacts`),
 * asks the planner for the next step and shows its page; every page writes before the next one starts, so a reload or a
 * second tab is the normal path (rule 2). The migration session lives only in this component's memory and is dropped
 * when it unmounts or the migration ends; it never goes to any storage.
 *
 * - An old `settings` value that can't be converted, or several differing ones (I2), stop the wizard before any write
 *   (Review Focus 1), with the restore link (M4).
 * - `access` or layout-2 `settings` that can't be read yet (rights not effective) is a retry, not a stop (N2). So it
 *   can't loop forever (r1, e.g. a second operator without O1 after step 9), it also offers to grant the operator
 *   their own O1 rights on the four categories (add-only, read back, as step 4) and links to the restore.
 * - Step 4 with no key while `passwordStore` has entries stops it too (`keyLost`).
 * - A layout-2 `settings` value the wizard didn't write (no groups, service user or client while the marker exists)
 *   stops it before the backup (`settingsTampered`, security review F3), pointing to the restore.
 * - Step 9 replaces the old `settings` value in place (same value ID, layout 2, no `backendUrl`), then as the setup.
 * - Step 10 writes `backendUrl`, then deletes `setupCompleted`; step 11 deletes the old API user or is skipped.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '@/app/services';
import { useAppState } from '@/app/useAppState';
import { loadContext, loadOperator, type SetupContext } from '@/setup/facts';
import type { CreatedObject } from '@/setup/session';
import { Banner, PageHeader, StatusLine } from 'ct-extension-utils';
import type { PersonOption } from 'ct-extension-utils';
import BackendPage from '@/wizard/steps/BackendPage.vue';
import BindingPage from '@/wizard/steps/BindingPage.vue';
import CategoriesPage from '@/wizard/steps/CategoriesPage.vue';
import ConnectPage from '@/wizard/steps/ConnectPage.vue';
import GroupsPage from '@/wizard/steps/GroupsPage.vue';
import KeyPage from '@/wizard/steps/KeyPage.vue';
import OAuthPage from '@/wizard/steps/OAuthPage.vue';
import RequirementsPage from '@/wizard/steps/RequirementsPage.vue';
import ServiceUserPage from '@/wizard/steps/ServiceUserPage.vue';
import { useWizardAuth } from '@/wizard/useWizardAuth';
import { collapseIdentical } from '@/backup/format';
import { ChurchToolsKv, CtForbiddenError, CtHttpError } from 'ct-utils';
import { EXTENSION_KEY } from '@/config';
import { grantOperator, OperatorRightsNotEffectiveError, seeAllCategories } from '@/setup/provision/categories';
import { CATEGORY_NAMES, type CategoryName } from '@/setup/rights';
import { withRightsRetry } from '@/setup/provision/retry';
import { adminCandidates, convertSettings, type ConvertResult } from './convert';
import { isCurrentLayoutSettings } from '@/model/layout';
import { loadMigrationFacts, parsedValue } from './facts';
import { ensureSetupCompletedMarker } from './marker';
import { takeBackupRestored } from './handoff';
import { replaceV000Settings } from './replace-settings';
import BackupStep from './pages/BackupStep.vue';
import ClientsStep from './pages/ClientsStep.vue';
import DoneStep from './pages/DoneStep.vue';
import OldUserStep from './pages/OldUserStep.vue';
import RightsStep from './pages/RightsStep.vue';
import { nextMigrationStep, type MigrationFacts, type MigrationStep } from './plan';
import { newMigrationSession, type MigrationSession } from './session';

const { t } = useI18n();
const services = useServices();
const app = useAppState();

/** The spec's page numbers (7: eleven pages; service user and OAuth share 8, connect and binding share 9). */
const NUMBERS: Record<MigrationStep, number> = {
    requirements: 1,
    backup: 2,
    backend: 3,
    categories: 4,
    key: 4,
    keyLost: 4,
    settingsTampered: 2,
    unreadable: 2,
    groups: 5,
    clients: 6,
    rights: 7,
    serviceUser: 8,
    oauth: 8,
    connect: 9,
    binding: 9,
    done: 10,
    oldUser: 11,
};
const TOTAL = 11;

const session: MigrationSession = reactive(newMigrationSession());
// Created objects, secrets and the binding login's `Auth` configuration (wizard spec 6 item 2), shared with the setup.
const { created, written, authConfigured, ...wizard } = useWizardAuth(session);
// Spec 8.3: opened from an old-layout restore in this tab, the restored file is the backup.
if (takeBackupRestored()) {
    session.backupDownloaded = true;
    session.backupConfirmed = true;
}
const context = shallowRef<SetupContext | null>(null);
const facts = shallowRef<MigrationFacts | null>(null);
/** Step 5: the old admins who still exist (with names) and those who don't; read when the groups page is next. */
const admins = shallowRef<{ present: PersonOption[]; missing: number[] } | null>(null);
const loading = ref(false);
const failed = ref(false);
/** Step 10 is done: its page stays until the operator goes on to step 11 (the session's secrets are gone by then). */
const holdDone = ref(false);
let alive = true;

const step = computed<MigrationStep | null>(() => (holdDone.value ? 'done' : facts.value ? nextMigrationStep(facts.value, session) : null));
const stepNumber = computed(() => (step.value ? NUMBERS[step.value] : 0));
/** Step 10 and 11 are behind: `backendUrl` is stored and the marker is gone. */
const complete = computed(() => step.value === 'done' && !holdDone.value && facts.value?.settings?.backendUrl !== undefined && !facts.value.setupCompletedExists);

/** The old `settings` converted (no write); `null` while they aren't known or are layout 2 already. */
const converted = computed<ConvertResult | null>(() => {
    const f = facts.value;
    if (!f || f.settingsIsV2 || f.oldSettings === null) return null;
    return convertSettings(f.oldSettings);
});
/** Review Focus 1: a value that can't be converted, or differing duplicates (I2), stop the wizard before any write. */
const settingsProblem = computed(() => {
    if (!facts.value?.operator.operator) return null;
    if (facts.value.oldSettingsDiffer) return t('migration.settingsDuplicates');
    const c = converted.value;
    if (!c || c.ok) return null;
    const reason =
        c.problem === 'not-an-object'
            ? t('migration.settingsReasons.notAnObject')
            : c.problem === 'password-length'
              ? t('migration.settingsReasons.passwordLength')
              : c.field
                ? t('migration.settingsReasons.field', { field: c.field })
                : t('migration.settingsReasons.invalid');
    return t('migration.settingsProblem', { reason });
});
const oldBackendUrl = computed(() => (converted.value?.ok && converted.value.oldBackendUrl !== null ? converted.value.oldBackendUrl : undefined));
const raisedLength = computed(() => converted.value?.ok === true && converted.value.raisedLength);

/** Threat model #64: steps 9 and 10 send secrets and the operator's login to the typed address; its host stands above them. */
const targetHost = computed(() => {
    const url = session.backendUrl;
    if (!url || (step.value !== 'connect' && step.value !== 'binding' && step.value !== 'done') || complete.value) return null;
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
});

/** The old admins split by whether ChurchTools still has them (never adds a missing one), with their names. */
async function loadAdmins(old: unknown): Promise<{ present: PersonOption[]; missing: number[] }> {
    const names = new Map<number, string>();
    const { present, missing } = await adminCandidates(old, async (personId) => {
        try {
            const person = await services.ct.personLogin(personId);
            names.set(personId, `${person.firstName} ${person.lastName}`.trim() || `#${personId}`);
            return true;
        } catch (error) {
            if (error instanceof CtHttpError && error.status === 404) return false;
            throw error;
        }
    });
    return { present: present.map((id) => ({ id, name: names.get(id) ?? `#${id}` })), missing };
}

async function refresh(): Promise<void> {
    loading.value = true;
    failed.value = false;
    try {
        context.value ??= await loadContext(services.ct);
        const next = await loadMigrationFacts(services.ct, services.store, context.value);
        if (admins.value === null && nextMigrationStep(next, session) === 'groups') {
            const loaded = await loadAdmins(next.oldSettings);
            if (alive) admins.value = loaded;
        }
        if (alive) facts.value = next;
    } catch {
        if (alive) failed.value = true;
    } finally {
        if (alive) loading.value = false;
    }
}

/** Wizard spec 3.1 rule 5: the operator check again right before a write step; when it fails, the requirements page. */
async function recheck(): Promise<boolean> {
    if (!context.value || !facts.value) return false;
    const operator = await loadOperator(services.ct, context.value.me.id);
    if (!alive) return false;
    if (!operator.operator) facts.value = { ...facts.value, operator };
    return operator.operator;
}

/**
 * Step 9 (spec 7): the old `settings` value is replaced in place by layout 2 without `backendUrl` (`replaceV000Settings`,
 * same value ID), with the new client's `oauthClientId` in the same write: a layout-2 value without it while the marker
 * exists counts as changed outside the migration (F3), so there is no moment in between. Read fresh right before: a
 * value that is layout 2 already (a resume, another tab) stays as it is.
 *
 * Identical old duplicates (I2): the newest is replaced, then the older ones are deleted (value first, deletions last,
 * as `resolveDuplicates`: an interruption leaves duplicates, never a lost value; the next run deletes them). Differing
 * ones are refused here too (the planner stops before step 3 already).
 */
async function convertInPlace(): Promise<void> {
    const ctx = context.value;
    const oauthClientId = session.oauth?.identifier;
    if (!ctx) throw new Error('no context');
    if (!oauthClientId) throw new Error('no OAuth client');
    const { ct } = services;
    const category = (await ct.categories(ctx.moduleId)).find((c) => c.name === 'settings');
    if (!category) return;
    const [newest, ...older] = (await ct.values(ctx.moduleId, category.id)).sort((a, b) => b.id - a.id);
    if (!newest) return;
    const old = parsedValue(newest.value);
    const olderValues = older.map((value) => parsedValue(value.value));
    if (!isCurrentLayoutSettings(old)) {
        if (collapseIdentical([old, ...olderValues]).length > 1) throw new Error('The old settings are stored several times with differing content');
        const result = convertSettings(old);
        if (!result.ok) throw new Error(`The old settings can't be converted: ${result.problem}`);
        await replaceV000Settings(new ChurchToolsKv(ct, EXTENSION_KEY), newest.id, { ...result.settings, oauthClientId });
    }
    // Only the old-layout copies of the converted value; anything else is never deleted here.
    if (older.length === 0 || olderValues.some(isCurrentLayoutSettings) || collapseIdentical(olderValues).length > 1) return;
    for (const value of older) await withRightsRetry(() => ct.deleteValue(ctx.moduleId, category.id, value.id));
}

const granting = ref(false);
const grantError = ref<string | null>(null);

/**
 * r1: the `unreadable` stop's way out. The operator (checked again first) grants themselves O1 on the four
 * categories, the same add-only, read-back `grantOperator` as step 4, on the categories that exist (never creates
 * one); then the facts are read again. Every failure is shown.
 */
async function grantOwnRights(): Promise<void> {
    if (granting.value) return;
    granting.value = true;
    grantError.value = null;
    try {
        const ctx = context.value;
        if (!ctx) throw new Error('no context');
        if (!(await recheck())) return;
        const { ct } = services;
        await seeAllCategories(ct);
        const listed = await ct.categories(ctx.moduleId);
        const categories = {} as Record<CategoryName, number>;
        for (const name of CATEGORY_NAMES) {
            const id = listed.find((c) => c.name === name)?.id;
            if (id === undefined) throw new Error(`The category ${name} is missing`);
            categories[name] = id;
        }
        await grantOperator(ct, ctx.me.id, { catalog: await ct.permissionDefinitions(), categories, departmentIds: [] });
        await refresh();
    } catch (e) {
        if (!alive) return;
        if (e instanceof OperatorRightsNotEffectiveError) grantError.value = t('setup.categories.notEffective', { rights: e.missing.join(', ') });
        else if (e instanceof CtForbiddenError) grantError.value = t('setup.forbidden');
        else grantError.value = t('setup.failed');
    } finally {
        if (alive) granting.value = false;
    }
}

function noteCreated(object: CreatedObject): void {
    session.created.push(object);
}

function backupDone(): void {
    session.backupConfirmed = true;
    void refresh();
}

function serviceUserDone(result: { password: string; login: string }): void {
    session.password = result.password;
    session.serviceLogin = result.login;
    void refresh();
}

function oauthDone(result: { identifier: string; secret: string; stale?: string }): void {
    session.oauth = { identifier: result.identifier, secret: result.secret };
    if (result.stale !== undefined) session.staleOAuthIdentifier = result.stale;
}

function clientsDone(): void {
    session.clientsMoved = true;
    void refresh();
}

function rightsDone(result: 'cleaned' | 'skipped'): void {
    session.rights = result;
    void refresh();
}

/** The binding check failed: back to step 3, with a new password and client. */
function restart(): void {
    wizard.restart(() => void refresh());
}

function doneFinished(): void {
    holdDone.value = true;
    wizard.dropSecrets();
}

function toOldUser(): void {
    holdDone.value = false;
    void refresh();
}

function reload(): void {
    if (services.reloadPage) services.reloadPage();
    else window.location.reload();
}

onMounted(() => void refresh());
onBeforeUnmount(() => (alive = false));
</script>

<template>
    <section class="cps-migration">
        <PageHeader
            icon="settings"
            :title="t('migration.title')"
            :intro="t('migration.intro')"
        />
        <StatusLine
            v-if="loading && !facts"
            kind="loading"
            :text="t('setup.loading')"
        />
        <Banner
            v-else-if="failed && !facts"
            kind="error"
        >
            <p>{{ t('setup.loadFailed') }}</p>
            <div class="ceu-form-actions">
                <button
                    type="button"
                    class="ceu-btn ceu-btn--ghost"
                    @click="refresh"
                >
                    {{ t('setup.retry') }}
                </button>
            </div>
        </Banner>
        <Banner
            v-else-if="settingsProblem"
            kind="error"
        >
            <p>{{ settingsProblem }}</p>
            <p>
                <RouterLink
                    to="/settings/backup"
                    class="ceu-link"
                >
                    {{ t('setup.restoreBackup') }}
                </RouterLink>
            </p>
        </Banner>
        <Banner
            v-else-if="step === 'unreadable'"
            kind="warning"
        >
            <p>{{ t('migration.unreadable') }}</p>
            <p>{{ t('migration.unreadableGrant') }}</p>
            <StatusLine
                v-if="granting"
                kind="loading"
                :text="t('migration.grantingRights')"
            />
            <p
                v-if="grantError"
                class="cps-migration__grant-error"
                role="alert"
            >
                {{ grantError }}
            </p>
            <div class="ceu-form-actions">
                <button
                    type="button"
                    class="ceu-btn ceu-btn--primary"
                    :disabled="loading || granting"
                    @click="grantOwnRights"
                >
                    {{ t('migration.grantRights') }}
                </button>
                <button
                    type="button"
                    class="ceu-btn ceu-btn--ghost"
                    :disabled="loading || granting"
                    @click="refresh"
                >
                    {{ t('setup.retry') }}
                </button>
            </div>
            <p>
                <RouterLink
                    to="/settings/backup"
                    class="ceu-link"
                >
                    {{ t('setup.restoreBackup') }}
                </RouterLink>
            </p>
        </Banner>
        <Banner
            v-else-if="step === 'settingsTampered'"
            kind="error"
        >
            <p>{{ t('migration.settingsTampered') }}</p>
            <p>
                <RouterLink
                    to="/settings/backup"
                    class="ceu-link"
                >
                    {{ t('setup.restoreBackup') }}
                </RouterLink>
            </p>
        </Banner>
        <template v-else-if="facts && context && step">
            <h2 class="cps-setup__step">
                {{ t('setup.stepOf', { n: stepNumber, total: TOTAL, name: t(`migration.steps.${step}`) }) }}
            </h2>
            <p
                v-if="targetHost"
                class="cps-setup__target"
            >
                {{ t('migration.target') }} <strong><bdi>{{ targetHost }}</bdi></strong>
            </p>
            <Banner
                v-if="failed"
                kind="error"
            >
                <p>{{ t('setup.loadFailed') }}</p>
            </Banner>
            <RequirementsPage
                v-if="step === 'requirements'"
                :status="facts.operator"
                :busy="loading"
                @recheck="refresh"
            />
            <BackupStep
                v-else-if="step === 'backup'"
                :context="context"
                :recheck="recheck"
                @downloaded="session.backupDownloaded = true"
                @done="backupDone"
            />
            <Banner
                v-else-if="step === 'keyLost'"
                kind="error"
            >
                <p>{{ t('migration.keyLost') }}</p>
            </Banner>
            <BackendPage
                v-else-if="step === 'backend'"
                :app-version="app.appVersion"
                :initial-url="oldBackendUrl"
                @done="(url) => (session.backendUrl = url)"
            >
                <template #guide>
                    <Banner kind="info">
                        <p>{{ t('migration.backend.guide') }}</p>
                        <p>{{ t('migration.backend.ctRadius') }}</p>
                    </Banner>
                </template>
            </BackendPage>
            <CategoriesPage
                v-else-if="step === 'categories'"
                :facts="facts"
                :context="context"
                :recheck="recheck"
                :texts="{ intro: t('migration.categories.intro'), working: t('migration.categories.working'), action: t('migration.categories.prepare') }"
                :finish="() => ensureSetupCompletedMarker(services.ct, context!.moduleId)"
                @created="noteCreated"
                @done="refresh"
            >
                <template #note>
                    <p v-if="facts.encryptionSettingsEmpty === false">
                        {{ t('migration.categories.keyKept') }}
                    </p>
                </template>
            </CategoriesPage>
            <KeyPage
                v-else-if="step === 'key'"
                :context="context"
                :recheck="recheck"
                @done="refresh"
            />
            <template v-else-if="step === 'groups'">
                <GroupsPage
                    v-if="admins"
                    :facts="facts"
                    :context="context"
                    :session="session"
                    :recheck="recheck"
                    :prefill-admins="admins.present"
                    :admins-note="admins.missing.length > 0 ? t('migration.groups.missingAdmins', { ids: admins.missing.join(', ') }) : undefined"
                    @created="noteCreated"
                    @done="refresh"
                />
                <StatusLine
                    v-else
                    kind="loading"
                    :text="t('setup.loading')"
                />
            </template>
            <ClientsStep
                v-else-if="step === 'clients'"
                :facts="facts"
                :recheck="recheck"
                @done="clientsDone"
            />
            <RightsStep
                v-else-if="step === 'rights'"
                :facts="facts"
                :context="context"
                :recheck="recheck"
                @done="rightsDone"
            />
            <ServiceUserPage
                v-else-if="step === 'serviceUser'"
                :facts="facts"
                :context="context"
                :session="session"
                :recheck="recheck"
                reuse-only-own
                @created="noteCreated"
                @done="serviceUserDone"
            />
            <OAuthPage
                v-else-if="step === 'oauth'"
                :facts="facts"
                :session="session"
                mode="setup"
                :recheck="recheck"
                @created="noteCreated"
                @done="oauthDone"
            />
            <template v-else-if="step === 'connect'">
                <Banner
                    v-if="raisedLength"
                    kind="info"
                >
                    <p>{{ t('migration.raisedLength') }}</p>
                </Banner>
                <ConnectPage
                    :session="session"
                    mode="setup"
                    :recheck="recheck"
                    :prepare="convertInPlace"
                    @done="(result) => (session.done = result)"
                />
            </template>
            <BindingPage
                v-else-if="step === 'binding'"
                :context="context"
                :session="session"
                :recheck="recheck"
                @auth-configured="authConfigured"
                @done="session.binding = 'ok'"
                @restart="restart"
            />
            <template v-else-if="complete">
                <Banner kind="info">
                    <p>{{ t('migration.done.finished') }}</p>
                </Banner>
                <Banner
                    v-if="session.rights === 'skipped'"
                    kind="warning"
                >
                    <p>{{ t('migration.done.rightsSkipped') }}</p>
                </Banner>
                <Banner
                    v-if="session.oldUserHandled === 'skipped'"
                    kind="warning"
                >
                    <p>{{ t('migration.done.oldUserSkipped') }}</p>
                </Banner>
                <p>{{ t('migration.done.reloadHint') }}</p>
                <div class="ceu-form-actions">
                    <button
                        type="button"
                        class="ceu-btn ceu-btn--primary"
                        @click="reload"
                    >
                        {{ t('setup.done.reload') }}
                    </button>
                </div>
            </template>
            <DoneStep
                v-else-if="step === 'done'"
                :session="session"
                :context="context"
                :recheck="recheck"
                :stored-backend-url="facts.settings?.backendUrl"
                :stored-oauth-client-id="facts.settings?.oauthClientId"
                :written="written"
                @finished="doneFinished"
                @next="toOldUser"
            />
            <OldUserStep
                v-else-if="step === 'oldUser'"
                :facts="facts"
                :context="context"
                :recheck="recheck"
                @done="(result) => (session.oldUserHandled = result)"
            />
        </template>
        <footer
            v-if="created.length > 0"
            class="cps-setup__created"
        >
            <h3>{{ t('setup.created.title') }}</h3>
            <p>{{ t('setup.created.intro') }}</p>
            <ul>
                <li
                    v-for="(line, i) in created"
                    :key="i"
                >
                    <bdi>{{ line }}</bdi>
                </li>
            </ul>
        </footer>
    </section>
</template>

<style scoped>
.cps-migration {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-4);
}
.cps-setup__step {
    margin: 0;
    font-size: var(--ceu-size);
    font-weight: var(--ceu-weight-strong);
}
.cps-setup__target {
    margin: 0;
    padding: var(--ceu-space-2) var(--ceu-space-3);
    border-left: 3px solid var(--ceu-divider);
}
.cps-setup__created {
    margin-top: var(--ceu-space-4);
    padding-top: var(--ceu-space-3);
    border-top: 1px solid var(--ceu-divider);
    font-size: var(--ceu-size-sm);
}
.cps-setup__created h3 {
    margin: 0 0 var(--ceu-space-2);
    font-size: var(--ceu-size-sm);
    font-weight: var(--ceu-weight-strong);
}
.cps-migration__grant-error {
    color: var(--ceu-danger);
    font-weight: var(--ceu-weight-strong);
}
.cps-setup__created p,
.cps-setup__created ul {
    margin: 0 0 var(--ceu-space-2);
}
</style>
