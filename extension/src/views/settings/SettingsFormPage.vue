<script setup lang="ts">
/**
 * The frame of a settings page with a form (spec 4.4): header, back link, the page's own rights check, the states of
 * the read, what the stored value lacks (shown before any save), the form itself (slot) and the actions with
 * „Gespeichert“, the conflict and errors. Issues and right names are plain text. Several stored values (E1): the
 * values to choose from instead of the form (`DuplicatesChooser`), then the form of the kept one.
 *
 * `readonly` (admins without the edit right, spec 4.4): the same form with every control disabled (`<fieldset>`), a
 * note naming the right, and nothing that saves, repairs or chooses.
 */
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { settingsErrorText, type SettingsForm } from '../../admin/useSettingsForm';
import { useServices } from '../../app/services';
import { useAppState } from '../../app/useAppState';
import { bareUrl } from '../../model/schemas';
import { Banner, PageHeader, StatusLine } from 'ct-extension-utils';
import type { IconName } from 'ct-extension-utils';
import DuplicatesChooser from './DuplicatesChooser.vue';

const props = defineProps<{
    icon: IconName;
    title: string;
    intro: string;
    /** The page's own right; without it nothing is loaded and `missingRight` shows. */
    allowed: boolean;
    missingRight: string;
    /** The person may look, but not change anything. */
    readonly?: boolean;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the frame doesn't touch the value's fields
    form: SettingsForm<any>;
    /** For an invalid value this page can't repair: what to say (plain text) and, optionally, where to go. */
    unrepairable: { text: string; to?: string; linkText?: string };
    /** The form's own checks pass (field errors block saving). */
    valid: boolean;
    /** The KV category the form edits (texts of errors and stored problems); default `settings`. */
    category?: 'settings' | 'access';
    /** The value was read, but there is nothing here to edit (e.g. an unknown item): the `blocked` slot instead. */
    blocked?: boolean;
}>();

const { t } = useI18n();

const category = computed(() => props.category ?? 'settings');
/** Texts that name what is stored: the settings, or the access data. */
const stored = computed(() =>
    category.value === 'access'
        ? { missing: t('access.missing'), newer: t('access.newer'), invalidTitle: t('access.invalidTitle') }
        : { missing: t('settings.missing'), newer: t('settings.newer'), invalidTitle: t('settings.invalidTitle') },
);
/** `access`: stored entries the backend can't use are kept on save and listed on „Zugriff“; here only counted. */
const ENTRY_ISSUE = /^machineClients\.\d+: /;
const brokenEntries = computed(() => (category.value === 'access' ? props.form.issues.value.filter((i: string) => ENTRY_ISSUE.test(i)).length : 0));
const shownIssues = computed<string[]>(() => (category.value === 'access' ? props.form.issues.value.filter((i: string) => !ENTRY_ISSUE.test(i)) : props.form.issues.value));
const message = (error: unknown): string => {
    const { key, params } = settingsErrorText(error, category.value);
    return t(key, params);
};
const loadErrorText = computed(() => (props.form.loadError.value === null ? null : message(props.form.loadError.value)));
const saveErrorText = computed(() => (props.form.error.value === null ? null : message(props.form.error.value)));
const showSaved = computed(() => props.form.savedAt.value !== null && !props.form.dirty.value);
const invalidStored = computed(() => props.form.status.value === 'invalid' || props.form.repairing.value);

const services = useServices();
const app = useAppState();
/** Duplicates were resolved here: the value kept (E1), and its `backendUrl` as stored (settings only). */
const keptId = ref<number | null>(null);
const keptUrl = ref<string | null>(null);
/**
 * Only a page load makes the app use the kept value: when the app started without these values (row 4a), or when the
 * kept address isn't the one the app runs with (S7, like „Backend & Status“).
 */
const needsPageLoad = computed(
    () =>
        (app.failure.value?.kind === 'duplicates' && app.failure.value.categories.includes(category.value)) ||
        (category.value === 'settings' && keptId.value !== null && keptUrl.value !== bareUrl(app.settings.value?.backendUrl)),
);
function resolved(valueId: number): void {
    const text = props.form.duplicatesRead.value?.values.find((v) => v.valueId === valueId)?.text;
    let url: unknown;
    try {
        url = text === undefined ? undefined : (JSON.parse(text) as { backendUrl?: unknown } | null)?.backendUrl;
    } catch {
        url = undefined;
    }
    keptUrl.value = bareUrl(url);
    keptId.value = valueId;
    void props.form.load();
}
function reloadPage(): void {
    if (services.reloadPage) services.reloadPage();
    else window.location.reload();
}
</script>

