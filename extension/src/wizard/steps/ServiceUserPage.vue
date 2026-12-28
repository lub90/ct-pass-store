<script setup lang="ts">
/**
 * Step 6 „Dienstnutzer“ (wizard spec 5, W5, W8): the person the backend logs in as. Order (step 6 and rule 1):
 * 1. the person: the stored `access.serviceUser` (or the one created earlier in this session) is reused when its login is
 *    one the wizard creates (`ctpassstore-api`, `-2` … `-9`). Any other stored person (`access` may be written by
 *    others, wizard spec 5 rule 8) is shown with name, login and ID, and reused only when the operator picks
 *    „use this person“; the default is a new service user. Otherwise „CtPassStore API“ is created with the status
 *    the operator picks (no preselection), and department and campus chosen automatically when there is only one,
 * 2. `access.serviceUser` written right away, so a reload never creates a second service user,
 * 3. S1–S4 granted to the person and read back; a person that already holds refused rights gets nothing,
 * 4. a new password generated and set with `setPersonPassword`; when that fails, the page shows it once with a copy
 *    button and the person's link, and the operator sets it in ChurchTools.
 *
 * The password lives in this page's memory until it is handed to the wizard session (never to any storage); it is
 * dropped when the page is left. Status, department and campus names are ChurchTools data, shown as plain text.
 *
 * `reuseOnlyOwn` (the migration's support, W10): always a new service user. Only a person the wizard created
 * (our login) is reused on a resume; a stored person that isn't ours is named, but never offered for reuse.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { personPageUrl } from '../../admin/machine-clients';
import { useServices } from '../../app/services';
import { instanceBaseUrl } from 'ct-utils';
import { Banner, Field, SecretField, StatusLine } from 'ct-extension-utils';
import { categoryIds, type SetupContext } from '@/setup/facts';
import type { SetupFacts } from '@/setup/plan';
import { generateServicePassword } from '@/setup/provision/password';
import {
    describeServiceUser,
    ensureServiceUser,
    grantServiceUser,
    ServiceUserLoginTakenError,
    serviceUserForm,
    ServiceUserNotOursError,
    ServiceUserRightsNotEffectiveError,
    ServiceUserWithoutLoginError,
    setServicePassword,
    type ServiceUserForm,
    type StoredServiceUser,
} from '@/setup/provision/service-user';
import type { RightIds } from '@/setup/rights';
import { findCreated, type CreatedObject, type SetupSession } from '@/setup/session';
import { failureText, unusable } from '@/wizard/failure';

/** The name `ensureServiceUser` gives the person, for the created-objects list. */
const NAME = 'CtPassStore API';

const props = defineProps<{ facts: SetupFacts; context: SetupContext; session: SetupSession; recheck: () => Promise<boolean>; reuseOnlyOwn?: boolean }>();
const emit = defineEmits<{ created: [object: CreatedObject]; done: [result: { password: string; login: string }] }>();
const { t } = useI18n();
const services = useServices();
const ctBase = services.ctBaseUrl ?? instanceBaseUrl();

const form = shallowRef<ServiceUserForm | null>(null);
const loading = ref(false);
/** The text of a failed read; `null` when it worked. */
const loadFailed = ref<string | null>(null);
/** The selects' values as text; `''` is „Bitte wählen“. */
const choice = reactive({ statusId: '', departmentId: '', campusId: '' });

/** The service user to reuse: the stored one ChurchTools still has, or the one created earlier in this session. */
const existing = computed<{ personId: number; createdBySetup: boolean } | null>(() => {
    const stored = props.facts.access?.serviceUser;
    if (stored && props.facts.existingPersonIds.includes(stored.personId)) return { personId: stored.personId, createdBySetup: stored.createdBySetup };
    const noted = findCreated(props.session, 'person', NAME);
    return noted ? { personId: Number(noted.id), createdBySetup: true } : null;
});

/** The person to reuse as ChurchTools names it; `null` while it is read. `SetupView.test.ts` sets it (and `storedChoice`) during a run to reach the choice-changed guard. */
const stored = shallowRef<StoredServiceUser | null>(null);
const storedFailed = ref<string | null>(null);
/** For a person whose login isn't ours: the operator's choice, „create a new service user“ by default. */
const storedChoice = ref<'new' | 'reuse'>('new');

