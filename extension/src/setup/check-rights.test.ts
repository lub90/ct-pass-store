import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CtHttpError, type CtGroupDetails, type DomainRight, type Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';
import { withOwnDataLevel } from '@/dev/fake-own-data';
import de from '@/i18n/de';
import en from '@/i18n/en';
import type { AccessV2 } from '@/model/schemas';
import { checkRights, effectiveRightsOf, loadRightsInput, type EffectiveRights, type GroupInput, type RightsFinding, type RightsInput } from './check-rights';
import { changesFor, type RightIds } from './rights';

const NO_RIGHTS: Permissions = {
    view: false,
    'create custom category': false,
    'view custom category': [],
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': [],
    'create custom data': [],
    'edit custom data': [],
    'delete custom data': [],
};
const OPERATOR = 1;
const SERVICE = 9;
const USERS = 20;
const ADMINS = 21;
const CATEGORIES = { settings: 1, access: 2, encryptionSettings: 3, passwordStore: 4 };

/**
 * A fake instance: operator 1 (super admin, granted themselves `view` and `create custom category`), admin 2, users
 * 3 and 4, service user 9; users group 20 (roles 200, 201), admins group 21 (roles 210, 211).
 */
function instance() {
    return withOwnDataLevel(
        createFakeChurchTools({
            moduleKey: 'ctpassstore',
            moduleId: 7,
            currentPersonId: OPERATOR,
            persons: [1, 2, 3, 4, 9, 50, 77].map((id) => ({ id, firstName: `P${id}`, lastName: 'X' })),
            groups: [
                { id: USERS, name: 'CtPassStore Nutzer', memberIds: [3, 4] },
                { id: ADMINS, name: 'CtPassStore Admins', memberIds: [OPERATOR, 2] },
            ],
            categories: Object.entries(CATEGORIES).map(([name, id]) => ({ id, name, shorty: name })),
            values: [],
            permissions: { ...NO_RIGHTS, view: true, 'create custom category': true },
            groupRoles: [
                { id: 200, groupId: USERS, isDefault: true },
                { id: 201, groupId: USERS },
                { id: 210, groupId: ADMINS, isDefault: true },
                { id: 211, groupId: ADMINS },
            ],
            superAdminIds: [OPERATOR],
        }),
        1,
    );
}

const CATALOG = await instance().permissionDefinitions();
const IDS: RightIds = { catalog: CATALOG, categories: CATEGORIES, oauthClientId: 99, usersGroupId: USERS, departmentIds: [1, 2] };
const auth = (key: string) => CATALOG.get(key)!;

/** The rights `changesFor` gives a holder, as `domainPermissions` shows them for one role. */
function granted(holder: 'users' | 'admins'): DomainRight[] {
    return changesFor(holder, { kind: 'group', roleIds: [1] }, IDS).map((c) => ({ authId: c.authId, dataId: c.dataId ?? null }));
}

/** The shared cases (extension spec 16.3), with category names standing for `CATEGORIES`. */
interface SharedFile {
    departments: number[];
    cases: { name: string; rights: Record<string, Record<string, unknown>>; expected: 'ok' | 'fail' }[];
}
const shared = JSON.parse(readFileSync(resolve(process.cwd(), '../shared/service-user-rights-cases.json'), 'utf8')) as SharedFile; // tests run from extension/
const withIds = (rights: SharedFile['cases'][number]['rights']): EffectiveRights =>
    Object.fromEntries(
        Object.entries(rights).map(([module, values]) => [
            module,
            module !== 'ctpassstore'
                ? values
                : Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? CATEGORIES[x as keyof typeof CATEGORIES] : x)) : v])),
        ]),
    );
const S1_TO_S4 = withIds(shared.cases.find((c) => c.name === 'S1-S4 exactly')!.rights);

