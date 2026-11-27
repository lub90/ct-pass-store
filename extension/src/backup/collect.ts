import { APP_VERSION } from '@/config';
import { instanceBaseUrl, type CtApi } from 'ct-utils';
import { isCurrentLayoutSettings, isOutdatedLayout } from '@/model/layout';
import { grantCategoryRights, seeAllCategories } from '@/setup/provision/categories';
import { withRightsRetry } from '@/setup/provision/retry';
import type { SetupContext } from '@/setup/facts';
import { backupFileName, buildBackup, readBackup, type BackupCategory, type BackupFile, type BackupLayout } from './format';
import { OUTDATED_BACKUP } from './outdated';

/** The categories a backup holds, in the order of the file. `setupCompleted` only on an old instance. */
const BACKUP_CATEGORIES: readonly BackupCategory[] = ['settings', 'access', 'encryptionSettings', 'passwordStore', 'setupCompleted'];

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
 * differing values; `halfMigrated`: an old-layout instance whose newest `settings` value is already layout 2 (a
 * migration stopped after step 9). Names the category, never a value.
 */
export class BackupUnreadableError extends Error {
    category: BackupCategory | undefined;
    duplicates: boolean;
    halfMigrated: boolean;
    layout: BackupLayout;
    constructor(layout: BackupLayout, category: BackupCategory | undefined, duplicates: boolean, halfMigrated: boolean) {
        super(`The backup would be refused by the restore${category === undefined ? '' : ` (category ${category})`}`);
        this.name = 'BackupUnreadableError';
        this.layout = layout;
        this.category = category;
        this.duplicates = duplicates;
        this.halfMigrated = halfMigrated;
    }
}

/**
 * Makes every existing category of the module readable for the operator (ruling C2): the view-all grant of W13 (so
 * the list shows all of them), then `view custom data` on each, one bulk call that only adds. Read back from the
 * effective rights, since ChurchTools answers 204 for what it ignores and caches rights for a few seconds.
 */
async function makeReadable(ct: CtApi, moduleId: number, operatorId: number): Promise<{ id: number; name: string }[]> {
    await seeAllCategories(ct);
    const categories = (await ct.categories(moduleId)).filter((c) => (BACKUP_CATEGORIES as readonly string[]).includes(c.name));
    const ids = categories.map((c) => c.id);
    if (ids.length === 0) return [];
    await grantCategoryRights(ct, operatorId, ids, ['view custom data']);
    return categories;
}

/** The stored texts of every category of the module that exists, made readable for the operator first (`makeReadable`). */
export interface StoredTexts {
    /** The categories of the module that exist (of those a backup holds). */
    existing: BackupCategory[];
    texts: Partial<Record<BackupCategory, string[]>>;
    /** The `settings` value with the highest value ID (the one the store, startup and the migration read). */
    newestSettings?: string;
}

/**
 * Reads the stored texts of every category a backup holds, in the file's order (wizard spec 8.1); the restore reads the
 * instance's current state with it too (8.2 step 2). Adds the operator's read rights first, never revokes any.
 */
export async function readStoredTexts(ct: CtApi, moduleId: number, operatorId: number): Promise<StoredTexts> {
    const categories = await makeReadable(ct, moduleId, operatorId);
    const texts: Partial<Record<BackupCategory, string[]>> = {};
    const existing: BackupCategory[] = [];
    let newestSettings: string | undefined;
    for (const name of BACKUP_CATEGORIES) {
        const category = categories.find((c) => c.name === name);
        if (!category) continue;
        existing.push(name);
        const values = await withRightsRetry(() => ct.values(moduleId, category.id));
        texts[name] = values.map((entry) => entry.value);
        if (name === 'settings') newestSettings = values.reduce<(typeof values)[number] | undefined>((a, b) => (a === undefined || b.id > a.id ? b : a), undefined)?.value;
    }
    return { existing, texts, ...(newestSettings !== undefined && { newestSettings }) };
}

/**
 * Reads every category of the module (wizard spec 8.1) into a backup file. Reading only: the one grant adds rights to
 * the operator and never revokes any. Values are parsed from their stored JSON, duplicates kept in order, ChurchTools
 * IDs left out; a value that isn't JSON stops the backup (`BackupValueError`). `instance` is the ChurchTools host or URL.
 *
 * The layout is decided by `isOutdatedLayout` on the highest-ID `settings` value, as at startup and in the migration (F4,
 * F5). An old-layout file leaves `access` out: the old layout has none (the restore's schemas refuse it, and an
 * old-layout restore deletes it), so a backup taken in the middle of the migration stays restorable. The file is
 * checked by the restore's reader before it is returned: one it would refuse is a `BackupUnreadableError`.
 */
export async function collectBackup(ct: CtApi, context: SetupContext, operatorId: number, now: Date, instance: string = instanceBaseUrl()): Promise<BackupFile> {
    const { existing, texts, newestSettings } = await readStoredTexts(ct, context.moduleId, operatorId);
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
    const layout = isOutdatedLayout(newest, existing) ? 'old' : 'v2';
    if (layout === 'old') delete content.access;
    const file = buildBackup({ layout, createdAt: now, instance, extensionVersion: APP_VERSION }, content);
    // The restore's own check (F5, I3): a file it would refuse is never handed out, by any caller.
    const check = readBackup(JSON.stringify(file), OUTDATED_BACKUP);
    if (!check.ok) {
        const halfMigrated = layout === 'old' && isCurrentLayoutSettings(newest);
        throw new BackupUnreadableError(layout, check.problem.category, check.problem.duplicates === true, halfMigrated);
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
