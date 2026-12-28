<script setup lang="ts">
/**
 * „Sicherung zurückspielen“ (wizard spec 8.2, 8.3; operators only), the steps of the restore on the backup page:
 * 1. the file: refused above 20 MB before it is read (`File.size`), then `readBackup` checks every value; anything
 *    invalid stops here, before any write, naming the first problem; so does a `settings` or `access` value the store
 *    would refuse as a new value over the current one (`planRestore`'s `refusal`);
 * 2. the comparison per category (now / from the file, or unchanged; „umgewandelt von Version n“), and a warning
 *    naming both hosts when the file is of another instance; for a layout-2 file with `access` what changes there
 *    (groups, service user, machine clients by name: `RestoreAccess`), for one without it that no
 *    group rights are checked; and the key fingerprints of the file and now when the restore writes the key;
 * 3. the confirmations: the typed host of this instance when anything exists, its own confirmation when the public key
 *    differs (naming the entries that become unreadable), and the warning dialog of „Backend & Status“ when
 *    `backendUrl` changes;
 * 4./5. the operator check, then `executeRestore` (categories, O1, the writes in order, throttled) with a progress bar;
 * 6. a layout-2 restore goes on with the rights and the self-check (`RestoreRights`); an old-layout one (only with the
 *    migration's support, `OUTDATED_BACKUP`) ends in `outdated-installation`. When this tab started in
 *    `outdated-installation` already, the support's hand-off opens the migration with its backup step done (spec 8.3:
 *    the restored file is the backup; the mark is kept in memory only). Otherwise only a page load brings the
 *    migration, which then asks for its own backup.
 * The current state is read with the operator's read rights added first (as the backup does). No value is ever
 * logged or kept beyond the page.
 */
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { confirmBackendUrlChange } from '../admin/backend-url-confirm';
import { useServices } from '../app/services';
import { useAppState } from '../app/useAppState';
import { instanceBaseUrl } from 'ct-utils';
import { bareUrl, type AccessV2 } from '../model/schemas';
import { loadContext, loadOperator, type SetupContext } from '../setup/facts';
import { CATEGORY_NAMES } from '../setup/rights';
import { Banner, Field, Pill, StatusLine, useConfirm } from 'ct-extension-utils';
import { readStoredTexts } from './collect';
import { MAX_TEXT_LENGTH, readBackup, type BackupCategory, type BackupProblem, type ParsedBackup } from './format';
import { OUTDATED_BACKUP } from './outdated';
import { planRestore, type CurrentState, type KeyShown, type RestorePlan, type RestoreRefusal } from './plan';
import RestoreAccess from './RestoreAccess.vue';
import { executeRestore, RestoreError } from './restore';
import RestoreRights from './RestoreRights.vue';
import { failureText, reasonText } from '@/wizard/failure';

/** Wizard spec 8.2 step 1: at most 20 MB, checked on the file's size before it is read. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

const { t } = useI18n();
const services = useServices();
const confirm = useConfirm();
const app = useAppState();
const router = useRouter();

type Phase = 'pick' | 'reading' | 'planned' | 'writing' | 'done';
const phase = ref<Phase>('pick');
const error = ref<string | null>(null);
const file = shallowRef<ParsedBackup | null>(null);
const plan = shallowRef<RestorePlan | null>(null);
const current = shallowRef<CurrentState | null>(null);
const context = shallowRef<SetupContext | null>(null);
const typedHost = ref('');
const keyConfirmed = ref(false);
/** `RestoreAccess` has looked up every name it shows. */
const accessSettled = ref(false);
const progress = ref({ done: 0, total: 0 });
let alive = true;
onBeforeUnmount(() => (alive = false));

function reset(): void {
    error.value = null;
    file.value = null;
    plan.value = null;
    current.value = null;
    typedHost.value = '';
    keyConfirmed.value = false;
    accessSettled.value = false;
    progress.value = { done: 0, total: 0 };
}

