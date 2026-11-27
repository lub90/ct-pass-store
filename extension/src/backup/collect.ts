import { APP_VERSION } from '@/config';
import { instanceBaseUrl, type CtApi } from 'ct-utils';
import { isOutdatedLayout } from '@/model/layout';
import { grantCategoryRights, seeAllCategories } from '@/setup/provision/categories';
import { withRightsRetry } from '@/setup/provision/retry';
import { CATEGORY_NAMES } from '@/setup/rights';
import type { SetupContext } from '@/setup/facts';
import { backupFileName, buildBackup, readBackup, type BackupCategory, type BackupFile, type BackupLayout } from './format';
import type { OutdatedBackup } from './outdated';

/** A stored value is not JSON: the backup stops rather than leave data out. Names the category, never the value. */
export class BackupValueError extends Error {
    category: BackupCategory;
    constructor(category: BackupCategory) {
        super(`A stored value of the category ${category} is not valid JSON`);
        this.name = 'BackupValueError';
        this.category = category;
    }
}

/**
 * The collected file would be refused by the restore's own reader (`readBackup`, security review F5 / I3), so it is
 * not handed out. `category`: the first category that doesn't fit (none: the header); `duplicates`: it holds several
 * differing values; `outdatedText`: the i18n key of the support's own text for an old file it can't restore (its
 * `halfMigrated`, e.g. an outdated installation converted only half-way), else `null`. Names the category, never a value.
 */
export class BackupUnreadableError extends Error {
    category: BackupCategory | undefined;
    duplicates: boolean;
    outdatedText: string | null;
    layout: BackupLayout;
    constructor(layout: BackupLayout, category: BackupCategory | undefined, duplicates: boolean, outdatedText: string | null) {
        super(`The backup would be refused by the restore${category === undefined ? '' : ` (category ${category})`}`);
        this.name = 'BackupUnreadableError';
        this.layout = layout;
        this.category = category;
        this.duplicates = duplicates;
        this.outdatedText = outdatedText;
    }
}

/** The installation has the old layout and no migration's support is there to collect its backup. Names nothing. */
export class OutdatedInstallationError extends Error {
    constructor() {
        super('The installation has an outdated layout and no support to collect its backup');
        this.name = 'OutdatedInstallationError';
    }
}

/**
 * Makes the categories `wanted` of the module readable for the operator: the view-all grant (`view custom category`
 * with `dataId` `-1`, wizard spec 3.2, so the list shows all of them), then `view custom data` on each that exists,
 * one bulk call that only adds. Read back from the effective rights, since ChurchTools answers 204 for what it ignores
 * and caches rights for a few seconds. Returns every category of the module, `wanted` or not.
 */
async function makeReadable(ct: CtApi, moduleId: number, operatorId: number, wanted: readonly string[]): Promise<{ id: number; name: string }[]> {
    await seeAllCategories(ct);
    const all = await ct.categories(moduleId);
    const ids = all.filter((c) => wanted.includes(c.name)).map((c) => c.id);
    if (ids.length > 0) await grantCategoryRights(ct, operatorId, ids, ['view custom data']);
    return all;
}

/** The stored texts of every category of the module that exists, made readable for the operator first (`makeReadable`). */
export interface StoredTexts {
    /** The categories of the module that exist (of those read). */
    existing: BackupCategory[];
    texts: Partial<Record<BackupCategory, string[]>>;
    /** The `settings` value with the highest value ID (the one the store, startup and the migration read). */
    newestSettings?: string;
    /** Every category name of the module, read or not (for the layout decision, `isOutdatedLayout`). */
    names: string[];
}

/**
 * Reads the stored texts of the four categories, plus the marker of `outdated` when given, in the file's order (wizard
 * spec 8.1); the restore reads the instance's current state with it too (8.2 step 2). Adds the operator's read rights
 * on those first, never revokes any.
 */
