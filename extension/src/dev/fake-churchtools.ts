import type { CtApi } from '@/ct/api';
import { CtForbiddenError, CtHttpError, CtRateLimitedError, NotAuthenticatedError } from '@/ct/errors';
import type { CtCategory, CtValue, Holder, OriginEntry, PermissionCatalog, PermissionChange, Permissions } from '@/ct/types';
import type { PersonOption } from '@/ui';
import { tagDemo } from './marker';

/**
 * In-memory ChurchTools for tests and the demo. Behaves like the measured instance (specs/ct-extension-info.md):
 * anonymous `whoami`, unknown module → `null`, categories listed only with `view custom category`, values need
 * `view custom data`, groups readable for members or with "view group". Never imported by production modules.
 */
export interface FakeCtSeed {
    moduleKey: string;
    moduleId: number;
    /** `null` = nobody logged in. */
    currentPersonId: number | null;
    persons: { id: number; firstName: string; lastName: string; archived?: boolean }[];
    groups: FakeGroup[];
    categories: CtCategory[];
    values: CtValue[];
    permissions: Permissions;
    /** Groups the current person has the "view group" right on. */
    viewGroupIds?: number[];
    /** Group roles that rights can be granted to (`group_role`); every active member of the group holds them. */
    groupRoles?: { id: number; groupId: number }[];
    /**
     * Super admins hold every right of the catalog with the origin `superAdmin`. They are also the fake's only
     * admins: definitions, origins and holders answer 403 (`administer persons`) for everybody else.
     */
    superAdminIds?: number[];
}

/** The rights of the fake's catalog, in the order of the measured test instance (auth IDs 2050 … 2058). */
const RIGHT_KEYS: (keyof Permissions)[] = [
    'view',
    'view custom category',
    'create custom category',
    'edit custom category',
    'delete custom category',
    'view custom data',
    'create custom data',
    'edit custom data',
    'delete custom data',
];
const FIRST_AUTH_ID = 2050;
const BOOLEAN_RIGHTS = new Set<string>(['view', 'create custom category']);

interface Grant {
    /** Category IDs (`-1` = all). */
    ids: Set<number>;
    /** A row without data (boolean rights). */
    plain: boolean;
}

export interface FakeGroup {
    id: number;
    name: string;
    /** Active members. */
    memberIds: number[];
    /** Members with another status (`waiting`, `requested`, `to_delete`): listed by ChurchTools, not counted here. */
    inactiveMemberIds?: number[];
}

export interface FakeControls {
    /** Every stored value of every category, whatever the rights (for the demo's persistence). */
    dumpValues(): CtValue[];
    setCurrentPerson(id: number | null): void;
    setPermissions(permissions: Permissions): void;
    setGroups(groups: FakeGroup[]): void;
    setViewGroups(ids: number[]): void;
    /** The next call (of any method) fails with the error ChurchTools' status maps to. */
    failNext(status: number): void;
    /**
     * The same fake as another person (shared rights and groups). `base` replaces the rights that person has besides
     * the granted ones (default: none, the seed's `permissions` belong to the seeded person).
     */
    as(personId: number, base?: Permissions): CtApi;
}