function problemText(problem: BackupProblem): string {
    switch (problem.kind) {
        case 'not-json':
            return t('backup.restore.notJson');
        case 'not-a-backup':
            return t('backup.restore.notBackup');
        case 'newer-format':
        case 'newer-schema':
            return t('backup.restore.newer');
        case 'unsupported-format':
            return t('backup.restore.unsupportedFormat');
        case 'invalid':
            if (problem.category === undefined) return t('backup.restore.invalid');
            if (problem.duplicates) return t('backup.restore.invalidDuplicates', { category: problem.category });
            if (problem.index === undefined) return t('backup.restore.invalidCategory', { category: problem.category });
            return t('backup.restore.invalidValue', { category: problem.category, n: problem.index + 1 });
    }
}

function refusalText(refusal: RestoreRefusal): string {
    const { category, problem } = refusal;
    switch (problem.key) {
        case 'backendUrl-invisible':
            return t('backup.restore.refused.backendUrlInvisible', { category });
        case 'backendUrl-host':
            return t('backup.restore.refused.backendUrlHost', { category });
        case 'clientName-bidi':
            return t('backup.restore.refused.clientNameBidi', { category, id: problem.clientId });
        case 'revision':
            return t('backup.restore.refused.revision', { category });
        case 'too-large':
            return t('backup.restore.refused.tooLarge', { category });
    }
}

/** A stored value as JSON; one that isn't stays as its text (it is counted and replaced, never read further). */
function parseStored(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return text;
    }
}

async function isOperator(ctx: SetupContext): Promise<boolean> {
    return (await loadOperator(services.ct, ctx.me.id)).operator;
}

async function onPick(event: Event): Promise<void> {
    if (phase.value === 'reading' || phase.value === 'writing') return;
    reset();
    phase.value = 'pick';
    const picked = (event.target as HTMLInputElement).files?.[0];
    if (!picked) return;
    if (picked.size > MAX_FILE_BYTES) {
        error.value = t('backup.restore.tooLarge');
        return;
    }
    phase.value = 'reading';
    try {
        const text = await picked.text();
        if (!alive) return;
        if (text.length > MAX_TEXT_LENGTH) {
            error.value = t('backup.restore.tooLarge');
            return;
        }
        const read = readBackup(text, OUTDATED_BACKUP);
        if (!read.ok) {
            error.value = problemText(read.problem);
            return;
        }
        const { ct } = services;
        const ctx = await loadContext(ct);
        if (!(await isOperator(ctx))) {
            if (alive) error.value = t('state.needsOperator');
            return;
        }
        const stored = await readStoredTexts(ct, ctx.moduleId, ctx.me.id, OUTDATED_BACKUP);
        const categories: Partial<Record<BackupCategory, unknown[]>> = {};
        for (const name of stored.existing) categories[name] = (stored.texts[name] ?? []).map(parseStored);
        const state: CurrentState = {
            instance: services.ctBaseUrl ?? instanceBaseUrl(),
            categories,
            missingCategories: CATEGORY_NAMES.filter((name) => !stored.existing.includes(name)),
        };
        if (!alive) return;
        const planned = planRestore(read.file, state, OUTDATED_BACKUP);
        // A value the store would refuse as new: refused here, before any write (the plan has none either).
        if (planned.refusal) {
            error.value = refusalText(planned.refusal);
            return;
        }
        context.value = ctx;
        current.value = state;
        file.value = read.file;
        plan.value = planned;
    } catch (e) {
        if (alive) error.value = failureText(t, e, 'backup.restore.readFailed');
    } finally {
        if (alive && phase.value === 'reading') phase.value = plan.value ? 'planned' : 'pick';
    }
}

const hostOk = computed(() => !plan.value?.needsTypedHost || typedHost.value.trim().toLowerCase() === plan.value.currentInstance);
const keyOk = computed(() => !plan.value?.keyChange || keyConfirmed.value);
/**
 * When `access` changes (another group or service user, an open group change, a machine client added or changed), the restore starts
 * only after the names of what changes are shown (each looked up, or „unbekannt“).
 */