async function loadStored(personId: number | undefined): Promise<void> {
    stored.value = null;
    storedFailed.value = null;
    storedChoice.value = 'new';
    if (personId === undefined) return;
    try {
        const next = await describeServiceUser(services.ct, personId);
        if (alive && existing.value?.personId === personId) stored.value = next;
    } catch (e) {
        if (alive) storedFailed.value = failureText(t, e);
    }
}

/** The stored person is ours, or the operator explicitly picked it. */
const reuse = computed(() => {
    const person = existing.value;
    const named = stored.value;
    if (!person || !named || named.personId !== person.personId) return null;
    // W10: with `reuseOnlyOwn` (the migration) a person the wizard didn't create is never taken over.
    // Deliberate second barrier behind `creating` (not dead code): keep it.
    if (!named.ours && props.reuseOnlyOwn) return null;
    return named.ours || storedChoice.value === 'reuse' ? { ...person, confirmed: !named.ours } : null;
});
/** A new service user is created: nothing to reuse, or a new one over a person that isn't ours (chosen, or the only option with `reuseOnlyOwn`). */
const creating = computed(() => existing.value === null || (stored.value !== null && !stored.value.ours && (props.reuseOnlyOwn || storedChoice.value === 'new')));

const noDepartment = computed(() => form.value !== null && form.value.departments.length === 0);
const noCampus = computed(() => form.value !== null && creating.value && form.value.campuses.length === 0);
const chosen = computed(() => {
    const f = form.value;
    if (!f) return null;
    const pick = (only: number | undefined, typed: string): number | null => (only !== undefined ? only : typed === '' ? null : Number(typed));
    const statusId = choice.statusId === '' ? null : Number(choice.statusId);
    const departmentId = pick(f.departmentId, choice.departmentId);
    const campusId = pick(f.campusId, choice.campusId);
    return statusId === null || departmentId === null || campusId === null ? null : { statusId, departmentId, campusId };
});
const ready = computed(() => form.value !== null && !noDepartment.value && !noCampus.value && (creating.value ? chosen.value !== null : reuse.value !== null));

const running = ref(false);
const error = ref<string | null>(null);
/** `setPersonPassword` didn't take it: shown until the operator confirms they set it by hand. */
const manual = shallowRef<{ personId: number; password: string; login: string } | null>(null);
const personLink = computed(() => (manual.value ? personPageUrl(ctBase, manual.value.personId) : null));

let alive = true;
onBeforeUnmount(() => {
    alive = false;
    manual.value = null;
});

async function load(): Promise<void> {
    loading.value = true;
    loadFailed.value = null;
    try {
        const next = serviceUserForm(await services.ct.personMasterdata());
        if (alive) form.value = next;
    } catch (e) {
        if (alive) loadFailed.value = failureText(t, e);
    } finally {
        if (alive) loading.value = false;
    }
}
onMounted(load);
watch(() => existing.value?.personId, loadStored, { immediate: true });

/** Wizard spec 5 step 6: `access.serviceUser` right after the person exists; unchanged values aren't written again. */
async function saveServiceUser(serviceUser: { personId: number; createdBySetup: boolean }): Promise<void> {
    const { store } = services;
    const read = await store.readAccess();
    if (read.state !== 'ok') throw unusable('access', read.state);
    const stored = read.value.serviceUser;
    if (stored?.personId === serviceUser.personId && stored.createdBySetup === serviceUser.createdBySetup) return;
    await store.saveAccess({ ...read.value, serviceUser }, read.value.revision);
}

/** The submitted choice changed while the step read ChurchTools. */
class ChoiceChangedError extends Error {}

const sameChoice = (a: { personId: number; confirmed: boolean } | null, b: { personId: number; confirmed: boolean } | null): boolean =>
    a === null ? b === null : b !== null && a.personId === b.personId && a.confirmed === b.confirmed;

