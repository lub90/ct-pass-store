<script setup lang="ts">
/**
 * The setup wizard (wizard spec 5): reads what ChurchTools has (`loadFacts`), asks the planner for the next step and
 * shows its page. Every page writes its result to ChurchTools before the next one starts, then the facts are read
 * again, so a reload or a second tab is the normal path. The wizard session (`SetupSession`) lives only in this
 * component's memory and is dropped when it unmounts or the setup is finished; it never goes to any storage.
 *
 * Reconnect (wizard spec 6): `/settings/setup` when the state isn't `setup-needed`; steps 2 and 6–10 only, with their
 * own step count.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../app/services';
import { useAppState } from '../app/useAppState';
import Banner from '../ui/Banner.vue';
import PageHeader from '../ui/PageHeader.vue';
import StatusLine from '../ui/StatusLine.vue';
import { loadContext, loadFacts, loadOperator, type SetupContext } from './facts';
import BackendPage from '@/wizard/steps/BackendPage.vue';
import BindingPage from '@/wizard/steps/BindingPage.vue';
import CategoriesPage from './pages/CategoriesPage.vue';
import ConnectPage from '@/wizard/steps/ConnectPage.vue';
import DonePage from './pages/DonePage.vue';
import GroupsPage from '@/wizard/steps/GroupsPage.vue';
import KeyPage from '@/wizard/steps/KeyPage.vue';
import OAuthPage from '@/wizard/steps/OAuthPage.vue';
import RequirementsPage from '@/wizard/steps/RequirementsPage.vue';
import ServiceUserPage from '@/wizard/steps/ServiceUserPage.vue';
import { nextStep, type SetupFacts, type SetupMode, type StepId } from './plan';
import { newSession, type CreatedObject, type SetupSession } from './session';

const { t } = useI18n();
const services = useServices();
const app = useAppState();

const STEPS: Record<SetupMode, readonly StepId[]> = {
    setup: ['requirements', 'backend', 'categories', 'key', 'groups', 'serviceUser', 'oauth', 'connect', 'binding', 'done'],
    reconnect: ['requirements', 'backend', 'serviceUser', 'oauth', 'connect', 'binding', 'done'],
};

const session: SetupSession = reactive(newSession());
const mode = computed<SetupMode>(() => (app.state.value === 'setup-needed' ? 'setup' : 'reconnect'));
const context = shallowRef<SetupContext | null>(null);
const facts = shallowRef<SetupFacts | null>(null);
const loading = ref(false);
const failed = ref(false);
/** `backendUrl` is written: the wizard has ended and stays on its last page. */
const finished = ref(false);
/** The binding login configured the app-wide `Auth` with the wizard's backend and client (step 9). */
let authTouched = false;
let alive = true;

const step = computed<StepId | null>(() => (finished.value ? 'done' : facts.value ? nextStep(facts.value, session, mode.value) : null));
const steps = computed(() => STEPS[mode.value]);
const stepNumber = computed(() => (step.value ? steps.value.indexOf(step.value) + 1 : 0));
/**
 * Threat model #64: steps 8–10 send the secrets and the operator's login to the typed address, so its host (as the
 * browser connects to it, `URL.host`: an IDN look-alike shows as `xn--…`) stands above them.
 */
const targetHost = computed(() => {
    const url = session.backendUrl;
    if (!url || (step.value !== 'connect' && step.value !== 'binding' && step.value !== 'done')) return null;
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
});

async function refresh(): Promise<void> {
    loading.value = true;
    failed.value = false;
    try {
        context.value ??= await loadContext(services.ct);
        const next = await loadFacts(services.ct, services.store, context.value);
        if (alive) facts.value = next;
    } catch {
        if (alive) failed.value = true;
    } finally {
        if (alive) loading.value = false;
    }
}

/**
 * Wizard spec 3.1 rule 5: the operator check again right before a write step. When it fails the wizard shows the
 * requirements page instead of writing. Errors reading the rights are the page's (it shows its failure).
 */
async function recheck(): Promise<boolean> {
    if (!context.value || !facts.value) return false;
    const operator = await loadOperator(services.ct, context.value.me.id);
    if (!alive) return false;
    if (!operator.operator) facts.value = { ...facts.value, operator };
    return operator.operator;
}

/** Spec 5 rule 3: every page notes what it created, right when it exists. */
function noteCreated(object: CreatedObject): void {
    session.created.push(object);
}

const TYPES = { category: 'setup.created.category', group: 'setup.created.group', person: 'setup.created.person', oauthClient: 'setup.created.oauthClient', rights: 'setup.created.rights' } as const;
const created = computed(() => session.created.map((object) => t('setup.created.item', { type: t(TYPES[object.type]), name: object.name, id: String(object.id) })));

