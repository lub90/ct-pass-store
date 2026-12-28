import type { CtApi } from 'ct-utils';
import { tagDemo } from './marker';

/** Made up like the other auth IDs of ct-utils' fake; outside its ranges (101 …, 2050 …). */
const AUTH_ID = 199;
const MODULE = 'churchdb';
const KEY = 'security level view own data';

type Patched = Pick<CtApi, 'permissionDefinitions' | 'applyPermissions' | 'permissionOrigins' | 'domainPermissions'>;

/**
 * Adds the right `churchdb` `security level view own data` (S4) to ct-utils' fake ChurchTools, which doesn't know it,
 * for tests and the demo. Changes the given fake in place, so its `as()` views have the right too. Grants to persons,
 * statuses and group roles can be read back (`domainPermissions`); a person's origins show only their own grant.
 * `statusLevel`: the level every status gives until it is changed; without it no status gives one, the case the setup
 * must cope with. Measured 2026-12-25: `save` adds to the row, the effective value is the highest level, and any number
 * is accepted.
 */
export function withOwnDataLevel<T extends Patched>(fake: T, statusLevel?: number): T {
    const levels = new Map<string, Set<number>>();
    const rowOf = (domainType: string, id: number): Set<number> => levels.get(`${domainType}:${id}`) ?? new Set(domainType === 'status' && statusLevel !== undefined ? [statusLevel] : []);
    const { permissionDefinitions, applyPermissions, permissionOrigins, domainPermissions } = fake;
    const added: Patched = {
        async permissionDefinitions() {
            return new Map(await permissionDefinitions()).set(`${MODULE}:${KEY}`, AUTH_ID);
        },
        async applyPermissions(changes) {
            // The fake first: it checks the caller and refuses the whole bulk for one bad entry.
            await applyPermissions(changes.filter((c) => c.authId !== AUTH_ID));
            for (const c of changes) {
                if (c.authId !== AUTH_ID) continue;
                const row = rowOf(c.domainType, c.domainId);
                if (c.operation === 'replace') row.clear();
                for (const level of c.dataId ?? []) {
                    if (c.operation === 'delete') row.delete(level);
                    else row.add(level);
                }
                levels.set(`${c.domainType}:${c.domainId}`, row);
            }
        },
        async permissionOrigins(personId) {
            const origins = await permissionOrigins(personId);
            const row = rowOf('person', personId);
            if (row.size === 0) return origins;
            return [...origins, { module: MODULE, auth: KEY, authId: AUTH_ID, originTypes: ['person'], effectiveValue: [Math.max(...row)] }];
        },
        async domainPermissions(domainType, id) {
            const rows = await domainPermissions(domainType, id);
            const row = rowOf(domainType, id);
            return row.size > 0 ? [...rows, { authId: AUTH_ID, dataId: [...row] }] : rows;
        },
    };
    return tagDemo(Object.assign(fake, added));
}