<template>
    <p class="cps-settings-form__back">
        <RouterLink
            to="/settings"
            class="ceu-link"
        >
            {{ t('settings.back') }}
        </RouterLink>
    </p>
    <PageHeader
        :icon="icon"
        :title="title"
        :intro="intro"
    />
    <div class="cps-settings-form">
        <Banner
            v-if="allowed && keptId !== null"
            kind="info"
            class="cps-settings-form__kept"
        >
            <p>{{ t('duplicates.done', { id: keptId }) }}</p>
            <template v-if="needsPageLoad">
                <p>{{ t('duplicates.reloadNote') }}</p>
                <div class="ceu-form-actions">
                    <button
                        type="button"
                        class="ceu-btn ceu-btn--primary"
                        @click="reloadPage()"
                    >
                        {{ t('duplicates.reloadPage') }}
                    </button>
                </div>
            </template>
        </Banner>
        <Banner
            v-if="!allowed"
            kind="warning"
        >
            <p>{{ missingRight }}</p>
        </Banner>
        <p
            v-if="allowed && readonly"
            class="cps-settings-form__readonly"
        >
            {{ t('settings.readOnly', { right: 'edit custom data', category }) }}
        </p>
        <StatusLine
            v-if="allowed && (form.status.value === 'idle' || form.status.value === 'loading')"
            kind="loading"
            :text="t('state.loading')"
        />
        <template v-else-if="allowed && form.status.value === 'error'">
            <StatusLine
                kind="error"
                :text="loadErrorText ?? ''"
            />
            <div class="ceu-form-actions">
                <button
                    type="button"
                    class="ceu-btn ceu-btn--ghost"
                    @click="form.load()"
                >
                    {{ t('password.retry') }}
                </button>
            </div>
        </template>
        <StatusLine
            v-else-if="allowed && form.status.value === 'missing'"
            kind="empty"
            :text="stored.missing"
        />
        <StatusLine
            v-else-if="allowed && form.status.value === 'newer'"
            kind="empty"
            :text="stored.newer"
        />
        <StatusLine
            v-else-if="allowed && readonly && form.status.value === 'duplicates'"
            kind="error"
            :text="t('state.duplicates', { categories: category })"
        />
        <DuplicatesChooser
            v-else-if="allowed && form.status.value === 'duplicates' && form.duplicatesRead.value"
            :category="category"
            :values="form.duplicatesRead.value.values"
            @resolved="resolved"
            @reload="form.load()"
        />
        <template v-else-if="allowed">
            <Banner
                v-if="invalidStored || shownIssues.length > 0"
                :kind="invalidStored ? 'error' : 'warning'"
                class="cps-settings-form__issues"
                :title="invalidStored ? stored.invalidTitle : t('settings.issuesTitle')"
            >
                <ul>
                    <li
                        v-for="(issue, i) in shownIssues"
                        :key="i"
                    >
                        {{ issue }}
                    </li>
                </ul>
                <!-- Read-only: the note above says who can change it; there is nothing to save or repair here. -->
                <template v-if="readonly" />
                <p v-else-if="form.repairing.value">
                    {{ t('settings.repairNote') }}
                </p>
                <p v-else-if="invalidStored">
                    {{ unrepairable.text }}
                    <RouterLink
                        v-if="unrepairable.to"
                        :to="unrepairable.to"
                    >
                        {{ unrepairable.linkText }}
                    </RouterLink>
                </p>
                <p v-else>
                    {{ t('settings.issuesNote') }}
                </p>
            </Banner>
            <Banner
                v-if="brokenEntries > 0"
                kind="warning"
                class="cps-settings-form__broken"
            >
                <p>
                    {{ t('access.brokenCount', { n: brokenEntries }) }}
                    <RouterLink to="/settings/access">
                        {{ t('pages.access') }}
                    </RouterLink>
                </p>
            </Banner>
            <slot
                v-if="blocked && form.value.value !== null"
                name="blocked"
            />
            <form
                v-else-if="form.value.value !== null"
                class="cps-settings-form__form"
                novalidate
                @submit.prevent="valid && !readonly && form.save()"
            >
                <fieldset
                    class="cps-settings-form__fields"
                    :disabled="readonly"
                >
                    <slot />
                </fieldset>
                <p
                    v-if="form.conflict.value"
                    class="cps-settings-form__conflict"
                    role="alert"
                >
                    {{ t('settings.conflict') }}
                    <button
                        type="button"
                        class="ceu-btn ceu-btn--ghost"
                        @click="form.load()"
                    >
                        {{ t('settings.reload') }}
                    </button>
                </p>
                <p
                    v-if="saveErrorText"
                    class="cps-settings-form__error"
                    role="alert"
                >
                    {{ saveErrorText }}
                </p>
                <div
                    v-if="!readonly"
                    class="ceu-form-actions"
                >
                    <button
                        type="submit"
                        class="ceu-btn ceu-btn--primary"
                        :disabled="!form.dirty.value || !valid || form.saving.value"
                    >
                        {{ t('common.save') }}
                    </button>
                    <button
                        type="button"
                        class="ceu-btn ceu-btn--ghost"
                        :disabled="!form.dirty.value || form.saving.value"
                        @click="form.discard()"
                    >
                        {{ t('settings.discard') }}
                    </button>
                    <span
                        v-if="form.saving.value"
                        class="cps-settings-form__saving"
                    >{{ t('settings.saving') }}</span>
                    <span
                        v-else-if="showSaved"
                        class="cps-settings-form__saved"
                        role="status"
                    >{{ t('settings.saved') }}</span>
                </div>
            </form>
        </template>
    </div>
</template>

<style scoped>
.cps-settings-form__back {
    margin: 0 0 var(--ceu-space-3);
    font-size: var(--ceu-size-sm);
}
.cps-settings-form {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-4);
    margin-top: var(--ceu-space-5);
}
.cps-settings-form p {
    margin: 0;
}
.cps-settings-form ul {
    margin: var(--ceu-space-1) 0;
    padding-left: var(--ceu-space-5);
    overflow-wrap: anywhere;
}
.cps-settings-form__readonly {
    color: var(--ceu-text-muted);
}
/* Only groups the controls for `disabled`: no look of its own. */
.cps-settings-form__fields {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
}
.cps-settings-form__fields:disabled :deep(:is(label, button, input, textarea)) {
    cursor: default;
}
.cps-settings-form__fields,
.cps-settings-form__form {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-5);
}
.cps-settings-form__conflict,
.cps-settings-form__error {
    padding-left: var(--ceu-space-2);
    border-left: 3px solid var(--ceu-danger);
}
.cps-settings-form__conflict button {
    margin-left: var(--ceu-space-2);
}
.cps-settings-form__saved,
.cps-settings-form__saving {
    color: var(--ceu-text-muted);
    align-self: center;
}
</style>
