<script setup lang="ts">
/**
 * The setup wizard (wizard spec 5): reads what ChurchTools has (`loadFacts`), asks the planner for the next step and
 * shows its page. Every page writes its result to ChurchTools before the next one starts, then the facts are read
 * again, so a reload or a second tab is the normal path. The wizard session (`SetupSession`) lives only in this
 * component's memory and is dropped when it unmounts; it never goes to any storage.
 *
 * Steps 6–10 and reconnect come with the next part of the wizard; until then their page says so.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../app/services';
import { useAppState } from '../app/useAppState';
import Banner from '../ui/Banner.vue';
import PageHeader from '../ui/PageHeader.vue';
import StatusLine from '../ui/StatusLine.vue';
import { loadContext, loadFacts, loadOperator, type SetupContext } from './facts';
import BackendPage from './pages/BackendPage.vue';
import CategoriesPage from './pages/CategoriesPage.vue';
import GroupsPage from './pages/GroupsPage.vue';
import KeyPage from './pages/KeyPage.vue';
import RequirementsPage from './pages/RequirementsPage.vue';
import { nextStep, type SetupFacts, type SetupMode, type StepId } from './plan';
import { newSession, type CreatedObject, type SetupSession } from './session';

const { t } = useI18n();
const services = useServices();
const app = useAppState();

const STEPS: readonly StepId[] = ['requirements', 'backend', 'categories', 'key', 'groups', 'serviceUser', 'oauth', 'connect', 'binding', 'done'];

const session: SetupSession = reactive(newSession());
const mode = computed<SetupMode>(() => (app.state.value === 'setup-needed' ? 'setup' : 'reconnect'));
const context = shallowRef<SetupContext | null>(null);
const facts = shallowRef<SetupFacts | null>(null);
const loading = ref(false);
const failed = ref(false);
let alive = true;

const step = computed<StepId | null>(() => (facts.value ? nextStep(facts.value, session, mode.value) : null));
const stepNumber = computed(() => (step.value ? STEPS.indexOf(step.value) + 1 : 0));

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

onMounted(() => void refresh());
onBeforeUnmount(() => {
    alive = false;
    // Spec 5 rule 5: the secrets are dropped when the wizard ends.
    delete session.password;
    delete session.oauth;
    delete session.done;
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
                {{ t('setup.stepOf', { n: stepNumber, total: STEPS.length, name: t(`setup.steps.${step}`) }) }}
            </h2>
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
            <p v-else>
                {{ t('setup.later') }}
            </p>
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