async function run(): Promise<void> {
    const f = form.value;
    if (running.value || !ready.value || !f) return;
    running.value = true;
    error.value = null;
    // What the operator submitted; it must still hold after the reads below (wizard spec 5 rule 8).
    const wanted = creating.value ? null : reuse.value;
    // Who the grant went to, for the notice when the read-back fails afterwards.
    let target: { name: string; login: string } | null = null;
    try {
        if (!(await props.recheck())) return;
        const { ct } = services;
        const ids: RightIds = {
            catalog: await ct.permissionDefinitions(),
            categories: await categoryIds(ct, props.context.moduleId),
            // S4 `view alldata` on every department of the instance.
            departmentIds: f.departments.map((d) => d.id),
        };
        const kept = creating.value ? null : reuse.value;
        // Neither a create nor the reuse the operator chose holds any more: never fall back to creating silently.
        if (!sameChoice(wanted, kept) || (kept === null && chosen.value === null)) throw new ChoiceChangedError();
        // With a person to reuse, the choice isn't used (nothing is created).
        const person = await ensureServiceUser(ct, chosen.value ?? { statusId: 0, departmentId: 0, campusId: 0 }, kept ? { personId: kept.personId, confirmed: kept.confirmed } : undefined);
        const named = stored.value?.personId === person.personId ? stored.value : null;
        target = { name: named ? `${named.firstName} ${named.lastName}`.trim() : NAME, login: person.cmsUserId };
        if (person.created) emit('created', { type: 'person', name: NAME, id: person.personId });
        // A person the operator confirmed isn't the wizard's, whatever a planted `createdBySetup` said.
        const createdBySetup = person.created || (kept !== null && !kept.confirmed && kept.createdBySetup);
        await saveServiceUser({ personId: person.personId, createdBySetup });
        await grantServiceUser(ct, person.personId, ids);
        const password = generateServicePassword();
        if ((await setServicePassword(ct, person.personId, password)) === 'set') emit('done', { password, login: person.cmsUserId });
        else if (alive) manual.value = { personId: person.personId, password, login: person.cmsUserId };
    } catch (e) {
        if (!alive) return;
        if (e instanceof ChoiceChangedError) error.value = t('setup.serviceUser.choiceChanged');
        else if (e instanceof ServiceUserRightsNotEffectiveError) {
            // A person the operator picked over a new one: a new service user is the fix, not taking its rights away.
            const excess = wanted?.confirmed === true ? 'setup.serviceUser.excessForeign' : 'setup.serviceUser.excess';
            error.value = e.excess.length > 0 ? t(excess, { rights: e.excess.join(', ') }) : t('setup.serviceUser.notEffective', { rights: e.failed.join(', ') });
            // S1–S4 were given before the read-back failed and aren't revoked (maintainer 2026-11-16): say where they stay.
            if (e.granted && target) error.value += ` ${t('setup.serviceUser.grantedStay', target)}`;
        } else if (e instanceof ServiceUserLoginTakenError) error.value = t('setup.serviceUser.loginTaken');
        else if (e instanceof ServiceUserWithoutLoginError) error.value = t('setup.serviceUser.withoutLogin');
        else if (e instanceof ServiceUserNotOursError) error.value = t('setup.serviceUser.notConfirmed');
        else error.value = failureText(t, e);
    } finally {
        if (alive) running.value = false;
    }
}

function confirmManual(): void {
    const set = manual.value;
    if (!set) return;
    manual.value = null;
    emit('done', { password: set.password, login: set.login });
}
</script>