const details = (over: Partial<CtGroupDetails> = {}): CtGroupDetails => ({
    id: ADMINS,
    name: 'CtPassStore Admins',
    groupStatusId: 1,
    groupTypeId: 2,
    isOpenForMembers: false,
    autoAccept: false,
    dynamicGroupStatus: null,
    ...over,
});
const group = (holder: 'users' | 'admins', over: Partial<GroupInput> = {}): GroupInput => ({
    groupId: holder === 'users' ? USERS : ADMINS,
    createdBySetup: true,
    details: details({ id: holder === 'users' ? USERS : ADMINS }),
    roles: (holder === 'users' ? [200, 201] : [210, 211]).map((roleId) => ({ roleId, rights: granted(holder) })),
    memberIds: holder === 'users' ? [3, 4] : [OPERATOR, 2],
    ...over,
});
const categoryHolders = () => [
    { right: 'ctpassstore:view custom data', category: 'access' as const, holders: [{ personId: 2, originTypes: ['groupRole'] }, { personId: SERVICE, originTypes: ['person'] }] },
    { right: 'ctpassstore:edit custom data', category: 'passwordStore' as const, holders: [{ personId: SERVICE, originTypes: ['person'] }] },
    { right: 'ctpassstore:edit custom data', category: 'settings' as const, holders: [{ personId: OPERATOR, originTypes: ['superAdmin', 'person'] }] },
];
const good = (over: Partial<RightsInput> = {}): RightsInput => ({
    ids: IDS,
    groups: { users: group('users'), admins: group('admins') },
    serviceUser: { personId: SERVICE, createdBySetup: true, rights: S1_TO_S4 },
    operatorIds: [OPERATOR],
    categoryHolders: categoryHolders(),
    membershipEditors: [{ right: 'churchcore:administer persons', holders: [{ personId: OPERATOR, originTypes: ['superAdmin'] }] }],
    ownDataStatuses: [
        { name: 'Mitglied', given: true },
        { name: 'Freund', given: true },
    ],
    ...over,
});
const problems = (findings: RightsFinding[]) => findings.filter((f) => f.level !== 'ok' && f.detail !== 'rightsCheck.leaderRolesUnverified');
const withRoleRights = (holder: 'users' | 'admins', change: (rights: DomainRight[]) => DomainRight[], createdBySetup = true): RightsInput =>
    good({ groups: { ...good().groups, [holder]: group(holder, { createdBySetup, roles: [{ roleId: holder === 'users' ? 200 : 210, rights: change(granted(holder)) }] }) } });

