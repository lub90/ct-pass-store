/**
 * What ChurchTools has now, for the migration planner (`MigrationFacts`, wizard spec 7 rule 2): part A's setup facts
 * plus the old layout's state. Read on every page change, reading only. Display and planning only: every write is
 * checked by ChurchTools.
 */
import type { CtApi } from '@/ct/api';
import { CtForbiddenError } from '@/ct/errors';
import type { CtCategory } from '@/ct/types';
import type { AccessV2 } from '@/model/schemas';
import type { ExtensionStore } from '@/store/repository';
import { loadFacts, type SetupContext } from '../setup/facts';
import { machineClientsOf } from './convert';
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

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * A stored `settings` value (parsed) that is layout 2: an object with a numeric `schema` and none of the old layout's
 * person lists. An old value that also carries a `schema` key (Review Focus 1) is still old: it needs the backup and
 * the conversion of step 9. Read by the facts and right before the in-place conversion, so both agree.
 */
export function isLayout2Settings(value: unknown): boolean {
    return isObject(value) && typeof value.schema === 'number' && !('adminUsers' in value) && !('readAccessUsers' in value);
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
    const newest = settings?.[0] === undefined ? null : parsedValue(settings[0]);
    const settingsIsV2 = isLayout2Settings(newest);
    const oldSettings = settingsIsV2 ? null : newest;
    return {
        ...setup,
        // An old value never counts as stored layout-2 settings (e.g. its `backendUrl`), whatever the store reads in it.
        settings: settingsIsV2 ? setup.settings : null,
        oldSettings,
        settingsIsV2,
        setupCompletedExists: listed.some((c) => c.name === 'setupCompleted'),
        machineClientsMoved: settingsIsV2 || machineClientsMovedOf(oldSettings, setup.access),
        encryptionSettingsEmpty: encryption === null ? null : encryption.length === 0,
        passwordStoreHasEntries: entries === null ? null : entries.length > 0,
    };
}
