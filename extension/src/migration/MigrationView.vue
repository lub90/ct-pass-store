<script setup lang="ts">
/**
 * The migration wizard (wizard spec 7): converts an old CtPassStore installation to layout 2. Shown by `App.vue` in
 * `migration-needed` to the operator only. Like the setup wizard it reads what ChurchTools has (`loadMigrationFacts`),
 * asks the planner for the next step and shows its page; every page writes before the next one starts, so a reload or a
 * second tab is the normal path (rule 2). The migration session lives only in this component's memory and is dropped
 * when it unmounts or the migration ends; it never goes to any storage.
 *
 * - An old `settings` value that can't be converted stops the wizard before any write (Review Focus 1).
 * - Step 4 with no key while `passwordStore` has entries stops it too (`keyLost`).
 * - Step 9 replaces the old `settings` value in place (same value ID, layout 2, no `backendUrl`), then as the setup.
 * - Step 10 writes `backendUrl`, then deletes `setupCompleted`; step 11 deletes the old API user or is skipped.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '@/app/services';
import { useAppState } from '@/app/useAppState';
import { loadContext, loadOperator, type SetupContext } from '@/setup/facts';
import type { CreatedObject } from '@/setup/session';
import Banner from '@/ui/Banner.vue';
import PageHeader from '@/ui/PageHeader.vue';
import type { PersonOption } from '@/ui/PersonPicker.vue';
import StatusLine from '@/ui/StatusLine.vue';
import BackendPage from '@/wizard/steps/BackendPage.vue';
import BindingPage from '@/wizard/steps/BindingPage.vue';
import ConnectPage from '@/wizard/steps/ConnectPage.vue';
import GroupsPage from '@/wizard/steps/GroupsPage.vue';
import KeyPage from '@/wizard/steps/KeyPage.vue';
import OAuthPage from '@/wizard/steps/OAuthPage.vue';
import RequirementsPage from '@/wizard/steps/RequirementsPage.vue';
import ServiceUserPage from '@/wizard/steps/ServiceUserPage.vue';
import { CtHttpError } from '@/ct/errors';
import { adminCandidates, convertSettings, type ConvertResult } from './convert';
import { loadMigrationFacts } from './facts';
import { takeBackupRestored } from './handoff';
import BackupStep from './pages/BackupStep.vue';
import CategoriesStep from './pages/CategoriesStep.vue';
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
/** The binding login configured the app-wide `Auth` with the wizard's backend and client (step 9). */
let authTouched = false;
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
/** Review Focus 1: a value that can't be converted stops the wizard before any write. */
const settingsProblem = computed(() => {
    const c = converted.value;
    if (!c || c.ok || !facts.value?.operator.operator) return null;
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
 * Step 9 (spec 7): the old `settings` value is replaced in place by layout 2 without `backendUrl` (`replaceOldSettings`,
 * same value ID). Read fresh right before: a value that is layout 2 already (a resume, another tab) stays as it is.
 */
async function convertInPlace(): Promise<void> {
    const ctx = context.value;
    if (!ctx) throw new Error('no context');
    const { ct, store } = services;
    const category = (await ct.categories(ctx.moduleId)).find((c) => c.name === 'settings');
    if (!category) return;
    const [newest] = (await ct.values(ctx.moduleId, category.id)).sort((a, b) => b.id - a.id);
    if (!newest) return;
    let old: unknown;
    try {
        old = JSON.parse(newest.value);
    } catch {
        old = newest.value;
    }
    if (typeof old === 'object' && old !== null && !Array.isArray(old) && 'schema' in old) return;
    const result = convertSettings(old);
    if (!result.ok) throw new Error(`The old settings can't be converted: ${result.problem}`);
    await store.replaceOldSettings(newest.id, result.settings);
}

function noteCreated(object: CreatedObject): void {
    session.created.push(object);
}

const TYPES = { category: 'setup.created.category', group: 'setup.created.group', person: 'setup.created.person', oauthClient: 'setup.created.oauthClient', rights: 'setup.created.rights' } as const;
const created = computed(() => session.created.map((object) => t('setup.created.item', { type: t(TYPES[object.type]), name: object.name, id: String(object.id) })));

/** The secrets are dropped when the migration ends or the wizard is left. */
function dropSecrets(): void {
    delete session.password;
    delete session.oauth;
    delete session.done;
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

/** The binding check failed: back to step 3, with a new password and client (see `SetupView`). */
function restart(): void {
    restoreAuth();
    dropSecrets();
    delete session.serviceLogin;
    delete session.binding;
    delete session.backendUrl;
    void refresh();
}

/** Ruling W23, as in `SetupView`: unless step 10 wrote `settings`, the app gets its startup login configuration back. */
function restoreAuth(): void {
    if (!authTouched) return;
    authTouched = false;
    const { auth } = services;
    auth.clear();
    const { backendUrl, oauthClientId } = app.settings.value ?? {};
    if (backendUrl && oauthClientId) auth.configure({ backendUrl, clientId: oauthClientId });
    else auth.deconfigure();
}

function authConfigured(): void {
    app.holdLogin();
    authTouched = true;
}

/** Step 10 wrote `backendUrl`: the wizard's backend and client are the app's now (security M1, as in `SetupView`). */
function written(values: { backendUrl: string; oauthClientId: string }): void {
    authTouched = false;
    if (!alive) services.auth.configure({ backendUrl: values.backendUrl, clientId: values.oauthClientId });
    void app.releaseLogin(values);
}

function doneFinished(): void {
    holdDone.value = true;
    dropSecrets();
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
onBeforeUnmount(() => {
    alive = false;
    restoreAuth();
    dropSecrets();
});
</script>

<template>
    <section class="cps-migration">
        <PageHeader
            icon="settings"
            :title="t('pages.migration')"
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
            <div class="cps-form-actions">
                <button
                    type="button"
                    class="cps-btn cps-btn--ghost"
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
                mode="migration"
                :initial-url="oldBackendUrl"
                @done="(url) => (session.backendUrl = url)"
            />
            <CategoriesStep
                v-else-if="step === 'categories'"
                :facts="facts"
                :context="context"
                :recheck="recheck"
                @created="noteCreated"
                @done="refresh"
            />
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
                    :missing-admins="admins.missing"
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
                mode="migration"
                @created="noteCreated"
                @done="serviceUserDone"
            />
            <OAuthPage
                v-else-if="step === 'oauth'"
                :facts="facts"
                :session="session"
                mode="migration"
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
                    mode="migration"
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
                    v-if="session.oldUserHandled === 'skipped'"
                    kind="warning"
                >
                    <p>{{ t('migration.done.oldUserSkipped') }}</p>
                </Banner>
                <p>{{ t('migration.done.reloadHint') }}</p>
                <div class="cps-form-actions">
                    <button
                        type="button"
                        class="cps-btn cps-btn--primary"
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
    gap: var(--cps-space-4);
}
.cps-setup__step {
    margin: 0;
    font-size: var(--cps-size);
    font-weight: var(--cps-weight-strong);
}
.cps-setup__target {
    margin: 0;
    padding: var(--cps-space-2) var(--cps-space-3);
    border-left: 3px solid var(--cps-divider);
}
.cps-setup__created {
    margin-top: var(--cps-space-4);
    padding-top: var(--cps-space-3);
    border-top: 1px solid var(--cps-divider);
    font-size: var(--cps-size-sm);
}
.cps-setup__created h3 {
    margin: 0 0 var(--cps-space-2);
    font-size: var(--cps-size-sm);
    font-weight: var(--cps-weight-strong);
}
.cps-setup__created p,
.cps-setup__created ul {
    margin: 0 0 var(--cps-space-2);
}
</style>