describe('checkRights', () => {
    it('a correct setup is ok for every holder; only rule 6 (a) says it couldn’t verify the leader roles', () => {
        const findings = checkRights(good());
        expect(findings.filter((f) => f.level === 'ok').map((f) => f.holder)).toEqual(['users', 'admins', 'serviceUser']);
        expect(findings.filter((f) => f.level !== 'ok')).toEqual([{ level: 'warn', rule: 6, holder: 'admins', right: '', detail: 'rightsCheck.leaderRolesUnverified' }]);
    });

    it('rule 1: a right of the table missing on one role is a fail naming the role and the right', () => {
        const input = good({
            groups: {
                users: group('users'),
                admins: group('admins', {
                    roles: [
                        { roleId: 210, rights: granted('admins') },
                        { roleId: 211, rights: granted('admins').filter((r) => r.authId !== auth('churchgroup:view group')) },
                    ],
                }),
            },
        });
        expect(problems(checkRights(input))).toEqual([{ level: 'fail', rule: 1, holder: 'admins', roleId: 211, right: 'churchgroup:view group', detail: 'rightsCheck.missing' }]);
    });

    it('rule 1: a right on too few categories is missing; -1 (all) counts as granted', () => {
        const vcd = auth('ctpassstore:view custom data');
        const narrow = withRoleRights('admins', (rights) => rights.map((r) => (r.authId === vcd ? { authId: vcd, dataId: [CATEGORIES.access] } : r)));
        expect(problems(checkRights(narrow))).toContainEqual(expect.objectContaining({ level: 'fail', rule: 1, right: 'ctpassstore:view custom data' }));
        const all = withRoleRights('admins', (rights) => rights.map((r) => (r.authId === vcd ? { authId: vcd, dataId: [-1] } : r)));
        expect(problems(checkRights(all)).filter((f) => f.rule === 1)).toEqual([]);
    });

    it('rule 1: an empty group of roles or a missing service-user right is a fail', () => {
        expect(problems(checkRights(good({ groups: { ...good().groups, users: group('users', { roles: [] }) } }))).map((f) => [f.rule, f.level, f.holder])).toEqual(
            Array(4).fill([1, 'fail', 'users']),
        );
        const noArchive = { ...S1_TO_S4, churchdb: { ...S1_TO_S4.churchdb, 'view archive': false } };
        expect(problems(checkRights(good({ serviceUser: { personId: SERVICE, createdBySetup: true, rights: noArchive } })))).toEqual([
            { level: 'fail', rule: 1, holder: 'serviceUser', right: 'churchdb:view archive', detail: 'rightsCheck.missing' },
        ]);
    });

    it('rule 2: a group with a module right the table doesn’t give its role is a warn; for the service user a fail', () => {
        const write = withRoleRights('users', (rights) => [...rights, { authId: auth('ctpassstore:edit custom data'), dataId: [CATEGORIES.settings] }]);
        expect(problems(checkRights(write))).toEqual([{ level: 'warn', rule: 2, holder: 'users', roleId: 200, right: 'ctpassstore:edit custom data', detail: 'rightsCheck.extraExtension' }]);
        const vcd = auth('ctpassstore:view custom data');
        const wider = withRoleRights('users', (rights) => rights.map((r) => (r.authId === vcd ? { authId: vcd, dataId: [CATEGORIES.settings, CATEGORIES.access] } : r)));
        expect(problems(checkRights(wider))).toEqual([expect.objectContaining({ level: 'warn', rule: 2, right: 'ctpassstore:view custom data' })]);
        const category = { ...S1_TO_S4, ctpassstore: { ...S1_TO_S4.ctpassstore, 'create custom category': true } };
        expect(problems(checkRights(good({ serviceUser: { personId: SERVICE, createdBySetup: true, rights: category } })))).toEqual([
            { level: 'fail', rule: 2, holder: 'serviceUser', right: 'ctpassstore:create custom category', detail: 'rightsCheck.extraExtension' },
        ]);
    });

    it('rule 3: a setup-created group with other rights is a warn, a church’s own group keeps them; administrative rights of the service user fail', () => {
        const extra = (createdBySetup: boolean) => withRoleRights('users', (rights) => [...rights, { authId: auth('churchdb:write access'), dataId: null }], createdBySetup);
        expect(problems(checkRights(extra(true)))).toEqual([{ level: 'warn', rule: 3, holder: 'users', roleId: 200, right: 'churchdb:write access', detail: 'rightsCheck.extraOther' }]);
        expect(problems(checkRights(extra(false)))).toEqual([]);
        // A right the catalog doesn't name (e.g. a group-internal one) is named by its auth ID.
        expect(problems(checkRights(withRoleRights('admins', (rights) => [...rights, { authId: 10130, dataId: null }])))).toEqual([expect.objectContaining({ rule: 3, right: 'authId 10130' })]);
        const admin = { ...S1_TO_S4, churchcore: { 'administer persons': true } };
        expect(problems(checkRights(good({ serviceUser: { personId: SERVICE, createdBySetup: false, rights: admin } })))).toEqual([
            { level: 'fail', rule: 3, holder: 'serviceUser', right: 'churchcore:administer persons', detail: 'rightsCheck.administrative' },
        ]);
    });

    it('rule 4: others with write access or read access to access are a warn naming them', () => {
        const holders = [
            ...categoryHolders(),
            { right: 'ctpassstore:edit custom data', category: 'settings' as const, holders: [{ personId: 77, originTypes: ['person'] }] },
            // A user (users group) may read settings, not access.
            { right: 'ctpassstore:view custom data', category: 'access' as const, holders: [{ personId: 3, originTypes: ['status'] }] },
            // A super admin without an own grant doesn't hold the module's rights (measured).
            { right: 'ctpassstore:create custom data', category: 'encryptionSettings' as const, holders: [{ personId: 66, originTypes: ['superAdmin'] }] },
        ];
        expect(problems(checkRights(good({ categoryHolders: holders })))).toEqual([
            { level: 'warn', rule: 4, holder: 'person 77', personId: 77, right: 'ctpassstore:edit custom data (settings)', detail: 'rightsCheck.othersWithAccess' },
            { level: 'warn', rule: 4, holder: 'person 3', personId: 3, right: 'ctpassstore:view custom data (access)', detail: 'rightsCheck.othersWithAccess' },
        ]);
    });

    it('O1 on the operator isn’t reported', () => {
        const o1 = ['view custom data', 'create custom data', 'edit custom data', 'delete custom data'].flatMap((key) =>
            (['settings', 'access', 'encryptionSettings', 'passwordStore'] as const).map((category) => ({ right: `ctpassstore:${key}`, category, holders: [{ personId: OPERATOR, originTypes: ['person', 'superAdmin'] }] })),
        );
        expect(problems(checkRights(good({ categoryHolders: o1 })))).toEqual([]);
        // The same rights on a super admin who isn't an operator are reported.
        // Rule 4 looks at writes on every category (12) and at reading access (1), not at reading the others.
        expect(problems(checkRights(good({ categoryHolders: o1, operatorIds: [] }))).length).toBe(13);
    });

    it('rules 4 and 6: unknown holders say they couldn’t verify instead of ok', () => {
        expect(problems(checkRights(good({ categoryHolders: 'unknown', membershipEditors: 'unknown' })))).toEqual([
            { level: 'warn', rule: 4, holder: 'others', right: '', detail: 'rightsCheck.unverifiedHolders' },
            { level: 'warn', rule: 6, holder: 'admins', right: '', detail: 'rightsCheck.unverifiedMembership' },
        ]);
    });

    it('rule 5: a missing or inactive group, an unmapped or deleted service user is a fail', () => {
        const admins = (d: GroupInput['details']) => good({ groups: { ...good().groups, admins: group('admins', { details: d }) } });
        expect(problems(checkRights(admins('missing')))).toEqual([{ level: 'fail', rule: 5, holder: 'admins', right: '', detail: 'rightsCheck.groupMissing' }]);
        expect(problems(checkRights(admins(details({ groupStatusId: 2 }))))).toEqual([{ level: 'fail', rule: 5, holder: 'admins', right: '', detail: 'rightsCheck.groupInactive' }]);
        expect(problems(checkRights(admins(details({ groupStatusId: undefined }))))).toEqual([{ level: 'warn', rule: 5, holder: 'admins', right: '', detail: 'rightsCheck.unverifiedGroup' }]);
        const unmapped = problems(checkRights(good({ serviceUser: null })));
        expect(unmapped.filter((f) => f.rule === 5)).toEqual([{ level: 'fail', rule: 5, holder: 'serviceUser', right: '', detail: 'rightsCheck.serviceUserNotMapped' }]);
        // Without a mapped service user, the person who writes passwordStore is just another person with access.
        expect(unmapped.filter((f) => f.rule === 4).map((f) => f.personId)).toEqual([SERVICE, SERVICE]);
        expect(problems(checkRights(good({ serviceUser: { personId: SERVICE, createdBySetup: true, rights: 'missing' } })))).toEqual([
            { level: 'fail', rule: 5, holder: 'serviceUser', right: '', detail: 'rightsCheck.serviceUserMissing' },
        ]);
    });

    it('unreadable roles or service-user rights say so instead of ok', () => {
        expect(problems(checkRights(good({ groups: { ...good().groups, users: group('users', { roles: 'unknown' }) } })))).toEqual([
            { level: 'warn', rule: 1, holder: 'users', right: '', detail: 'rightsCheck.unverifiedRoles' },
        ]);
        expect(problems(checkRights(good({ serviceUser: { personId: SERVICE, createdBySetup: true, rights: 'unknown' } })))).toEqual([
            { level: 'warn', rule: 1, holder: 'serviceUser', right: '', detail: 'rightsCheck.unverifiedServiceUser' },
        ]);
    });

    it('rule 6 (b): an open, auto-accepting or dynamic admin group is a warn; an unreadable setting says so', () => {
        const admins = (d: Partial<CtGroupDetails>) => good({ groups: { ...good().groups, admins: group('admins', { details: details(d) }) } });
        expect(problems(checkRights(admins({ isOpenForMembers: true, autoAccept: true, dynamicGroupStatus: 'manual' }))).map((f) => [f.rule, f.level, f.detail])).toEqual([
            [6, 'warn', 'rightsCheck.adminGroupOpen'],
            [6, 'warn', 'rightsCheck.adminGroupAutoAccept'],
            [6, 'warn', 'rightsCheck.adminGroupDynamic'],
        ]);
        expect(problems(checkRights(admins({ dynamicGroupStatus: 'none' })))).toEqual([]);
        const unreadable = good({ groups: { ...good().groups, admins: group('admins', { details: 'unknown' }) } });
        expect(problems(checkRights(unreadable)).filter((f) => f.rule === 6)).toEqual(
            ['isOpenForMembers', 'autoAccept', 'dynamicGroupStatus'].map((right) => ({ level: 'warn', rule: 6, holder: 'admins', right, detail: 'rightsCheck.unverifiedAdminGroupSettings' })),
        );
        expect(problems(checkRights(admins({ autoAccept: undefined })))).toEqual([{ level: 'warn', rule: 6, holder: 'admins', right: 'autoAccept', detail: 'rightsCheck.unverifiedAdminGroupSettings' }]);
    });

    it('rule 6 (c): whoever may edit the admin group’s memberships is a warn, except the operator', () => {
        const editors = [
            { right: 'churchdb:edit group memberships of group', holders: [{ personId: 50, originTypes: ['groupRole'] }] },
            { right: 'churchcore:administer persons', holders: [{ personId: OPERATOR, originTypes: ['superAdmin'] }] },
        ];
        expect(problems(checkRights(good({ membershipEditors: editors })))).toEqual([
            { level: 'warn', rule: 6, holder: 'person 50', personId: 50, right: 'churchdb:edit group memberships of group', detail: 'rightsCheck.membershipEditor' },
        ]);
    });

    it('every finding text exists in both languages', () => {
        const inputs = [good({ categoryHolders: 'unknown', membershipEditors: 'unknown', serviceUser: null }), good({ groups: { users: group('users', { details: 'missing' }), admins: group('admins', { details: details({ isOpenForMembers: true, autoAccept: undefined }) }) } })];
        const statuses = (...given: boolean[]) => given.map((g, i) => ({ name: `S${i}`, given: g }));
        inputs.push(good({ ownDataStatuses: 'unknown' }), good({ ownDataStatuses: statuses(false) }), good({ ownDataStatuses: statuses(true, false) }));
        for (const finding of inputs.flatMap(checkRights)) {
            const [section, key] = finding.detail.split('.') as ['rightsCheck', string];
            expect(section).toBe('rightsCheck');
            expect(typeof (de.rightsCheck as Record<string, string>)[key], key).toBe('string');
            expect(typeof (en.rightsCheck as Record<string, string>)[key], key).toBe('string');
        }
        for (const { rightsCheck } of [de, en]) {
            for (const placeholder of ['{right}', '{statuses}']) expect(rightsCheck.ownDataPartly).toContain(placeholder);
            for (const text of [rightsCheck.ownDataMissing, rightsCheck.unverifiedOwnData]) expect(text).toContain('{right}');
        }
    });
});

