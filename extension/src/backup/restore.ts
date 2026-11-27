import type { CtApi } from 'ct-utils';
import { ensureCategories, grantOperator } from '@/setup/provision/categories';
import { withRightsRetry } from '@/setup/provision/retry';
import type { SetupContext } from '@/setup/facts';
import { CATEGORY_NAMES } from '@/setup/rights';
import type { BackupCategory } from './format';
import type { OutdatedBackup } from './outdated';
import type { RestorePlan } from './plan';
import { throttle } from './throttle';

/** ChurchTools allows ~600 requests per minute; the restore starts at most this many per second. */
const PER_SECOND = 9;

/**
 * The restore stopped (wizard spec 8.2). `step` is the index in `plan.writes` (`-1`: before the first step, while
 * preparing categories and rights), `written` the values of that category created so far. `reason`: `recheck` the
 * operator check failed (nothing of that category touched), `prepare` categories or rights, `write` a ChurchTools call.
 * The original error is `cause`. Never carries values.
 */
export class RestoreError extends Error {
    step: number;
    category: BackupCategory;
    written: number;
    reason: 'prepare' | 'recheck' | 'write';
    constructor(step: number, category: BackupCategory, written: number, reason: RestoreError['reason'], cause?: unknown) {
        super(`The restore stopped at ${category} (step ${step + 1}, ${written} values written, ${reason})`, { cause });
        this.name = 'RestoreError';
        this.step = step;
        this.category = category;
        this.written = written;
        this.reason = reason;
    }
}

/** Every method of the API goes through the throttle, so no ChurchTools call of the restore (grants, retries too) escapes it. */
function throttled(ct: CtApi, schedule: ReturnType<typeof throttle>): CtApi {
    return new Proxy(ct, {
        get(target, key, receiver) {
            const member = Reflect.get(target, key, receiver) as unknown;
            if (typeof member !== 'function') return member;
            return (...args: unknown[]) => schedule(async () => (member as (...a: unknown[]) => Promise<unknown>).apply(target, args));
        },
    });
}

/**
 * Writes a restore plan (wizard spec 8.2 steps 4 and 5): creates missing categories, grants the operator O1 (read back,
 * 403 retried), then per `WriteStep` in the plan's order: `recheck()` (the operator check), a fresh read of the
 * category, delete of every current value, then each file value created as its JSON text. Stops at the first failure
 * with a `RestoreError`; a `deleteCategory` step deletes the marker category instead (I1, the support's `deleteMarker`,
 * a no-op when it is gone). A step on the outdated installation's marker is written only with the migration's support
 * `outdated`; without it, or a step on any other category outside the four, the restore stops while preparing, before
 * any ChurchTools call. A second run with the same plan ends with exactly the file's values, as every step deletes what
 * is there first. At most 9 ChurchTools calls start per second. No value is ever logged.
 */
export async function executeRestore(
    rawCt: CtApi,
    context: SetupContext,
    operatorId: number,
    plan: Pick<RestorePlan, 'writes'>,
    onProgress: (done: number, total: number) => void,
    recheck: () => Promise<boolean>,
    outdated?: Pick<OutdatedBackup, 'marker' | 'grantMarker' | 'deleteMarker'>,
): Promise<void> {
    const schedule = throttle(PER_SECOND);
    const ct = throttled(rawCt, schedule);
    const { writes } = plan;
    const estimates = writes.map((w) => w.deleteCount + w.values.length);
    const total = () => estimates.reduce((a, b) => a + b, 0);
    let done = 0;
    const progress = () => onProgress(done, total());

    // Prepare: categories, O1, and the rights on the marker when the plan touches it.
    let ids: Record<string, number>;
    let offending: BackupCategory | undefined;
    try {
        const marker = outdated?.marker;
        // Before any ChurchTools call: only the four and, with the support, its marker (deleted as a category only).
        for (const w of writes) {
            const isMarker = marker !== undefined && w.category === marker.name;
            offending = w.category;
            if (!isMarker && !(CATEGORY_NAMES as readonly string[]).includes(w.category)) throw new Error(`No step on ${w.category} without its support`);
            if (w.deleteCategory === true && !isMarker) throw new Error(`The category ${w.category} is never deleted`);
        }
        offending = undefined;
        // A `deleteCategory` step needs neither the ID nor data rights (`deleteMarker` finds the category itself).
        const onMarker = writes.filter((w) => w.category === marker?.name);
        const touchesMarker = onMarker.some((w) => w.deleteCategory !== true);
        const createMarker = onMarker.some((w) => w.values.length > 0);
        const ensured = await ensureCategories(ct, context.moduleId, marker !== undefined && createMarker ? [marker] : []);
        ids = { ...ensured.ids };
        if (marker !== undefined && touchesMarker) {
            const id = ensured.extraIds[marker.name] ?? (await ct.categories(context.moduleId)).find((c) => c.name === marker.name)?.id;
            if (id === undefined) throw new Error(`The category ${marker.name} does not exist`);
            ids[marker.name] = id;
        }
        await grantOperator(ct, operatorId, { catalog: await ct.permissionDefinitions(), categories: ensured.ids, departmentIds: [] });
        const markerId = marker === undefined ? undefined : ids[marker.name];
        if (outdated !== undefined && markerId !== undefined) await outdated.grantMarker(ct, operatorId, markerId);
    } catch (error) {
        throw new RestoreError(-1, offending ?? writes[0]?.category ?? 'settings', 0, 'prepare', error);
    }
    progress();

    for (const [index, write] of writes.entries()) {
        const category = write.category;
        let written = 0;
        let allowed: boolean;
        try {
            allowed = await schedule(recheck);
        } catch (error) {
            throw new RestoreError(index, category, 0, 'recheck', error);
        }
        if (!allowed) throw new RestoreError(index, category, 0, 'recheck');
        try {
            if (write.deleteCategory) {
                // The category goes with its values (I1); the plan puts this step after `settings`, which hold
                // `backendUrl` (`deleteMarker`'s precondition). Prepare checked that only the support's marker gets here.
                if (outdated === undefined) throw new Error(`No step on ${category} without its support`);
                await outdated.deleteMarker(ct, context, operatorId);
                done += estimates[index] ?? 0;
                progress();
                continue;
            }
            const categoryId = ids[category];
            if (categoryId === undefined) throw new Error(`The category ${category} is not known`);
            const current = await withRightsRetry(() => ct.values(context.moduleId, categoryId));
            estimates[index] = current.length + write.values.length;
            progress();
            for (const entry of current) {
                await withRightsRetry(() => ct.deleteValue(context.moduleId, categoryId, entry.id));
                done++;
                progress();
            }
            for (const value of write.values) {
                const text = JSON.stringify(value);
                await withRightsRetry(() => ct.createValue(context.moduleId, categoryId, text));
                written++;
                done++;
                progress();
            }
        } catch (error) {
            throw new RestoreError(index, category, written, 'write', error);
        }
    }
}
