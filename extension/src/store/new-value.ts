import { phpTrim } from '@/model/machine-clients';
import { BIDI_CONTROLS, newBackendUrlProblem, RETIRED_KEYS, withoutTrailingSlashes } from '@/model/schemas';

/** Why a value can't be written as a new one; machine keys, the pages map them to texts. */
export type NewValueProblem = { key: 'backendUrl-invisible' } | { key: 'backendUrl-host' } | { key: 'clientName-bidi'; clientId: string };

export type NewValue = { ok: true; value: Record<string, unknown> } | { ok: false; problem: NewValueProblem };

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * A `settings` or `access` value as the store writes it as a new value over `stored` (the current stored value,
 * `null` if there is none or it can't be read): trailing slashes of `backendUrl` removed, the retired v1 keys
 * stripped; refused when `backendUrl` differs from the stored one (both without trailing slashes) and has invisible
 * characters or a host other than the one the browser connects to, or when a machine client's name has bidi controls
 * and isn't the name stored for that client id (trimmed, like the read). What stays as stored is not re-checked: the
 * backend reads it. Used by `ExtensionStore.save` and the restore. Neither the schema nor `revision` is looked at;
 * `next` is not changed.
 */
export function asNewValue(category: 'settings' | 'access', next: Record<string, unknown>, stored: Record<string, unknown> | null): NewValue {
    const value: Record<string, unknown> = { ...next };
    for (const key of RETIRED_KEYS[category]) delete value[key];
    if (typeof value.backendUrl === 'string') value.backendUrl = withoutTrailingSlashes(value.backendUrl);

    if (category === 'settings' && typeof value.backendUrl === 'string') {
        const before = typeof stored?.backendUrl === 'string' ? withoutTrailingSlashes(stored.backendUrl) : undefined;
        const problem = value.backendUrl === before ? null : newBackendUrlProblem(value.backendUrl);
        if (problem === 'invisible') return { ok: false, problem: { key: 'backendUrl-invisible' } };
        if (problem === 'host-encoding') return { ok: false, problem: { key: 'backendUrl-host' } };
    }
    if (category === 'access' && Array.isArray(value.machineClients)) {
        const storedClients = Array.isArray(stored?.machineClients) ? (stored.machineClients as unknown[]) : [];
        const storedNames = new Map(storedClients.filter(isObject).map((c) => [c.id, typeof c.name === 'string' ? phpTrim(c.name) : c.name] as const));
        for (const c of value.machineClients as unknown[]) {
            if (!isObject(c) || typeof c.name !== 'string' || !BIDI_CONTROLS.test(c.name)) continue;
            if (storedNames.get(c.id) !== c.name) return { ok: false, problem: { key: 'clientName-bidi', clientId: String(c.id) } };
        }
    }
    return { ok: true, value };
}