export function createFakeChurchTools(seed: FakeCtSeed): CtApi & FakeControls {
    let current = seed.currentPersonId;
    let permissions = seed.permissions;
    let groups: FakeGroup[] = seed.groups.map((g) => ({ ...g, memberIds: [...g.memberIds], inactiveMemberIds: [...(g.inactiveMemberIds ?? [])] }));
    let viewGroups = [...(seed.viewGroupIds ?? [])];
    const values = seed.values.map((v) => ({ ...v }));
    let nextValueId = Math.max(0, ...values.map((v) => v.id)) + 1;
    let failure: number | null = null;
    const grants = new Map<string, Grant>();
    const authIdOf = (key: string) => FIRST_AUTH_ID + RIGHT_KEYS.indexOf(key as keyof Permissions);
    const keyOf = (authId: number) => RIGHT_KEYS[authId - FIRST_AUTH_ID];
    const emptyBase = (): Permissions => ({
        view: false,
        'create custom category': false,
        'view custom category': [],
        'edit custom category': [],
        'delete custom category': [],
        'view custom data': [],
        'create custom data': [],
        'edit custom data': [],
        'delete custom data': [],
    });
    /** The origin types per right of one person, with the category IDs each origin gives. */
    const originsOf = (personId: number, base: Permissions): Map<string, Map<string, { plain: boolean; ids: number[] }>> => {
        const result = new Map<string, Map<string, { plain: boolean; ids: number[] }>>();
        const add = (key: string, type: string, plain: boolean, ids: number[]) => {
            const byType = result.get(key) ?? new Map<string, { plain: boolean; ids: number[] }>();
            const entry = byType.get(type) ?? { plain: false, ids: [] };
            entry.plain ||= plain;
            entry.ids.push(...ids);
            byType.set(type, entry);
            result.set(key, byType);
        };
        for (const key of RIGHT_KEYS) {
            const own = base[key];
            if (own === true) add(key, 'person', true, []);
            else if (Array.isArray(own) && own.length > 0) add(key, 'person', false, own);
            if (seed.superAdminIds?.includes(personId)) add(key, 'superAdmin', true, [-1]);
        }
        const roleIds = (seed.groupRoles ?? []).filter((r) => groups.find((g) => g.id === r.groupId)?.memberIds.includes(personId)).map((r) => r.id);
        for (const [rowKey, grant] of grants) {
            const [type, id, authId] = rowKey.split(':');
            const right = keyOf(Number(authId));
            if (!right) continue;
            if ((type === 'person' && Number(id) === personId) || (type === 'group_role' && roleIds.includes(Number(id)))) {
                add(right, type === 'person' ? 'person' : 'groupRole', grant.plain, [...grant.ids]);
            }
        }
        return result;
    };
    const effective = (personId: number, base: Permissions): Permissions => {
        const out = emptyBase() as unknown as Record<string, boolean | number[]>;
        for (const [key, byType] of originsOf(personId, base)) {
            for (const [type, entry] of byType) {
                // Measured: being a super admin lists `superAdmin` as origin, but gives none of the module's rights
                // (the operator grants them to themselves); only the other origins count for what a person may do.
                if (type === 'superAdmin') continue;
                if (BOOLEAN_RIGHTS.has(key)) out[key] = out[key] === true || entry.plain || entry.ids.length > 0;
                else out[key] = [...new Set([...(out[key] as number[]), ...entry.ids.filter((x) => x > 0)])];
            }
        }
        return out as unknown as Permissions;
    };

    const nameOf = (id: number): string => {
        const p = seed.persons.find((x) => x.id === id);
        return p ? `${p.firstName} ${p.lastName}`.trim() : '';
    };
    // Like the real layer: active, non-archived members only.
    const listedMembers = (g: FakeGroup): PersonOption[] =>
        g.memberIds
            .filter((id) => seed.persons.find((p) => p.id === id)?.archived !== true)
            .map((id) => ({ id, name: nameOf(id) }));
    const canSeeGroup = (g: FakeGroup) => viewGroups.includes(g.id) || (current !== null && g.memberIds.includes(current));
    const readableGroup = (id: number): FakeGroup => {
        const g = groups.find((x) => x.id === id);
        if (!g) throw new CtHttpError(404, 'Group not found');
        if (!canSeeGroup(g)) throw new CtForbiddenError('Forbidden to see group', 'view group');
        return g;
    };
    const step = () => {
        if (failure === null) return;
        const status = failure;
        failure = null;
        if (status === 401) throw new NotAuthenticatedError();
        if (status === 403) throw new CtForbiddenError();
        if (status === 429) throw new CtRateLimitedError(60_000);
        throw new CtHttpError(status);
    };
    /** The permission endpoints need churchcore `administer persons`; the fake models it as being a super admin. */
    const requireAdmin = () => {
        if (current === null || !seed.superAdminIds?.includes(current)) throw new CtForbiddenError('Missing right: administer persons', 'administer persons');
    };
    const requireModule = (moduleId: number) => {
        if (moduleId !== seed.moduleId) throw new CtHttpError(400, 'validation.integer');
    };
    const requireRight = (right: keyof Permissions & `${string} custom data`, categoryId: number) => {
        if (!permissions[right].includes(categoryId)) throw new CtForbiddenError(`Missing right: ${right}`, right);
    };
    // Measured: ChurchTools stores at most 10,000 characters (code points) per value; more is `400 validation.error`.
    // ASSUMPTION (not measured): the right is checked before the size, so a forbidden write is a 403 whatever its size.
    const requireSize = (value: string) => {
        if ([...value].length > 10_000) throw new CtHttpError(400, 'validation.error');
    };
    const requireCategory = (moduleId: number, categoryId: number) => {
        requireModule(moduleId);
        if (!seed.categories.some((c) => c.id === categoryId)) throw new CtHttpError(404, 'Category not found');
    };

    const api: CtApi & FakeControls = tagDemo({
        dumpValues: () => values.map((v) => ({ ...v })),
        setCurrentPerson: (id) => void (current = id),
        setPermissions: (p) => void (permissions = p),
        setGroups: (g) => void (groups = g.map((x) => ({ ...x, memberIds: [...x.memberIds] }))),
        setViewGroups: (ids) => void (viewGroups = [...ids]),
        failNext: (status) => void (failure = status),
        as(personId, base) {
            // Every method of the fake runs synchronously up to its result (no awaits inside), so swapping the
            // current person and the base rights around the call is enough; nothing else can interleave.
            const view: Record<string, unknown> = {};
            for (const [name, method] of Object.entries(api)) {
                if (
                    typeof method !== 'function' ||
                    ['as', 'dumpValues', 'setCurrentPerson', 'setPermissions', 'setGroups', 'setViewGroups', 'failNext'].includes(name)
                )
                    continue;
                view[name] = (...args: unknown[]) => {
                    const saved = { current, permissions };
                    current = personId;
                    permissions = base ?? emptyBase();
                    try {
                        return (method as (...a: unknown[]) => unknown).apply(api, args);
                    } finally {
                        current = saved.current;
                        permissions = saved.permissions;
                    }
                };
            }
            return view as unknown as CtApi;
        },

        async whoami() {
            step();
            // Real ChurchTools answers 200 with id -1 for an anonymous caller.
            const id = current ?? -1;
            if (id <= 0) throw new NotAuthenticatedError();
            const p = seed.persons.find((x) => x.id === id);
            return { id, firstName: p?.firstName ?? '', lastName: p?.lastName ?? '' };
        },
        async globalPermissions() {
            step();
            if (current === null) return structuredClone(permissions);
            return structuredClone(effective(current, permissions));
        },
        async moduleId(key) {
            step();
            return key === seed.moduleKey ? seed.moduleId : null;
        },
        async categories(moduleId) {
            step();
            requireModule(moduleId);
            return seed.categories.filter((c) => permissions['view custom category'].includes(c.id)).map((c) => ({ ...c }));
        },
        async values(moduleId, categoryId) {
            step();
            requireCategory(moduleId, categoryId);
            requireRight('view custom data', categoryId);
            return values.filter((v) => v.dataCategoryId === categoryId).map((v) => ({ ...v }));
        },
        async createValue(moduleId, categoryId, value) {
            step();
            requireCategory(moduleId, categoryId);
            requireRight('create custom data', categoryId);
            requireSize(value);
            const created = { id: nextValueId++, dataCategoryId: categoryId, value };
            values.push(created);
            return { ...created };
        },
        async updateValue(moduleId, categoryId, valueId, value) {
            step();
            requireCategory(moduleId, categoryId);
            requireRight('edit custom data', categoryId);
            requireSize(value);
            const existing = values.find((v) => v.id === valueId && v.dataCategoryId === categoryId);
            if (!existing) throw new CtHttpError(404, 'Value not found');
            existing.value = value;
            return { ...existing };
        },
        async deleteValue(moduleId, categoryId, valueId) {
            step();
            requireCategory(moduleId, categoryId);
            requireRight('delete custom data', categoryId);
            const index = values.findIndex((v) => v.id === valueId && v.dataCategoryId === categoryId);
            if (index < 0) throw new CtHttpError(404, 'Value not found');
            values.splice(index, 1);
        },
        async groupMembers(groupId): Promise<PersonOption[]> {
            step();
            return listedMembers(readableGroup(groupId));
        },
        async group(groupId) {
            step();
            const g = readableGroup(groupId);
            return { id: g.id, name: g.name, memberCount: listedMembers(g).length };
        },
        async person(id): Promise<PersonOption> {
            step();
            // Persons are visible through readable groups (member or "view group"), and the caller sees themselves.
            const visible = id === current || groups.some((g) => canSeeGroup(g) && g.memberIds.includes(id));
            if (!visible || !seed.persons.some((p) => p.id === id)) throw new CtHttpError(404, 'Person not found');
            return { id, name: nameOf(id) };
        },

        async permissionDefinitions() {
            step();
            requireAdmin();
            const catalog: PermissionCatalog = new Map();
            RIGHT_KEYS.forEach((key) => catalog.set(`${seed.moduleKey}:${key}`, authIdOf(key)));
            return catalog;
        },
        async applyPermissions(changes: PermissionChange[]) {
            step();
            if (changes.length > 100) throw new Error('At most 100 permission changes per request');
            // Like ChurchTools: validate every entry first, then apply all; one bad entry changes nothing.
            const seen = new Set<string>();
            const staged = changes.map((c, i) => {
                const right = keyOf(c.authId);
                if (!right) throw new CtHttpError(400, `changes.${i}.authId`);
                // Measured 2026-11-15: ChurchTools does not check that the person or group role exists (204, no effect).
                const key = `${c.domainType}:${c.domainId}:${c.authId}`;
                if (seen.has(key)) throw new CtHttpError(400, `changes.${i} duplicate`);
                seen.add(key);
                return { key, c };
            });
            for (const { key, c } of staged) {
                const row = grants.get(key) ?? { ids: new Set<number>(), plain: false };
                const ids = c.dataId ?? [];
                if (c.operation === 'save') {
                    if (ids.length === 0) row.plain = true;
                    ids.forEach((id) => row.ids.add(id));
                } else if (c.operation === 'replace') {
                    row.ids = new Set(ids);
                    row.plain = false;
                } else if (ids.length === 0) {
                    row.ids.clear();
                    row.plain = false;
                } else {
                    ids.forEach((id) => row.ids.delete(id));
                }
                if (row.ids.size === 0 && !row.plain) grants.delete(key);
                else grants.set(key, row);
            }
        },
        async permissionOrigins(personId): Promise<OriginEntry[]> {
            step();
            requireAdmin();
            if (!seed.persons.some((p) => p.id === personId)) throw new CtHttpError(404, 'Person not found');
            const origins = originsOf(personId, personId === current ? permissions : emptyBase());
            return [...origins].map(([key, byType]) => ({
                module: seed.moduleKey,
                auth: key,
                authId: authIdOf(key),
                originTypes: [...byType.keys()],
            }));
        },
        async permissionHolders(authId, dataId): Promise<Holder[]> {
            step();
            requireAdmin();
            const right = keyOf(authId);
            if (!right) throw new CtHttpError(404, 'Unknown permission');
            // Measured API rule: data_id is required for selectable rights and forbidden for boolean ones.
            if (BOOLEAN_RIGHTS.has(right) === (dataId !== undefined)) throw new CtHttpError(400, 'data_id');
            const holders: Holder[] = [];
            for (const person of seed.persons) {
                const byType = originsOf(person.id, person.id === current ? permissions : emptyBase()).get(right);
                const types = [...(byType ?? [])].filter(([, e]) => dataId === undefined || e.ids.includes(dataId) || e.ids.includes(-1)).map(([t]) => t);
                if (types.length > 0) holders.push({ personId: person.id, originTypes: types });
            }
            return holders;
        },
    });
    return api;
}
