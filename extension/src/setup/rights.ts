import type { PermissionCatalog, PermissionChange } from 'ct-utils';

/**
 * The rights the extension grants, as data (extension spec 16.2 with wizard spec 3.2). The setup grants them, the
 * rights check compares real rights with them, and the group change reads them. Nothing else is ever granted.
 */

/** The module's four categories. */
export type CategoryName = 'settings' | 'access' | 'encryptionSettings' | 'passwordStore';
export const CATEGORY_NAMES: readonly CategoryName[] = ['settings', 'access', 'encryptionSettings', 'passwordStore'];

export type RightHolder = 'users' | 'admins' | 'serviceUser' | 'operator';

/**
 * What a right applies to: categories, the backend's OAuth client, the users group, every department, the holder's own
 * data up to `OWN_DATA_LEVEL`, or nothing (a flag).
 */
export type RightTarget = CategoryName[] | 'oauthClient' | 'usersGroup' | 'allDepartments' | 'ownData' | null;

/**
 * The security level the service user gets for its own record. Without one ChurchTools hides its own login name
 * (`cmsUserId`) from it, and the backend's setup needs that (measured 2026-12-25). The field's level is set per
 * instance: 1 is enough on the test instance, 2 leaves room for a stricter one.
 */
export const OWN_DATA_LEVEL = 2;

/**
 * One right of one row. A row of the spec with several rights (U2, S2 …) is several entries with the same `id`.
 * A4 ("members read their own group") grants nothing, so it has no entry; the id stays in the union for the spec's
 * numbering. A3 is removed (wizard spec W2).
 */
export interface RightRow {
    id: 'U1' | 'U2' | 'U3' | 'A1' | 'A2' | 'A4' | 'A5' | 'S1' | 'S2' | 'S3' | 'S4' | 'O1';
    holder: RightHolder;
    /** ChurchTools module key; together with `key` the catalog entry `"module:key"`. */
    module: string;
    key: string;
    on: RightTarget;
}

const MODULE = 'ctpassstore';
const ALL: CategoryName[] = [...CATEGORY_NAMES];
const LOGIN = 'login to external system';

/** U1–U3, granted to users and (as A1) to admins. */
const userRows = (id: 'U' | 'A1', holder: RightHolder): RightRow[] => [
    { id: id === 'U' ? 'U1' : 'A1', holder, module: MODULE, key: 'view', on: null },
    { id: id === 'U' ? 'U2' : 'A1', holder, module: MODULE, key: 'view custom category', on: ['settings'] },
    { id: id === 'U' ? 'U2' : 'A1', holder, module: MODULE, key: 'view custom data', on: ['settings'] },
    { id: id === 'U' ? 'U3' : 'A1', holder, module: 'churchcore', key: LOGIN, on: 'oauthClient' },
];

export const RIGHTS: readonly RightRow[] = Object.freeze([
    ...userRows('U', 'users'),
    ...userRows('A1', 'admins'),
    // A2 without encryptionSettings (wizard spec 3.2); settings comes with A1.
    { id: 'A2', holder: 'admins', module: MODULE, key: 'view custom category', on: ['access'] },
    { id: 'A2', holder: 'admins', module: MODULE, key: 'view custom data', on: ['access'] },
    { id: 'A5', holder: 'admins', module: 'churchgroup', key: 'view group', on: 'usersGroup' },
    // S1–S4 go to the service user as a person (W5).
    { id: 'S1', holder: 'serviceUser', module: MODULE, key: 'view', on: null },
    { id: 'S2', holder: 'serviceUser', module: MODULE, key: 'view custom category', on: ALL },
    { id: 'S2', holder: 'serviceUser', module: MODULE, key: 'view custom data', on: ALL },
    { id: 'S3', holder: 'serviceUser', module: MODULE, key: 'create custom data', on: ['passwordStore'] },
    { id: 'S3', holder: 'serviceUser', module: MODULE, key: 'edit custom data', on: ['passwordStore'] },
    { id: 'S3', holder: 'serviceUser', module: MODULE, key: 'delete custom data', on: ['passwordStore'] },
    { id: 'S4', holder: 'serviceUser', module: 'churchdb', key: 'view', on: null },
    { id: 'S4', holder: 'serviceUser', module: 'churchdb', key: 'view alldata', on: 'allDepartments' },
    { id: 'S4', holder: 'serviceUser', module: 'churchdb', key: 'view archive', on: null },
    { id: 'S4', holder: 'serviceUser', module: 'churchdb', key: 'view hidden persons', on: null },
    { id: 'S4', holder: 'serviceUser', module: 'churchdb', key: 'security level view own data', on: 'ownData' },
    // O1: the operator, a person and not a role; listed so the check doesn't report it. Never `create custom
    // category` or module `view`: the operator grants those to themselves.
    ...['view custom category', 'view custom data', 'create custom data', 'edit custom data', 'delete custom data'].map(
        (key): RightRow => ({ id: 'O1', holder: 'operator', module: MODULE, key, on: ALL }),
    ),
] satisfies RightRow[]);