const accessOk = computed(() => {
    const change = plan.value?.accessChange;
    if (!change) return true;
    const changes = change.groups.some((g) => g.differs) || change.serviceUser.differs || change.pending.brought !== null || change.pending.dropped.length > 0 || change.clients.added.length > 0 || change.clients.changed.length > 0;
    return !changes || accessSettled.value;
});
const ready = computed(() => phase.value === 'planned' && plan.value !== null && hostOk.value && keyOk.value && accessOk.value);

const keyText = (key: KeyShown): string => (key.state === 'ok' ? key.fingerprint : t(key.state === 'none' ? 'backup.restore.keyNone' : 'backup.restore.keyInvalid'));

const convertedFrom = (category: BackupCategory): number | null => plan.value?.converted.find((c) => c.category === category)?.fromSchema ?? null;

function stoppedText(e: unknown): string {
    if (e instanceof RestoreError) {
        // A failed operator check has no cause; anything else names it.
        const why = e.cause === undefined ? '' : ` ${reasonText(t, e.cause)}`;
        if (e.reason === 'prepare') return `${t('backup.restore.prepareFailed')}${why} ${t('backup.restore.again')}`;
        const stopped = t('backup.restore.stopped', { category: e.category, n: e.written });
        const operator = e.reason === 'recheck' && e.cause === undefined ? ` ${t('state.needsOperator')}` : '';
        return `${stopped}${operator}${why} ${t('backup.restore.again')}`;
    }
    return `${t('backup.restore.failed')} ${reasonText(t, e)} ${t('backup.restore.again')}`;
}

async function run(): Promise<void> {
    const chosen = plan.value;
    const ctx = context.value;
    if (!ready.value || !chosen || !ctx) return;
    if (chosen.backendUrlChange) {
        const { from, to } = chosen.backendUrlChange;
        if (!(await confirmBackendUrlChange(confirm, t, to, from))) return;
        if (!alive || plan.value !== chosen) return;
    }
    phase.value = 'writing';
    error.value = null;
    try {
        // W3 right before the writes, and again before each category (`executeRestore`).
        if (!(await isOperator(ctx))) {
            if (alive) {
                error.value = t('state.needsOperator');
                phase.value = 'planned';
            }
            return;
        }
        await executeRestore(
            services.ct,
            ctx,
            ctx.me.id,
            chosen,
            (done, total) => {
                if (alive) progress.value = { done, total };
            },
            () => isOperator(ctx),
            OUTDATED_BACKUP,
        );
        if (!alive) return;
        // A layout-2 restore: the pages follow the restored settings at once (the address and client of startup stay;
        // a new address takes effect with the next page load, as on „Backend & Status“).
        if (chosen.layout === 'v2') await app.reloadSettings();
        if (alive) phase.value = 'done';
    } catch (e) {
        if (!alive) return;
        error.value = stoppedText(e);
        phase.value = 'planned';
    }
}

const field = (value: unknown, key: string): unknown =>
    typeof value === 'object' && value !== null && !Array.isArray(value) && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;

/** What `access` holds after the restore: the file's (checked against the schema); none when the file has none. */
const restoredAccess = computed<AccessV2 | null>(() => (file.value?.categories.access?.[0] as AccessV2 | undefined) ?? null);
/** The backend address after the restore: the file's settings, or the current ones when the file has none. */
const restoredBackendUrl = computed<string | null>(() => {
    const settings = file.value?.categories.settings ?? current.value?.categories.settings;
    return bareUrl(field(settings?.[0], 'backendUrl'));
});

/**
 * Only a page load follows what `reloadSettings` can't: an old-layout restore (now `outdated-installation`), a changed
 * backend address, or an app that wasn't running normally (e.g. `setup-needed` after a reinstall).
 */
const needsReload = computed(() => plan.value?.layout === 'old' || plan.value?.backendUrlChange != null || (app.state.value !== 'user' && app.state.value !== 'admin'));