<template>
    <p>{{ t('setup.serviceUser.intro') }}</p>
    <StatusLine
        v-if="loading"
        kind="loading"
        :text="t('setup.loading')"
    />
    <Banner
        v-if="loadFailed"
        kind="error"
    >
        <p>{{ loadFailed }}</p>
        <div class="ceu-form-actions">
            <button
                type="button"
                class="ceu-btn ceu-btn--ghost"
                @click="load"
            >
                {{ t('setup.retry') }}
            </button>
        </div>
    </Banner>
    <Banner
        v-if="storedFailed"
        kind="error"
    >
        <p>{{ storedFailed }}</p>
        <div class="ceu-form-actions">
            <button
                type="button"
                class="ceu-btn ceu-btn--ghost"
                @click="loadStored(existing?.personId)"
            >
                {{ t('setup.retry') }}
            </button>
        </div>
    </Banner>
    <template v-if="form && !manual">
        <p v-if="existing && stored?.ours">
            {{ t('setup.serviceUser.kept', { id: existing.personId }) }}
        </p>
        <template v-if="stored && !stored.ours">
            <Banner kind="warning">
                <p>{{ t('setup.serviceUser.notOurs') }}</p>
                <dl class="cps-setup__stored-user">
                    <dt>{{ t('setup.serviceUser.firstName') }}</dt>
                    <dd>{{ stored.firstName }}</dd>
                    <dt>{{ t('setup.serviceUser.lastName') }}</dt>
                    <dd>{{ stored.lastName }}</dd>
                    <dt>{{ t('setup.serviceUser.login') }}</dt>
                    <dd>{{ stored.cmsUserId === '' ? t('setup.serviceUser.noLogin') : stored.cmsUserId }}</dd>
                    <dt>{{ t('setup.serviceUser.personId') }}</dt>
                    <dd>{{ stored.personId }}</dd>
                </dl>
            </Banner>
            <fieldset
                v-if="!reuseOnlyOwn"
                class="cps-setup__stored-choice"
            >
                <legend>{{ t('setup.serviceUser.storedChoice') }}</legend>
                <label>
                    <input
                        v-model="storedChoice"
                        type="radio"
                        name="cps-setup-stored-user"
                        value="new"
                    >
                    {{ t('setup.serviceUser.createNew') }}
                </label>
                <label>
                    <input
                        v-model="storedChoice"
                        type="radio"
                        name="cps-setup-stored-user"
                        value="reuse"
                    >
                    {{ t('setup.serviceUser.useStored') }}
                </label>
            </fieldset>
        </template>
        <template v-if="creating">
            <Field
                id="cps-setup-service-status"
                v-slot="{ id, describedby, invalid }"
                :label="t('setup.serviceUser.status')"
                :help="t('setup.serviceUser.statusHelp')"
            >
                <select
                    :id="id"
                    v-model="choice.statusId"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                >
                    <option value="">
                        {{ t('setup.serviceUser.choose') }}
                    </option>
                    <option
                        v-for="status in form.statuses"
                        :key="status.id"
                        :value="String(status.id)"
                    >
                        {{ status.name }}
                    </option>
                </select>
            </Field>
            <Field
                v-if="form.chooseDepartment"
                id="cps-setup-service-department"
                v-slot="{ id, describedby, invalid }"
                :label="t('setup.serviceUser.department')"
            >
                <select
                    :id="id"
                    v-model="choice.departmentId"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                >
                    <option value="">
                        {{ t('setup.serviceUser.choose') }}
                    </option>
                    <option
                        v-for="department in form.departments"
                        :key="department.id"
                        :value="String(department.id)"
                    >
                        {{ department.name }}
                    </option>
                </select>
            </Field>
            <Field
                v-if="form.chooseCampus"
                id="cps-setup-service-campus"
                v-slot="{ id, describedby, invalid }"
                :label="t('setup.serviceUser.campus')"
            >
                <select
                    :id="id"
                    v-model="choice.campusId"
                    :aria-describedby="describedby"
                    :aria-invalid="invalid"
                >
                    <option value="">
                        {{ t('setup.serviceUser.choose') }}
                    </option>
                    <option
                        v-for="campus in form.campuses"
                        :key="campus.id"
                        :value="String(campus.id)"
                    >
                        {{ campus.name }}
                    </option>
                </select>
            </Field>
        </template>
        <Banner
            v-if="noDepartment"
            kind="error"
        >
            <p>{{ t('setup.serviceUser.noDepartment') }}</p>
        </Banner>
        <Banner
            v-if="noCampus"
            kind="error"
        >
            <p>{{ t('setup.serviceUser.noCampus') }}</p>
        </Banner>
    </template>
    <template v-if="manual">
        <Banner kind="warning">
            <p>{{ t('setup.serviceUser.manual') }}</p>
        </Banner>
        <SecretField
            class="cps-setup__service-password"
            :label="t('setup.serviceUser.password')"
            :value="manual.password"
            :copy-label="t('setup.serviceUser.copy')"
            :copied-label="t('setup.serviceUser.copied')"
            :help="t('setup.serviceUser.passwordOnce')"
            readonly
            revealed
            mono
        />
        <p v-if="personLink">
            <a
                class="cps-setup__person-link"
                :href="personLink"
                target="_blank"
                rel="noopener noreferrer"
            >{{ t('setup.serviceUser.openPerson') }}</a>
        </p>
        <div class="ceu-form-actions">
            <button
                type="button"
                class="ceu-btn ceu-btn--primary"
                @click="confirmManual"
            >
                {{ t('setup.serviceUser.manualDone') }}
            </button>
        </div>
    </template>
    <StatusLine
        v-if="running"
        kind="loading"
        :text="t('setup.serviceUser.working')"
    />
    <Banner
        v-if="error"
        kind="error"
    >
        <p>{{ error }}</p>
    </Banner>
    <div
        v-if="form && !manual && !noDepartment && !noCampus"
        class="ceu-form-actions"
    >
        <button
            type="button"
            class="ceu-btn ceu-btn--primary"
            :disabled="running || !ready"
            @click="run"
        >
            {{ t('setup.serviceUser.submit') }}
        </button>
    </div>
</template>