/** The instance's IDs the table refers to. */
export interface RightIds {
    catalog: PermissionCatalog;
    categories: Record<CategoryName, number>;
    oauthClientId?: number;
    usersGroupId?: number;
    /** Every department of the instance (S4 `view alldata`). */
    departmentIds: number[];
}

export type GrantTarget = { kind: 'person'; personId: number } | { kind: 'group'; roleIds: number[] };

export const rowsFor = (holder: RightHolder): RightRow[] => RIGHTS.filter((r) => r.holder === holder);
export const rightKey = (row: Pick<RightRow, 'module' | 'key'>): string => `${row.module}:${row.key}`;

/** The data IDs a row needs on this instance (`undefined` for a flag). Throws when an ID is unknown. */
export function dataIdsOf(row: RightRow, ids: RightIds): number[] | undefined {
    const on = row.on;
    if (on === null) return undefined;
    if (on === 'oauthClient') return [required(ids.oauthClientId, 'oauthClient')];
    if (on === 'usersGroup') return [required(ids.usersGroupId, 'usersGroup')];
    if (on === 'ownData') return [OWN_DATA_LEVEL];
    if (on === 'allDepartments') {
        if (ids.departmentIds.length === 0) throw new Error('No department known for churchdb view alldata');
        return [...ids.departmentIds];
    }
    return on.map((name) => required(ids.categories[name], name));
}

function required(id: number | undefined, what: string): number {
    if (id === undefined) throw new Error(`The ${what} ID is not known yet`);
    return id;
}

/** The auth ID of a row, looked up in the catalog (never hard-coded). Throws when the catalog doesn't have it. */
export function authIdOf(row: Pick<RightRow, 'module' | 'key'>, catalog: PermissionCatalog): number {
    const authId = catalog.get(rightKey(row));
    if (authId === undefined) throw new Error(`The rights catalog has no ${rightKey(row)}`);
    return authId;
}

/** Who may hold rights on which kind of target: the groups' rows go to roles, the persons' rows to one person. */
const GROUP_HOLDERS: readonly RightHolder[] = ['users', 'admins'];
const PERSON_HOLDERS: readonly RightHolder[] = ['serviceUser', 'operator'];
const validId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

/**
 * The bulk changes that grant a holder's rows (`save`: adds to what the role or person holds already, never removes
 * other rights or other selections of the same right; measured 2026-11-15 with a category right and with `login to
 * external system`, contract cases "bulk save adds …"). Rows with the same right (A1 and A2 both give `view custom
 * data`) become one change, since a bulk names each (domain, right) once. A group gets every right on every role.
 * Throws before anything is sent when an ID is missing, and when the holder doesn't fit the target: O1 and S1–S4 only
 * ever go to a person, U and A rows only to group roles (also at runtime, whatever the caller passes).
 */
export interface ChangesOptions {
    /**
     * Leaves out the rows on this target: `oauthClient` for the setup's group step (wizard spec 5 step 5), which comes
     * before the OAuth client exists; its login right (U3, A1) is granted in step 7 (`grantLogin`). Explicit, so a
     * missing ID never silently grants less.
     */
    without?: 'oauthClient';
}

export function changesFor(holder: 'users' | 'admins', target: { kind: 'group'; roleIds: number[] }, ids: RightIds, options?: ChangesOptions): PermissionChange[];
export function changesFor(holder: 'serviceUser' | 'operator', target: { kind: 'person'; personId: number }, ids: RightIds, options?: ChangesOptions): PermissionChange[];
export function changesFor(holder: RightHolder, target: GrantTarget, ids: RightIds, options: ChangesOptions = {}): PermissionChange[] {
    const kind = (target as { kind?: unknown } | null)?.kind;
    const fits = (GROUP_HOLDERS.includes(holder) && kind === 'group') || (PERSON_HOLDERS.includes(holder) && kind === 'person');
    if (!fits) throw new Error(`Rights of ${String(holder)} can't be granted to a ${String(kind)}`);
    const domains =
        target.kind === 'person'
            ? [{ domainType: 'person' as const, domainId: target.personId }]
            : target.roleIds.map((domainId) => ({ domainType: 'group_role' as const, domainId }));
    if (domains.length === 0) throw new Error(`The group of ${holder} has no role to grant its rights to`);
    for (const { domainId } of domains) if (!validId(domainId)) throw new Error(`Not a person or role ID: ${String(domainId)}`);

    const merged = new Map<number, number[] | undefined>();
    for (const row of rowsFor(holder).filter((r) => options.without === undefined || r.on !== options.without)) {
        const authId = authIdOf(row, ids.catalog);
        const data = dataIdsOf(row, ids);
        const before = merged.get(authId);
        merged.set(authId, data === undefined ? before : [...new Set([...(before ?? []), ...data])]);
    }
    return domains.flatMap(({ domainType, domainId }) =>
        [...merged].map(([authId, dataId]): PermissionChange => ({ domainType, domainId, operation: 'save', authId, ...(dataId === undefined ? {} : { dataId }) })),
    );
}