export async function readStoredTexts(ct: CtApi, moduleId: number, operatorId: number, outdated?: Pick<OutdatedBackup, 'marker'>): Promise<StoredTexts> {
    const read: readonly BackupCategory[] = outdated ? [...CATEGORY_NAMES, outdated.marker.name] : CATEGORY_NAMES;
    const categories = await makeReadable(ct, moduleId, operatorId, read);
    const texts: Partial<Record<BackupCategory, string[]>> = {};
    const existing: BackupCategory[] = [];
    let newestSettings: string | undefined;
    for (const name of read) {
        const category = categories.find((c) => c.name === name);
        if (!category) continue;
        existing.push(name);
        const values = await withRightsRetry(() => ct.values(moduleId, category.id));
        texts[name] = values.map((entry) => entry.value);
        if (name === 'settings') newestSettings = values.reduce<(typeof values)[number] | undefined>((a, b) => (a === undefined || b.id > a.id ? b : a), undefined)?.value;
    }
    return { existing, texts, names: categories.map((c) => c.name), ...(newestSettings !== undefined && { newestSettings }) };
}

/**
 * Reads every category of the module (wizard spec 8.1) into a backup file. Reading only: the one grant adds rights to
 * the operator and never revokes any. Values are parsed from their stored JSON, duplicates kept in order, ChurchTools
 * IDs left out; a value that isn't JSON stops the backup (`BackupValueError`). `instance` is the ChurchTools host or URL.
 *
 * The layout is decided by `isOutdatedLayout` on the highest-ID `settings` value and the module's category names, as
 * at startup and in the migration (F4, F5). An outdated installation is collected only through the migration's support
 * `outdated` (its marker read, its `absent` categories left out, so a backup taken in the middle of the migration stays
 * restorable); without it, `OutdatedInstallationError` before any file is built. The file is checked by the restore's
 * reader before it is returned: one it would refuse is a `BackupUnreadableError`.
 */
export async function collectBackup(
    ct: CtApi,
    context: SetupContext,
    operatorId: number,
    now: Date,
    instance: string = instanceBaseUrl(),
    outdated?: OutdatedBackup,
): Promise<BackupFile> {
    const { existing, texts, newestSettings, names } = await readStoredTexts(ct, context.moduleId, operatorId, outdated);
    const content: Partial<Record<BackupCategory, unknown[]>> = {};
    for (const name of existing) {
        content[name] = (texts[name] ?? []).map((text) => {
            try {
                return JSON.parse(text) as unknown;
            } catch {
                throw new BackupValueError(name);
            }
        });
    }
    // Every value parsed above, so the newest one is JSON.
    const newest: unknown = newestSettings === undefined ? undefined : JSON.parse(newestSettings);
    const layout = isOutdatedLayout(newest, names) ? 'old' : 'v2';
    // The support that serves this file: set for an old file only (without it, no old file is built).
    let support: OutdatedBackup | null = null;
    if (layout === 'old') {
        if (!outdated) throw new OutdatedInstallationError();
        support = outdated;
        for (const name of support.absent) delete content[name];
    }
    const file = buildBackup({ layout, createdAt: now, instance, extensionVersion: APP_VERSION }, content);
    // The restore's own check (F5, I3): a file it would refuse is never handed out, by any caller.
    const check = readBackup(JSON.stringify(file), outdated);
    if (!check.ok) {
        const outdatedText = support !== null && support.halfMigrated(newest) ? support.texts.halfMigrated : null;
        throw new BackupUnreadableError(layout, check.problem.category, check.problem.duplicates === true, outdatedText);
    }
    return file;
}

/** Hands the file to the browser as a download (Blob, object URL), and revokes the URL afterwards. */
export function downloadBackup(file: BackupFile): void {
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = backupFileName(file.instance, new Date(file.createdAt));
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.append(link);
    link.click();
    link.remove();
    // After the click has handed the file to the browser.
    setTimeout(() => URL.revokeObjectURL(url), 0);
}
