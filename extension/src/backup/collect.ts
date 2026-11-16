import { APP_VERSION } from '@/config';
import type { CtApi } from '@/ct/api';
import { instanceBaseUrl } from '@/ct/client';
import { isOldLayout } from '@/model/layout';
import { OperatorRightsNotEffectiveError, seeAllCategories } from '@/setup/provision/categories';
import { withRightsRetry } from '@/setup/provision/retry';
import type { SetupContext } from '@/setup/facts';
import { authIdOf } from '@/setup/rights';
import { backupFileName, buildBackup, type BackupCategory, type BackupFile } from './format';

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

const VIEW_DATA = { module: 'ctpassstore', key: 'view custom data' } as const;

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
    const authId = authIdOf(VIEW_DATA, await ct.permissionDefinitions());
    await ct.applyPermissions([{ domainType: 'person', domainId: operatorId, operation: 'save', authId, dataId: ids }]);
    await withRightsRetry(
        async () => {
            const held = (await ct.globalPermissions())['view custom data'];
            if (!ids.every((id) => held.includes(id))) throw new OperatorRightsNotEffectiveError(['view custom data']);
        },
        undefined,
        (error) => error instanceof OperatorRightsNotEffectiveError,
    );
    return categories;
}

/** The stored texts of every category of the module that exists, made readable for the operator first (`makeReadable`). */
export interface StoredTexts {
    /** The categories of the module that exist (of those a backup holds). */
    existing: BackupCategory[];
    texts: Partial<Record<BackupCategory, string[]>>;
}

/**
 * Reads the stored texts of every category a backup holds, in the file's order (wizard spec 8.1); the restore reads the
 * instance's current state with it too (8.2 step 2). Adds the operator's read rights first, never revokes any.
 */
export async function readStoredTexts(ct: CtApi, moduleId: number, operatorId: number): Promise<StoredTexts> {
    const categories = await makeReadable(ct, moduleId, operatorId);
    const texts: Partial<Record<BackupCategory, string[]>> = {};
    const existing: BackupCategory[] = [];
    for (const name of BACKUP_CATEGORIES) {
        const category = categories.find((c) => c.name === name);
        if (!category) continue;
        existing.push(name);
        texts[name] = (await withRightsRetry(() => ct.values(moduleId, category.id))).map((entry) => entry.value);
    }
    return { existing, texts };
}

/**
 * Reads every category of the module (wizard spec 8.1) into a backup file. Reading only: the one grant adds rights to
 * the operator and never revokes any. Values are parsed from their stored JSON, duplicates kept in order, ChurchTools
 * IDs left out; a value that isn't JSON stops the backup (`BackupValueError`). `instance` is the ChurchTools host or URL.
 */
export async function collectBackup(ct: CtApi, context: SetupContext, operatorId: number, now: Date, instance: string = instanceBaseUrl()): Promise<BackupFile> {
    const { existing, texts } = await readStoredTexts(ct, context.moduleId, operatorId);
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
    const layout = isOldLayout(content.settings?.[0], existing) ? 'old' : 'v2';
    return buildBackup({ layout, createdAt: now, instance, extensionVersion: APP_VERSION }, content);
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