// One deliberate difference isn't a shared case: only this check asks for the level for own data (backend spec 4.8).
describe('shared service-user cases (same verdict as the backend)', () => {
    it('has the cases that pin both checks agree (wizard spec 3.4 rule 4)', () => {
        expect(shared.departments).toEqual(IDS.departmentIds);
        expect(shared.cases.map((c) => c.name)).toEqual(expect.arrayContaining(['S1-S4 exactly', 'plus churchcore administer persons', 'S3 missing', 'S4 for one department only']));
    });

    it.each(shared.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
        const findings = checkRights(good({ serviceUser: { personId: SERVICE, createdBySetup: true, rights: withIds(c.rights) } })).filter((f) => f.holder === 'serviceUser');
        expect(findings.some((f) => f.level === 'fail') ? 'fail' : 'ok', JSON.stringify(findings)).toBe(c.expected);
    });
});

describe('the service user’s level for its own data (S4)', () => {
    const OWN = 'security level view own data';
    const verdict = (level: unknown) => {
        const churchdb: Record<string, unknown> = { ...S1_TO_S4.churchdb, [OWN]: level };
        if (level === undefined) delete churchdb[OWN];
        const rights = { ...S1_TO_S4, churchdb };
        return problems(checkRights(good({ serviceUser: { personId: SERVICE, createdBySetup: true, rights } })));
    };

    it.each([[[1]], [[2]], [[1, 2]], [[3]], [[0, 2]], [['2', 1]]])('level %j is enough: any level from 1 up', (level) => {
        expect(verdict(level)).toEqual([]);
    });

    it.each([[undefined], [[]], [[0]], [[-1]], [['2']], [[1.5]], [2], [true], [null]])('%j is a missing right (fail closed)', (level) => {
        expect(verdict(level)).toEqual([{ level: 'fail', rule: 1, holder: 'serviceUser', right: `churchdb:${OWN}`, detail: 'rightsCheck.missing' }]);
    });
});