/** Spec 5 rule 5: the secrets are dropped when the wizard ends. */
function dropSecrets(): void {
    delete session.password;
    delete session.oauth;
    delete session.done;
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

/**
 * The binding check failed: back to step 2. The password and the client went to a backend that isn't ours, so both are
 * made new (the page deleted the client); the client a reconnect replaces stays marked.
 */
function restart(): void {
    restoreAuth();
    dropSecrets();
    delete session.serviceLogin;
    delete session.binding;
    delete session.backendUrl;
    void refresh();
}

/**
 * Ruling W23: the binding login configured the app-wide `Auth` with the wizard's backend and client. Unless the setup
 * finished, the app gets its startup configuration back (or none), and the wizard's token goes, so a later login or
 * renewal never sends the operator's code to a backend that may be someone else's.
 */
function restoreAuth(): void {
    if (!authTouched) return;
    authTouched = false;
    const { auth } = services;
    auth.clear();
    const { backendUrl, oauthClientId } = app.settings.value ?? {};
    if (backendUrl && oauthClientId) auth.configure({ backendUrl, clientId: oauthClientId });
    else auth.deconfigure();
}

/**
 * Step 9 is about to configure `Auth` for the wizard's backend and client. The app state holds the configured
 * backend's login until step 10 (ruling W25): with a new address the token changes backend, and the state must neither
 * take the wizard's login as the app's nor replace the wizard by a state page.
 */
function authConfigured(): void {
    app.holdLogin();
    authTouched = true;
}

/**
 * Step 10 wrote `settings`: they name the wizard's backend and client now. Its login is the app's, and so are the
 * address and the client for every other page of this tab (taken at once, before any of them can send a request).
 * Also runs when the wizard was left during the save: the unmount gave `Auth` the startup configuration back (and
 * dropped the wizard's token), so it is pointed at what is stored; the next login goes there.
 */
function written(values: { backendUrl: string; oauthClientId: string }): void {
    if (!alive) services.auth.configure({ backendUrl: values.backendUrl, clientId: values.oauthClientId });
    void app.releaseLogin(values);
}

function finish(): void {
    finished.value = true;
    dropSecrets();
}

onMounted(() => void refresh());
onBeforeUnmount(() => {
    alive = false;
    if (!finished.value) restoreAuth();
    dropSecrets();
});
</script>

<template>
    <section class="cps-setup">
        <PageHeader
            icon="settings"
            :title="t('pages.setup')"
            :intro="t('setup.intro')"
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
        <template v-else-if="facts && context && step">
            <h2 class="cps-setup__step">
                {{ t('setup.stepOf', { n: stepNumber, total: steps.length, name: t(`setup.steps.${step}`) }) }}
            </h2>
            <p
                v-if="targetHost"
                class="cps-setup__target"
            >
                {{ t('setup.target') }} <strong><bdi>{{ targetHost }}</bdi></strong>
            </p>
            <p
                v-if="mode === 'setup' && step === 'backend' && facts.operator.operator"
                class="cps-setup__restore"
            >
                <RouterLink
                    to="/settings/backup"
                    class="cps-link"
                >
                    {{ t('setup.restoreBackup') }}
                </RouterLink>
            </p>
            <Banner
                v-if="mode === 'reconnect' && step === 'backend'"
                kind="info"
            >
                <p>{{ t('setup.reconnect.intro') }}</p>
                <p>{{ t('setup.reconnect.guide') }}</p>
            </Banner>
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
            <BackendPage
                v-else-if="step === 'backend'"
                :app-version="app.appVersion"
                @done="(url) => (session.backendUrl = url)"
            />
            <CategoriesPage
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
            <GroupsPage
                v-else-if="step === 'groups'"
                :facts="facts"
                :context="context"
                :session="session"
                :recheck="recheck"
                @created="noteCreated"
                @done="refresh"
            />
            <ServiceUserPage
                v-else-if="step === 'serviceUser'"
                :facts="facts"
                :context="context"
                :session="session"
                :recheck="recheck"
                @created="noteCreated"
                @done="serviceUserDone"
            />
            <OAuthPage
                v-else-if="step === 'oauth'"
                :facts="facts"
                :session="session"
                :mode="mode"
                :recheck="recheck"
                @created="noteCreated"
                @done="oauthDone"
            />
            <ConnectPage
                v-else-if="step === 'connect'"
                :session="session"
                :mode="mode"
                :recheck="recheck"
                @done="(result) => (session.done = result)"
            />
            <BindingPage
                v-else-if="step === 'binding'"
                :context="context"
                :session="session"
                :recheck="recheck"
                @auth-configured="authConfigured"
                @done="session.binding = 'ok'"
                @restart="restart"
            />
            <DonePage
                v-else-if="step === 'done'"
                :session="session"
                :facts="facts"
                :mode="mode"
                :recheck="recheck"
                :written="written"
                @finished="finish"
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
.cps-setup {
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
