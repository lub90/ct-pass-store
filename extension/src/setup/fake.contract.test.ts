import type { Permissions } from 'ct-utils';
import { createFakeChurchTools, defineCtContract, type CtContractSubject, type FakeCtSeed } from 'ct-utils/testing';
import { withOwnDataLevel } from '@/dev/fake-own-data';
import { EXTENSION_KEY } from '@/config';
import { defineAppCtContract } from './ct-contract-cases';

// The generic ChurchTools contract (ct-utils) and the app's own cases (`./ct-contract-cases`) against the fake, with
// ct-pass-store's module key. The fake's own controls and rights are tested in ct-utils.

const all = (ids: number[]): Permissions => ({
    view: true,
    'view custom category': ids,
    'create custom category': false,
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': ids,
    'create custom data': ids,
    'edit custom data': ids,
    'delete custom data': ids,
});

const seed = (over: Partial<FakeCtSeed> = {}): FakeCtSeed => ({
    moduleKey: EXTENSION_KEY,
    moduleId: 7,
    currentPersonId: 1,
    persons: [
        { id: 1, firstName: 'Anna', lastName: 'Admin' },
        { id: 2, firstName: 'Ben', lastName: 'Member' },
        { id: 3, firstName: 'Cora', lastName: 'Other' },
        { id: 4, firstName: 'Dan', lastName: 'Waiting' },
        { id: 5, firstName: 'Eva', lastName: 'Archived', archived: true },
    ],
    groups: [
        { id: 10, name: 'Team', memberIds: [1, 2, 5], inactiveMemberIds: [4] },
        { id: 11, name: 'Others', memberIds: [3] },
    ],
    categories: [{ id: 5, name: 'Settings', shorty: 'settings' }],
    values: [],
    permissions: all([5]),
    ...over,
});

async function subject(): Promise<CtContractSubject> {
    // A second category, so the revoke case has an assignment with two selections.
    const fake = withOwnDataLevel(
        createFakeChurchTools(
            seed({
                groupRoles: [{ id: 100, groupId: 10, isDefault: true }],
                superAdminIds: [1],
                categories: [
                    { id: 5, name: 'Settings', shorty: 'settings' },
                    { id: 6, name: 'Access', shorty: 'access' },
                ],
                permissions: { ...all([5, 6]), 'create custom category': true },
            }),
        ),
    );
    return {
        ...fake,
        provision: { adminId: 1, removeCategory: async () => undefined, removeGroup: async () => undefined, removePerson: async () => undefined },
        // statusCategoryIds: the two the status case picked here before it moved (settings first, then the other).
        rights: { admin: fake, personId: 2, personApi: async () => fake.as(2), categoryId: 5, undo: () => undefined, groupRoleIds: [100], memberId: 2, statusCategoryIds: [5, 6] },
        knownPersonId: 1,
        knownGroupId: 10,
        foreignGroupId: 11,
        moduleKey: EXTENSION_KEY,
        tempName: 'CtPassStore',
        anonymous: async () => createFakeChurchTools(seed({ currentPersonId: null })),
        limited: async () => createFakeChurchTools(seed({ permissions: all([]) })),
        readOnly: async () =>
            createFakeChurchTools(seed({ permissions: { ...all([5]), 'create custom data': [], 'edit custom data': [], 'delete custom data': [] } })),
        inactiveMemberId: 4,
        archivedMemberId: 5,
        writeCategoryId: 5,
    };
}

defineCtContract('in-memory fake', subject);
defineAppCtContract('in-memory fake', subject);