/** An old-layout restore while this tab is in `outdated-installation`: the migration can start without a page load. */
const migrationNow = computed(() => plan.value?.layout === 'old' && app.state.value === 'outdated-installation');

function startMigration(): void {
    OUTDATED_BACKUP?.startAfterRestore();
    void router.push('/');
}

function reloadPage(): void {
    if (services.reloadPage) services.reloadPage();
    else window.location.reload();
}
</script>

<template>
    <section class="cps-restore">
        <h2>{{ t('backup.restore.title') }}</h2>
        <p>{{ t('backup.restore.intro') }}</p>
        <Banner kind="info">
            <p>{{ t('backup.restore.cronWindow') }}</p>
        </Banner>
        <Field
            v-if="phase !== 'writing' && phase !== 'done'"
            id="cps-restore-file"
            v-slot="{ id, describedby, invalid }"
            :label="t('backup.restore.file')"
        >
            <input
                :id="id"
                type="file"
                accept="application/json,.json"
                :aria-describedby="describedby"
                :aria-invalid="invalid"
                :disabled="phase === 'reading'"
                @change="onPick"
            >
        </Field>
        <StatusLine
            v-if="phase === 'reading'"
            kind="loading"
            :text="t('backup.restore.reading')"
        />
        <template v-if="plan && phase !== 'done'">
            <h3>{{ t('backup.restore.compare') }}</h3>
            <table class="cps-restore__compare">
                <thead>
                    <tr>
                        <th scope="col">
                            {{ t('backup.restore.category') }}
                        </th>
                        <th scope="col">
                            {{ t('backup.restore.now') }}
                        </th>
                        <th scope="col">
                            {{ t('backup.restore.fromFile') }}
                        </th>
                    </tr>
                </thead>
                <tbody>
                    <tr
                        v-for="row in plan.comparison"
                        :key="row.category"
                    >
                        <td>{{ t(`backup.restore.categories.${row.category}`) }}</td>
                        <td>{{ row.current }}</td>
                        <td>
                            {{ row.file === null ? t('backup.restore.unchanged') : row.file }}
                            <span
                                v-if="convertedFrom(row.category) !== null"
                                class="cps-restore__converted"
                            >{{ t('backup.restore.converted', { n: convertedFrom(row.category) }) }}</span>
                        </td>
                    </tr>
                </tbody>
            </table>
            <RestoreAccess
                v-if="plan.accessChange"
                :change="plan.accessChange"
                @settled="accessSettled = true"
            />
            <p
                v-if="plan.accessMissing"
                class="cps-restore__no-access"
            >
                {{ t('backup.restore.noAccess') }}
            </p>
            <p
                v-if="plan.markerKept && OUTDATED_BACKUP"
                class="cps-restore__marker-kept"
            >
                {{ t(OUTDATED_BACKUP.texts.markerKept) }}
            </p>
            <div
                v-if="plan.keyFingerprints"
                class="cps-restore__key-fingerprints"
            >
                <p>
                    {{ t('backup.restore.keyTitle') }}
                    <Pill
                        v-if="plan.keyFingerprints.differs"
                        kind="warning"
                    >
                        {{ t('backup.restore.differs') }}
                    </Pill>
                </p>
                <p>
                    {{ t('backup.restore.now') }}: <code class="cps-restore__now">{{ keyText(plan.keyFingerprints.current) }}</code>
                    · {{ t('backup.restore.fromFile') }}: <code class="cps-restore__file">{{ keyText(plan.keyFingerprints.file) }}</code>
                </p>
            </div>
            <Banner
                v-if="plan.otherInstance"
                kind="warning"
            >
                <p>{{ t('backup.restore.otherInstance', { file: plan.fileInstance, current: plan.currentInstance }) }}</p>
            </Banner>
            <div
                v-if="plan.keyChange"
                class="cps-restore__key"
            >
                <Banner kind="warning">
                    <p>{{ t('backup.restore.keyChange', { n: plan.keyChange.unreadable }) }}</p>
                </Banner>
                <label>
                    <input
                        v-model="keyConfirmed"
                        type="checkbox"
                        :disabled="phase !== 'planned'"
                    >
                    {{ t('backup.restore.keyConfirm') }}
                </label>
            </div>
            <div
                v-if="plan.needsTypedHost"
                class="cps-restore__host"
            >
                <Field
                    id="cps-restore-host"
                    v-slot="{ id, describedby, invalid }"
                    :label="t('backup.restore.typeHost', { host: plan.currentInstance })"
                >
                    <input
                        :id="id"
                        v-model="typedHost"
                        type="text"
                        autocomplete="off"
                        spellcheck="false"
                        :aria-describedby="describedby"
                        :aria-invalid="invalid"
                        :disabled="phase !== 'planned'"
                    >
                </Field>
            </div>
        </template>
        <template v-if="phase === 'writing' || phase === 'done'">
            <StatusLine
                v-if="phase === 'writing'"
                kind="loading"
                :text="t('backup.restore.writing')"
            />
            <progress
                class="cps-restore__progress"
                :value="progress.done"
                :max="Math.max(progress.total, 1)"
            />
            <p>{{ t('backup.restore.progress', { done: progress.done, total: progress.total }) }}</p>
        </template>
        <Banner
            v-if="error"
            kind="error"
        >
            <p>{{ error }}</p>
        </Banner>
        <div
            v-if="plan && phase !== 'done'"
            class="ceu-form-actions"
        >
            <button
                type="button"
                class="ceu-btn ceu-btn--primary"
                :disabled="!ready"
                @click="run"
            >
                {{ t('backup.restore.start') }}
            </button>
        </div>
        <template v-if="phase === 'done' && plan && context">
            <Banner kind="info">
                <p>{{ t('backup.restore.done') }}</p>
            </Banner>
            <Banner
                v-if="plan.layout === 'old'"
                kind="info"
            >
                <p v-if="OUTDATED_BACKUP">
                    {{ t(OUTDATED_BACKUP.texts.restored) }}
                </p>
                <div
                    v-if="migrationNow && OUTDATED_BACKUP"
                    class="ceu-form-actions"
                >
                    <button
                        type="button"
                        class="ceu-btn ceu-btn--primary"
                        @click="startMigration"
                    >
                        {{ t(OUTDATED_BACKUP.texts.startMigration) }}
                    </button>
                </div>
            </Banner>
            <RestoreRights
                v-else
                :access="restoredAccess"
                :backend-url="restoredBackendUrl"
                :context="context"
                :recheck="() => isOperator(context!)"
            />
            <p v-if="needsReload && !migrationNow">
                {{ t('backup.restore.reloadHint') }}
            </p>
            <div
                v-if="needsReload && !migrationNow"
                class="ceu-form-actions"
            >
                <button
                    type="button"
                    class="ceu-btn"
                    @click="reloadPage"
                >
                    {{ t('backup.restore.reload') }}
                </button>
            </div>
        </template>
    </section>
</template>

<style scoped>
.cps-restore {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-3);
}
.cps-restore h2,
.cps-restore h3,
.cps-restore p {
    margin: 0;
}
.cps-restore__compare {
    border-collapse: collapse;
    width: 100%;
}
.cps-restore__compare th,
.cps-restore__compare td {
    padding: var(--ceu-space-1) var(--ceu-space-2);
    text-align: start;
    border-bottom: 1px solid var(--ceu-divider);
}
.cps-restore__converted {
    display: block;
    font-size: var(--ceu-size-sm);
    color: var(--ceu-text-muted);
}
.cps-restore__key,
.cps-restore__key-fingerprints,
.cps-restore__host {
    display: flex;
    flex-direction: column;
    gap: var(--ceu-space-2);
}
.cps-restore__progress {
    width: 100%;
}
</style>