describe('members see their own login name', () => {
    const OWN = 'churchdb:security level view own data';
    const level = (dataId: number[]): DomainRight => ({ authId: auth(OWN), dataId });
    const STATUSES = (member: boolean, friend: boolean) => [
        { name: 'Mitglied', given: member },
        { name: 'Freund', given: friend },
    ];
    /** The users group with the level on some of its two roles; the admins' roles have none. */
    const input = (roleLevels: (number[] | null)[], ownDataStatuses: RightsInput['ownDataStatuses']) =>
        good({
            ownDataStatuses,
            groups: {
                ...good().groups,
                users: group('users', { roles: roleLevels.map((l, i) => ({ roleId: 200 + i, rights: [...granted('users'), ...(l ? [level(l)] : [])] })) }),
            },
        });
    const own = (i: RightsInput, holder = 'users') => problems(checkRights(i)).filter((f) => f.holder === holder);
    const finding = (detail: string, more = {}) => [{ level: 'warn', rule: 1, holder: 'users', right: OWN, detail: `rightsCheck.${detail}`, ...more }];

    it('no status and no role of the group gives the right: a warn for both groups', () => {
        expect(own(input([null, null], STATUSES(false, false)))).toEqual(finding('ownDataMissing'));
        expect(own(input([null, null], STATUSES(false, false)), 'admins')).toEqual([{ ...finding('ownDataMissing')[0], holder: 'admins' }]);
    });

    it('a church’s own groups are checked too, also when their details can’t be read', () => {
        for (const over of [{ createdBySetup: false }, { createdBySetup: false, details: 'unknown' as const }]) {
            const groups = { users: group('users', over), admins: group('admins', over) };
            const findings = checkRights(good({ ownDataStatuses: STATUSES(false, false), groups }));
            expect(findings.filter((f) => f.detail === 'rightsCheck.ownDataMissing').map((f) => f.holder)).toEqual(['users', 'admins']);
        }
    });

    it('a group without roles gives nobody the right', () => {
        expect(own(input([], STATUSES(false, false))).filter((f) => f.rule === 1 && f.right === OWN)).toEqual(finding('ownDataMissing'));
    });

    it('every role gives it: ok whatever the statuses give, also when they can’t be read', () => {
        expect(own(input([[1], [3]], STATUSES(false, false)))).toEqual([]);
        expect(own(input([[1], [3]], 'unknown'))).toEqual([]);
    });

    it('every status gives it: ok without a grant on the roles', () => {
        expect(own(input([null, null], STATUSES(true, true)))).toEqual([]);
    });

    it('some statuses or only some roles give it: names the statuses without it instead of ok', () => {
        expect(own(input([null, null], STATUSES(true, false)))).toEqual(finding('ownDataPartly', { statuses: ['Freund'] }));
        expect(own(input([[2], null], STATUSES(false, false)))).toEqual(finding('ownDataPartly', { statuses: ['Mitglied', 'Freund'] }));
    });

    it('a level of 0 on a role is no level', () => {
        expect(own(input([[0], [0]], STATUSES(false, false)))).toEqual(finding('ownDataMissing'));
    });

    it('unreadable statuses, no statuses or an unknown right: says it couldn’t verify', () => {
        expect(own(input([null, null], 'unknown'))).toEqual(finding('unverifiedOwnData'));
        expect(own(input([null, null], []))).toEqual(finding('unverifiedOwnData'));
        const catalog = new Map([...CATALOG].filter(([key]) => key !== OWN));
        expect(own({ ...good(), ids: { ...IDS, catalog } })).toEqual(finding('unverifiedOwnData'));
    });

    it('unreadable roles are reported once, a missing group only as missing', () => {
        const roles = good({ ownDataStatuses: STATUSES(false, false), groups: { ...good().groups, users: group('users', { roles: 'unknown' }) } });
        expect(own(roles).map((f) => f.detail)).toEqual(['rightsCheck.unverifiedRoles']);
        const missing = good({ ownDataStatuses: STATUSES(false, false), groups: { ...good().groups, users: group('users', { details: 'missing' }) } });
        expect(own(missing).map((f) => f.detail)).toEqual(['rightsCheck.groupMissing']);
    });

    it('the right on a role of a setup-created group isn’t called unneeded; another level right still is', () => {
        for (const holder of ['users', 'admins'] as const) {
            expect(problems(checkRights(withRoleRights(holder, (r) => [...r, level([2])])))).toEqual([]);
        }
        const person = { authId: auth('churchdb:security level person'), dataId: [2] };
        expect(problems(checkRights(withRoleRights('users', (r) => [...r, level([2]), person]))).map((f) => [f.rule, f.right])).toEqual([[3, 'churchdb:security level person']]);
    });
});

