/**
 * What ChurchTools has now, for the migration planner (`MigrationFacts`, wizard spec 7 rule 2): part A's setup facts
 * plus the old layout's state. Read on every page change, reading only. Display and planning only: every write is
 * checked by ChurchTools.
 */
import { CtForbiddenError, type CtApi, type CtCategory } from 'ct-utils';
import * as v from 'valibot';
import { canonicalJson, collapseIdentical } from '@/backup/format';
import { isCurrentLayoutSettings } from '@/model/layout';
import { SettingsSchema, type AccessV2 } from '@/model/schemas';
import type { ExtensionStore } from '@/store/repository';
import { loadFacts, type SetupContext } from '../setup/facts';
import { convertSettings, machineClientsOf } from './convert';
import type { MigrationFacts } from './plan';

/** The values of a category, `[]` when it doesn't exist, `null` while the operator may not read them (403). */
async function valuesOf(ct: CtApi, moduleId: number, listed: CtCategory[], name: string): Promise<string[] | null> {
    const category = listed.find((c) => c.name === name);
    if (!category) return [];
    try {
        // Highest value ID first, as the store reads a one-value category.
        return (await ct.values(moduleId, category.id)).sort((a, b) => b.id - a.id).map((value) => value.value);
    } catch (error) {
        if (error instanceof CtForbiddenError) return null;
        throw error;
    }
}

/** A stored text parsed as JSON, or the text itself when it isn't JSON. */
export const parsedValue = (text: string): unknown => {
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
};

/**
 * Step 6 is done in ChurchTools once every valid old client is in `access.machineClients` (by `id`). With nothing
 * valid to move it can't tell, so the page is shown (once per session) to list the dropped ones and the ct-radius note.
 */
export function machineClientsMovedOf(oldSettings: unknown, access: AccessV2 | null): boolean {
    const { valid } = machineClientsOf(oldSettings);
    if (access === null || valid.length === 0) return false;
    const stored = new Set(access.machineClients.map((client) => client.id));
    return valid.every((client) => stored.has(client.id));
}

export async function loadMigrationFacts(ct: CtApi, store: ExtensionStore, context: SetupContext): Promise<MigrationFacts> {
    const setup = await loadFacts(ct, store, context);
    const listed = await ct.categories(context.moduleId);
    const [settings, encryption, entries] = await Promise.all([
        valuesOf(ct, context.moduleId, listed, 'settings'),
        valuesOf(ct, context.moduleId, listed, 'encryptionSettings'),
        valuesOf(ct, context.moduleId, listed, 'passwordStore'),
    ]);
    const parsed = (settings ?? []).map(parsedValue);
    const newest = parsed[0] ?? null;
    const settingsIsV2 = isCurrentLayoutSettings(newest);
    const oldSettings = settingsIsV2 ? null : newest;
    const older = parsed.slice(1);
    // I2: identical old duplicates are converted together in step 9; differing ones stop the migration.
    const oldSettingsDiffer = !settingsIsV2 && collapseIdentical(parsed).length > 1;
    let v2Settings = settingsIsV2 ? setup.settings : null;
    // Step 9 replaced the newest value and was interrupted before it deleted the older (old-layout) duplicates: the
    // store sees duplicates, but the migration reads the newest one (step 9 deletes the rest when it runs again). The
    // newest counts as the migration's own only when it is exactly what step 9 writes: the older values all identical,
    // convertible, and the newest equal to their conversion plus a non-empty `oauthClientId` (any key order). Anything
    // else (e.g. a planted `backendUrl` or a changed field) leaves `settings` unread, so `settingsTampered` applies (r2).
    if (settingsIsV2 && v2Settings === null && setup.categories.settings && older.length > 0 && !older.some(isCurrentLayoutSettings) && collapseIdentical(older).length === 1) {
        const converted = convertSettings(older[0]);
        const read = v.safeParse(SettingsSchema, newest);
        const oauthClientId = read.success ? read.output.oauthClientId : undefined;
        if (converted.ok && oauthClientId && canonicalJson(newest) === canonicalJson({ ...converted.settings, oauthClientId })) {
            v2Settings = { oauthClientId };
        }
    }
    // N2: an `access` category that exists while the operator's rights on it (O1) aren't effective yet reads as nothing;
    // that is not the same as missing. (`settings` is no such sign: before step 4 the operator never holds O1 on it.)
    const accessUnreadable = listed.some((c) => c.name === 'access') && !setup.categories.access;
    return {
        ...setup,
        // An old value never counts as stored layout-2 settings (e.g. its `backendUrl`), whatever the store reads in it.
        settings: v2Settings,
        oldSettingsDiffer,
        accessUnreadable,
        oldSettings,
        settingsIsV2,
        setupCompletedExists: listed.some((c) => c.name === 'setupCompleted'),
        machineClientsMoved: settingsIsV2 || machineClientsMovedOf(oldSettings, setup.access),
        encryptionSettingsEmpty: encryption === null ? null : encryption.length === 0,
        passwordStoreHasEntries: entries === null ? null : entries.length > 0,
    };
}
