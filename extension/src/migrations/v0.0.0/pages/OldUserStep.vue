<script setup lang="ts">
/**
 * Migration step 11 „Alter API-Nutzer“ (wizard spec 7, W10): the operator picks the old installation's API user; the
 * page shows first name, last name, login and ID, and deletes the person (`DELETE /api/persons/{id}`) only after the
 * dialog's typed last name. Refused (`oldUserRefusal`) for the operator, the new service user and members of the users
 * or admins group; when the members can't be read, nobody is deleted. The refusal and the operator check (W3) are
 * evaluated again right before the delete. Skippable; the done page then says to remove the person's rights.
 * Names and logins are ChurchTools data, shown as plain text.
 */
import { ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '@/app/services';
import type { SetupContext } from '@/setup/facts';
import { Banner, PersonPicker, type PersonOption, StatusLine, useConfirm } from 'ct-extension-utils';
import { oldUserRefusal, type OldUserRefusal } from '../old-user';
import type { MigrationFacts } from '../plan';
import { failureText } from '@/wizard/failure';

const props = defineProps<{ facts: MigrationFacts; context: SetupContext; recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ done: [result: 'deleted' | 'skipped'] }>();
const { t } = useI18n();
const services = useServices();
const confirm = useConfirm();

interface Candidate {
    personId: number;
    firstName: string;
    lastName: string;
    login: string;
    refusal: OldUserRefusal | 'unknown' | null;
}

const picked = ref<PersonOption | null>(null);
const candidate = shallowRef<Candidate | null>(null);
const checking = ref(false);
const running = ref(false);
const error = ref<string | null>(null);
/** Text of the last failed person search. */
const searchFailed = ref('');
async function searchPersons(query: string): Promise<PersonOption[]> {
    try {
        return await services.ct.searchPersons(query);
    } catch (e) {
        searchFailed.value = failureText(t, e);
        throw e;
    }
}

/** Why the person may not be deleted, read fresh: the group members, the stored service user, the operator. */
async function refusalOf(personId: number): Promise<OldUserRefusal | 'unknown' | null> {
    const access = props.facts.access;
    const serviceUserId = access?.serviceUser?.personId ?? null;
    // The operator and the service user are refused without reading anything.
    const known = oldUserRefusal(personId, { operatorId: props.context.me.id, serviceUserId, groupMembers: new Set() });
    if (known !== null) return known;
    if (!access) return 'unknown';
    const members = new Set<number>();
    try {
        for (const groupId of [access.groups.users.groupId, access.groups.admins.groupId]) for (const member of await services.ct.groupMembers(groupId)) members.add(member.id);
    } catch {
        return 'unknown';
    }
    return oldUserRefusal(personId, { operatorId: props.context.me.id, serviceUserId, groupMembers: members });
}

let asked = 0;
watch(picked, async (person) => {
    const mine = ++asked;
    candidate.value = null;
    error.value = null;
    if (!person) return;
    checking.value = true;
    try {
        const [login, refusal] = await Promise.all([services.ct.personLogin(person.id), refusalOf(person.id)]);
        if (mine === asked) candidate.value = { personId: person.id, firstName: login.firstName, lastName: login.lastName, login: login.cmsUserId, refusal };
    } catch (e) {
        if (mine === asked) error.value = failureText(t, e);
    } finally {
        if (mine === asked) checking.value = false;
    }
});

async function remove(): Promise<void> {
    const person = candidate.value;
    if (running.value || !person || person.refusal !== null) return;
    const name = `${person.firstName} ${person.lastName}`.trim();
    // An empty last name can't be typed: the ID stands in for it.
    const typed = person.lastName.trim() === '' ? String(person.personId) : person.lastName;
    const answer = await confirm({
        title: t('migration.oldUser.confirmTitle'),
        text: t('migration.oldUser.confirmText'),
        confirmLabel: t('migration.oldUser.confirm'),
        cancelLabel: t('migration.oldUser.cancel'),
        danger: true,
        subject: { name, detail: t('migration.oldUser.confirmDetail', { login: person.login || t('setup.serviceUser.noLogin'), id: String(person.personId) }) },
        field: { label: t('migration.oldUser.confirmField'), type: 'text', mustEqual: typed },
    });
    if (!answer.confirmed || answer.value !== typed || candidate.value !== person) return;
    running.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        const refusal = await refusalOf(person.personId);
        if (refusal !== null) {
            candidate.value = { ...person, refusal };
            return;
        }
        await services.ct.deletePerson(person.personId);
        emit('done', 'deleted');
    } catch (e) {
        error.value = failureText(t, e);
    } finally {
        running.value = false;
    }
}
</script>

<template>
    <section class="cps-migration__old-user">
        <p>{{ t('migration.oldUser.intro') }}</p>
        <PersonPicker
            v-model:selected="picked"
            :search="searchPersons"
            :label="t('migration.oldUser.search')"
            :empty-text="t('migration.oldUser.noHits')"
            :error-text="searchFailed"
        />
        <StatusLine
            v-if="checking"
            kind="loading"
            :text="t('setup.loading')"
        />
        <template v-if="candidate">
            <dl class="cps-migration__person">
                <dt>{{ t('setup.serviceUser.firstName') }}</dt>
                <dd>{{ candidate.firstName }}</dd>
                <dt>{{ t('setup.serviceUser.lastName') }}</dt>
                <dd>{{ candidate.lastName }}</dd>
                <dt>{{ t('setup.serviceUser.login') }}</dt>
                <dd>{{ candidate.login === '' ? t('setup.serviceUser.noLogin') : candidate.login }}</dd>
                <dt>{{ t('setup.serviceUser.personId') }}</dt>
                <dd>{{ candidate.personId }}</dd>
            </dl>
            <Banner
                v-if="candidate.refusal"
                kind="warning"
            >
                <p>{{ t(`migration.oldUser.refusals.${candidate.refusal}`) }}</p>
            </Banner>
        </template>
        <StatusLine
            v-if="running"
            kind="loading"
            :text="t('migration.oldUser.working')"
        />
        <Banner
            v-if="error"
            kind="error"
        >
            <p>{{ error }}</p>
        </Banner>
        <div class="ceu-form-actions">
            <button
                v-if="candidate && candidate.refusal === null"
                type="button"
                class="ceu-btn ceu-btn--danger"
                :disabled="running"
                @click="remove"
            >
                {{ t('migration.oldUser.delete') }}
            </button>
            <button
                type="button"
                class="ceu-btn"
                :disabled="running"
                @click="emit('done', 'skipped')"
            >
                {{ t('migration.oldUser.skip') }}
            </button>
        </div>
    </section>
</template>

<style scoped>
.cps-migration__old-user {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-3);
}
.cps-migration__old-user p {
    margin: 0;
}
.cps-migration__person {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--ceu-space-1) var(--ceu-space-3);
    margin: 0;
}
.cps-migration__person dd {
    margin: 0;
}
</style>
