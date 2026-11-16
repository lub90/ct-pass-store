import { bareUrl, SCHEMA_VERSION } from '@/model/schemas';
import type { BackupCategory, BackupLayout, ParsedBackup } from './format';

/** What the instance holds now: the parsed values per category, and the categories that don't exist (yet). */
export interface CurrentState {
    /** The instance's host, or a URL of it. */
    instance: string;
    categories: Partial<Record<BackupCategory, unknown[]>>;
    missingCategories: BackupCategory[];
}

export interface CategoryComparison {
    category: BackupCategory;
    /** Values stored now (0 if the category is missing). */
    current: number;
    /** Values the restore writes (`0`: the category is emptied); `null`: no write step touches it, it stays untouched. */
    file: number | null;
}

export interface WriteStep {
    category: BackupCategory;
    /** Number of current values that are deleted first. */
    deleteCount: number;
    values: unknown[];
}

export interface RestorePlan {
    comparison: CategoryComparison[];
    otherInstance: boolean;
    /** Hosts (lower case) for the warning text. */
    fileInstance: string;
    currentInstance: string;
    needsTypedHost: boolean;
    backendUrlChange: { from: string | null; to: string | null } | null;
    /** `unreadable`: stored password entries that the restored key can't decrypt. */
    keyChange: { unreadable: number } | null;
    converted: { category: BackupCategory; fromSchema: number }[];
    writes: WriteStep[];
    layout: BackupLayout;
}

const ALL: readonly BackupCategory[] = ['settings', 'access', 'encryptionSettings', 'passwordStore', 'setupCompleted'];
const ORDER: Record<BackupLayout, readonly BackupCategory[]> = {
    v2: ['encryptionSettings', 'passwordStore', 'access', 'settings'],
    old: ['encryptionSettings', 'passwordStore', 'setupCompleted', 'settings'],
};

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const field = (value: unknown, key: string): unknown => (isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined);

function hostnameOf(instance: string): string {
    const text = instance.trim();
    try {
        return new URL(text.includes('://') ? text : `https://${text}`).hostname.toLowerCase();
    } catch {
        return text.toLowerCase();
    }
}

export function planRestore(file: ParsedBackup, current: CurrentState): RestorePlan {
    const inFile = (c: BackupCategory): unknown[] | undefined => file.categories[c];
    const now = (c: BackupCategory): unknown[] => current.categories[c] ?? [];

    const pair = inFile('encryptionSettings') !== undefined || inFile('passwordStore') !== undefined;
    const writes: WriteStep[] = [];
    for (const category of ORDER[file.layout]) {
        const values = inFile(category);
        const planned = values !== undefined || (pair && (category === 'encryptionSettings' || category === 'passwordStore'));
        if (planned) writes.push({ category, deleteCount: now(category).length, values: values ?? [] });
    }
    if (file.layout === 'v2' && now('setupCompleted').length > 0) {
        writes.push({ category: 'setupCompleted', deleteCount: now('setupCompleted').length, values: [] });
    }

    if (file.layout === 'old' && now('access').length > 0) {
        writes.push({ category: 'access', deleteCount: now('access').length, values: [] });
    }

    // What each category gets: the values of its write step (also an empty one: the pair rule, or a delete-only step),
    // `null` only when no step touches it.
    const comparison: CategoryComparison[] = [];
    for (const category of ALL) {
        const here = current.categories[category];
        const step = writes.find((w) => w.category === category);
        if (here === undefined && step === undefined) continue;
        comparison.push({ category, current: here?.length ?? 0, file: step ? step.values.length : null });
    }

    let backendUrlChange: RestorePlan['backendUrlChange'] = null;
    const fileSettings = inFile('settings');
    if (fileSettings !== undefined) {
        const from = bareUrl(field(now('settings')[0], 'backendUrl'));
        const to = bareUrl(field(fileSettings[0], 'backendUrl'));
        if (from !== to) backendUrlChange = { from, to };
    }

    let keyChange: RestorePlan['keyChange'] = null;
    const fileKey = field(inFile('encryptionSettings')?.[0], 'publicKey');
    const currentKey = field(now('encryptionSettings')[0], 'publicKey');
    if (typeof fileKey === 'string' && typeof currentKey === 'string' && fileKey.trim() !== currentKey.trim()) {
        keyChange = { unreadable: now('passwordStore').length };
    }

    const converted: RestorePlan['converted'] = [];
    if (file.layout === 'v2') {
        for (const category of ['settings', 'access'] as const) {
            let lowest: number | null = null;
            for (const value of inFile(category) ?? []) {
                const schema = field(value, 'schema');
                if (typeof schema === 'number' && schema < SCHEMA_VERSION && (lowest === null || schema < lowest)) lowest = schema;
            }
            if (lowest !== null) converted.push({ category, fromSchema: lowest });
        }
    }

    const fileInstance = hostnameOf(file.instance);
    const currentInstance = hostnameOf(current.instance);
    return {
        comparison,
        otherInstance: fileInstance !== currentInstance,
        fileInstance,
        currentInstance,
        needsTypedHost: ALL.some((c) => now(c).length > 0),
        backendUrlChange,
        keyChange,
        converted,
        writes,
        layout: file.layout,
    };
}