describe('effectiveRightsOf', () => {
    it('gives the shape of /permissions/global: module, right, effective value', () => {
        expect(
            effectiveRightsOf([
                { module: 'churchdb', auth: 'view alldata', authId: 1, originTypes: ['person'], effectiveValue: [1, 2] },
                { module: 'churchdb', auth: 'view', authId: 2, originTypes: ['status'], effectiveValue: true },
                { module: 'ctpassstore', auth: 'view', authId: 3, originTypes: [], effectiveValue: false },
            ]),
        ).toEqual({ churchdb: { 'view alldata': [1, 2], view: true }, ctpassstore: { view: false } });
    });
});

describe('loadRightsInput', () => {
    const access = (serviceUser = true): AccessV2 => ({
        schema: 2,
        revision: 1,
        groups: { users: { groupId: USERS, createdBySetup: true }, admins: { groupId: ADMINS, createdBySetup: true } },
        ...(serviceUser ? { serviceUser: { personId: SERVICE, createdBySetup: true } } : {}),
        machineClients: [],
    });
    async function provisioned() {
        const ct = instance();
        await ct.applyPermissions([
            ...changesFor('users', { kind: 'group', roleIds: [200, 201] }, IDS),
            ...changesFor('admins', { kind: 'group', roleIds: [210, 211] }, IDS),
            ...changesFor('serviceUser', { kind: 'person', personId: SERVICE }, IDS),
            ...changesFor('operator', { kind: 'person', personId: OPERATOR }, IDS),
        ]);
        return ct;
    }

    it('reads back what the setup granted, and the check finds it complete', async () => {
        const input = await loadRightsInput(await provisioned(), IDS, access());
        expect(input.operatorIds).toEqual([OPERATOR]);
        expect(input.groups.admins.memberIds).toEqual([OPERATOR, 2]);
        expect(input.serviceUser?.rights).toMatchObject({ churchdb: { 'view alldata': [1, 2] }, ctpassstore: { 'create custom data': [CATEGORIES.passwordStore] } });
        expect(problems(checkRights(input))).toEqual([]);
    });

    it('reads which statuses give the level for own data', async () => {
        const ct = await provisioned();
        const { statuses } = await ct.personMasterdata();
        const last = statuses.at(-1)!;
        await ct.applyPermissions([{ domainType: 'status', domainId: last.id, operation: 'delete', authId: auth('churchdb:security level view own data'), dataId: [1] }]);
        const input = await loadRightsInput(ct, IDS, access());
        expect(input.ownDataStatuses).toEqual(statuses.map((x) => ({ name: x.name, given: x.id !== last.id })));
        expect(problems(checkRights(input)).map((f) => [f.holder, f.detail, f.statuses])).toEqual([
            ['users', 'rightsCheck.ownDataPartly', [last.name]],
            ['admins', 'rightsCheck.ownDataPartly', [last.name]],
        ]);
    });

    it('a failed read of the statuses is unknown, the other parts stay', async () => {
        const ct = await provisioned();
        const input = await loadRightsInput({ ...ct, personMasterdata: () => Promise.reject(new CtHttpError(500, 'boom')) }, IDS, access());
        expect(input.ownDataStatuses).toBe('unknown');
        expect(problems(checkRights(input)).map((f) => f.detail)).toEqual(['rightsCheck.unverifiedOwnData', 'rightsCheck.unverifiedOwnData']);
    });

    it('one status that can’t be read makes all of them unknown: it isn’t named as giving no level', async () => {
        const ct = await provisioned();
        const { statuses } = await ct.personMasterdata();
        const read = ct.domainPermissions;
        const domainPermissions: typeof read = (type, id) => (type === 'status' && id === statuses[0]!.id ? Promise.reject(new CtHttpError(500, 'boom')) : read(type, id));
        const input = await loadRightsInput({ ...ct, domainPermissions }, IDS, access());
        expect(input.ownDataStatuses).toBe('unknown');
        expect(problems(checkRights(input)).map((f) => f.detail)).toEqual(['rightsCheck.unverifiedOwnData', 'rightsCheck.unverifiedOwnData']);
    });

    it('a status with level 0 gives none', async () => {
        const ct = await provisioned();
        const { statuses } = await ct.personMasterdata();
        await ct.applyPermissions([{ domainType: 'status', domainId: statuses[0]!.id, operation: 'replace', authId: auth('churchdb:security level view own data'), dataId: [0] }]);
        const input = await loadRightsInput(ct, IDS, access());
        expect(input.ownDataStatuses).toEqual(statuses.map((x, i) => ({ name: x.name, given: i !== 0 })));
    });

    it('a grant ChurchTools dropped silently (unknown ID) shows as missing when read back', async () => {
        const ct = instance();
        // As measured: bulk accepts an unknown person without effect, so only reading back tells.
        await ct.applyPermissions(changesFor('serviceUser', { kind: 'person', personId: 12345 }, IDS));
        const findings = checkRights(await loadRightsInput(ct, IDS, access()));
        expect(findings.filter((f) => f.holder === 'serviceUser' && f.level === 'fail' && f.rule === 1)).toHaveLength(11);
    });

    it('a deleted group is missing; without the admin right the holders are unknown', async () => {
        const ct = await provisioned();
        ct.setGroups([{ id: USERS, name: 'CtPassStore Nutzer', memberIds: [3, 4] }]);
        expect((await loadRightsInput(ct, IDS, access())).groups.admins.details).toBe('missing');
        const plain = ct.as(2, { ...NO_RIGHTS, view: true });
        const input = await loadRightsInput(plain, IDS, access(false));
        expect(input.categoryHolders).toBe('unknown');
        expect(input.membershipEditors).toBe('unknown');
        expect(input.groups.admins.roles).toBe('unknown');
        expect(input.serviceUser).toBeNull();
    });
});
