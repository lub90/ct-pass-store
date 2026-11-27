import * as v from 'valibot';
import type { KvBackend } from 'ct-utils';
import { InvalidValueError, ValueTooLargeError } from '@/model/errors';
import { SCHEMA_VERSION, SettingsSchema, withoutTrailingSlashes, type SettingsV2 } from '@/model/schemas';
import { issuesOf, VALUE_LIMIT } from '@/store/repository';

/**
 * Migration step 9 (wizard spec 7): replaces the old installation's (v0.0.0) `settings` value by `next` under the same
 * value ID (`update`, never a new value). `next` is validated like a save (`SettingsSchema` after removing trailing
 * slashes from `backendUrl`, so nothing of the old fields survives) and must be layout 2 (`schema` === `SCHEMA_VERSION`)
 * and within `VALUE_LIMIT`; all before the write. `valueId` must be a `settings` value now (`InvalidValueError`
 * otherwise). Whether `next` carries `backendUrl` is the caller's concern (the migration writes it only in step 10).
 * No revision check: the old value has none.
 */
export async function replaceV000Settings(kv: KvBackend, valueId: number, next: SettingsV2): Promise<void> {
    if ((next as { schema?: unknown }).schema !== SCHEMA_VERSION) throw new InvalidValueError([`schema: must be ${SCHEMA_VERSION}`]);
    const url = (next as { backendUrl?: unknown }).backendUrl;
    const normalized = typeof url === 'string' ? { ...next, backendUrl: withoutTrailingSlashes(url) } : next;
    const checked = v.safeParse(SettingsSchema, normalized);
    if (!checked.success) throw new InvalidValueError(issuesOf(checked.issues));
    const json = JSON.stringify(checked.output);
    if (json.length > VALUE_LIMIT) throw new ValueTooLargeError(json.length, VALUE_LIMIT);
    if (!(await kv.values('settings')).some((value) => value.id === valueId)) throw new InvalidValueError(['settings: no such value']);
    await kv.update('settings', valueId, json);
}
