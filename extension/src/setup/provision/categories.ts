import type { CtApi } from '@/ct/api';
import { authIdOf, CATEGORY_NAMES, changesFor, dataIdsOf, rowsFor, type CategoryName, type RightIds } from '../rights';
import { withRightsRetry } from './retry';

/** The shorty ChurchTools shows next to each category's name. The extension finds categories by name, never by shorty. */
const SHORTIES: Record<CategoryName, string> = { settings: 'sett', access: 'acc', encryptionSettings: 'eSett', passwordStore: 'pwdSt' };

/**
 * Creates the missing ones of the four categories (wizard spec 5, step 3) and returns the IDs of all of them. Lists
 * first, and again right before each create, so a category that appeared meanwhile (a second tab, a crashed earlier
 * run) is reused and never created twice. Needs `create custom category`; the 403 is the caller's. Limit: the
 * operator sees only categories they hold `view custom category` on, so one they can't see would be created again.
 */
export async function ensureCategories(ct: CtApi, moduleId: number): Promise<{ ids: Record<CategoryName, number>; created: CategoryName[] }> {
    const ids: Partial<Record<CategoryName, number>> = {};
    const created: CategoryName[] = [];
    let known = await ct.categories(moduleId);
    for (const name of CATEGORY_NAMES) {
        let id = known.find((c) => c.name === name)?.id;
        if (id === undefined) {
            known = await ct.categories(moduleId);
            id = known.find((c) => c.name === name)?.id;
        }
        if (id === undefined) {
            id = (await ct.createCategory(moduleId, { name, shorty: SHORTIES[name] })).id;
            created.push(name);
        }
        ids[name] = id;
    }
    return { ids: ids as Record<CategoryName, number>, created };
}

/** O1 did not become effective: the operator can't read or write the categories they just created. Names the rights, no secrets. */
export class OperatorRightsNotEffectiveError extends Error {
    missing: string[];
    constructor(missing: string[]) {
        super(`The operator's rights are not effective after granting them: ${missing.join(', ')}`);
        this.name = 'OperatorRightsNotEffectiveError';
        this.missing = missing;
    }
}

/** The O1 rows whose categories the operator doesn't hold (all of the row's categories, or `-1` = all, count). */
async function missingRights(ct: CtApi, operatorId: number, ids: RightIds): Promise<string[]> {
    const origins = await ct.permissionOrigins(operatorId);
    const missing: string[] = [];
    for (const row of rowsFor('operator')) {
        const wanted = dataIdsOf(row, ids) ?? [];
        const value = origins.find((o) => o.authId === authIdOf(row, ids.catalog))?.effectiveValue;
        const held = Array.isArray(value) && (value.includes(-1) || wanted.every((id) => value.includes(id)));
        if (!held) missing.push(row.key);
    }
    return missing;
}

/**
 * Grants the operator O1 (the five rights on all four categories) with one bulk call, then reads the effective rights
 * back: ChurchTools answers 204 for a person or right it ignores, and caches rights for a few seconds. The read is
 * repeated with `withRightsRetry`'s waits; if O1 is still not effective, `OperatorRightsNotEffectiveError`.
 */
export async function grantOperator(ct: CtApi, operatorId: number, ids: RightIds): Promise<void> {
    await ct.applyPermissions(changesFor('operator', { kind: 'person', personId: operatorId }, ids));
    await withRightsRetry(
        async () => {
            const missing = await missingRights(ct, operatorId, ids);
            if (missing.length > 0) throw new OperatorRightsNotEffectiveError([...new Set(missing)]);
        },
        undefined,
        (error) => error instanceof OperatorRightsNotEffectiveError,
    );
}
