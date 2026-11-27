import { describe, expect, it } from 'vitest';
import { CtHttpError, type DomainRight } from 'ct-utils';
import { eventuallyCt, expectSaveAdds, requireUnassigned, secondCategory, tempLabel, throwawayPerson, type CtContractSubject } from 'ct-utils/testing';
import { effectiveRightsOf, serviceUserFindings } from '@/setup/check-rights';
import { revokeChanges } from '@/setup/group-change';
import { createBackendOAuthClient, deleteBackendOAuthClient } from '@/setup/provision/oauth-client';
import { changesFor, type RightIds } from '@/setup/rights';

/**
 * The ChurchTools contract cases that need the app's own setup code (the group change's revoke, the OAuth client
 * provisioning, the service-user check). They run next to `defineCtContract` from `ct-utils/testing`, with the same
 * subject: against the fake (`src/setup/fake.contract.test.ts`) and against the real test instance
 * (`tests/contract/ct.contract.test.ts`).
 */
export function defineAppCtContract(name: string, make: () => Promise<CtContractSubject>): void {
    describe(`ChurchTools app contract: ${name}`, () => {
        it('the group change’s revoke (wizard spec 3.2: replace with the rest) keeps the other selection of an assignment', async (ctx) => {
            const s = await make();
            if (!s.rights) return ctx.skip();
            const { admin, categoryId, undo, groupRoleIds } = s.rights;
            const moduleId = (await s.moduleId(s.moduleKey)) as number;
            const other = await secondCategory(s, moduleId);
            const roleId = groupRoleIds[0]!;
            const authId = (await admin.permissionDefinitions()).get(`${s.moduleKey}:view custom data`)!;
            const row = async () => (await admin.domainPermissions('group_role', roleId)).find((r) => r.authId === authId);
            // Only on a role without this right: the cleanup removes the whole assignment.
            requireUnassigned(await row(), `view custom data on group role ${roleId}`);
            const clear = () => admin.applyPermissions([{ domainType: 'group_role', domainId: roleId, operation: 'replace', authId, dataId: [] }]);
            undo(`group role ${roleId}: view custom data removed (revoke case)`, async () => {
                if ((await row()) !== undefined) await clear();
            });
            await admin.applyPermissions([{ domainType: 'group_role', domainId: roleId, operation: 'save', authId, dataId: [categoryId, other.id] }]);
            try {
                await eventuallyCt(async () => expect([...((await row())?.dataId ?? [])].sort((a, b) => a - b)).toEqual([categoryId, other.id].sort((a, b) => a - b)));
                const changes = revokeChanges([{ domainType: 'group_role', domainId: roleId, operation: 'delete', authId, dataId: [categoryId] }], new Map([[roleId, await admin.domainPermissions('group_role', roleId)]]));
                expect(changes).toEqual([{ domainType: 'group_role', domainId: roleId, operation: 'replace', authId, dataId: [other.id] }]);
                await admin.applyPermissions(changes);
                await eventuallyCt(async () => expect((await row())?.dataId).toEqual([other.id]));
            } finally {
                if ((await row()) !== undefined) await clear();
            }
            await eventuallyCt(async () => expect(await row()).toBeUndefined());
        });

        // The app half of ct-utils' status-domain case (bulk save, replace, holders and status 0): there the `replace`
        // is written by hand; here the group change's removal (wizard spec 3.2) is built as part A builds it
        // (`revokeChanges`). It redoes the save first, as the generic case has undone its own.
        it('status domain: bulk save, replace (the group change’s revoke), holders and status 0 (app)', async (ctx) => {
            const s = await make();
            if (!s.rights) return ctx.skip();
            const { admin, undo } = s.rights;
            // Never on a secret category, not even a view right: only the ones the subject names as safe.
            const picked = (s.rights.statusCategoryIds ?? []).slice(0, 2);
            if (picked.length === 0) return ctx.skip(); // no category the subject allows a view right on
            const [first] = picked as [number, ...number[]];
            const authId = (await admin.permissionDefinitions()).get(`${s.moduleKey}:view custom category`)!;
            // A status other than 0 that doesn't hold this right yet (so the restore is `[]`); the last one first, as the
            // statuses that were added later tend to have the fewest persons.
            const statuses = [...(await admin.personMasterdata()).statuses].reverse().filter((x) => x.id !== 0);
            let statusId: number | undefined;
            let before: DomainRight[] = [];
            for (const status of statuses) {
                const rows = await admin.domainPermissions('status', status.id);
                if (!rows.some((r) => r.authId === authId)) {
                    statusId = status.id;
                    before = rows;
                    break;
                }
            }
            if (statusId === undefined) throw new Error('Every status except 0 holds "view custom category" already; the status case needs one that does not');
            const id = statusId;
            const row = async () => (await admin.domainPermissions('status', id)).find((r) => r.authId === authId);
            const others = async () => (await admin.domainPermissions('status', id)).filter((r) => r.authId !== authId);
            const sorted = (rights: DomainRight[]) => [...rights].sort((a, b) => a.authId - b.authId);
            const ids = async () => [...((await row())?.dataId ?? [])].sort((a, b) => a - b);
            // The restore: the right is absent before, so remove the whole assignment (`replace` with `[]`). Registered
            // before the first write; it also runs when the case fails.
            const clear = () => admin.applyPermissions([{ domainType: 'status', domainId: id, operation: 'replace', authId, dataId: [] }]);
            undo(`status ${id}: view custom category removed (status app case)`, async () => {
                if ((await row()) !== undefined) await clear();
                await eventuallyCt(async () => expect(await row()).toBeUndefined());
            });

            // 1. `save` with domainType status grants the right on the safe categories, read back from the status.
            await admin.applyPermissions([{ domainType: 'status', domainId: id, operation: 'save', authId, dataId: picked }]);
            try {
                await eventuallyCt(async () => expect(await ids()).toEqual([...picked].sort((a, b) => a - b)));
                expect(sorted(await others())).toEqual(sorted(before)); // the status' other rights are untouched

                // 2. The group change's removal as part A builds it (`revokeChanges`): `replace` with the rest of the selection
                // removes exactly the one category and keeps the other. With only one safe category it is `[id]` → `[]`.
                const table = [{ domainType: 'status' as const, domainId: id, operation: 'save' as const, authId, dataId: [first] }];
                const changes = revokeChanges(table, new Map([[id, await admin.domainPermissions('status', id)]]));
                const rest = picked.filter((x) => x !== first);
                expect(changes).toEqual([{ domainType: 'status', domainId: id, operation: 'replace', authId, dataId: rest }]);
                await admin.applyPermissions(changes);
                if (rest.length === 0) await eventuallyCt(async () => expect(await row()).toBeUndefined());
                else await eventuallyCt(async () => expect(await ids()).toEqual(rest));
                expect(sorted(await others())).toEqual(sorted(before));
            } finally {
                if ((await row()) !== undefined) await clear();
            }
            await eventuallyCt(async () => expect(await row()).toBeUndefined());
        }, 120_000);

        // The right the finding is about: grantLogin saves the backend's OAuth client into `login to external system` on
        // every role of an existing group, which may hold the church's other OAuth clients already.
        it('bulk save adds to the OAuth clients a group role holds in login to external system ([a], save [b] → [a, b])', async (ctx) => {
            const s = await make();
            if (!s.rights || !s.provision) return ctx.skip();
            const { admin, undo, groupRoleIds } = s.rights;
            const authId = (await admin.permissionDefinitions()).get('churchcore:login to external system')!;
            // Measured 2026-11-15: ChurchTools refuses a second client with the same name (400), so the second one has its
            // own (tests/contract/instance.ts removes leftovers of both names). Both are deleted at the end of this case,
            // not only by the undo list, so the later OAuth client cases can use the name again.
            const label = tempLabel(s.moduleKey);
            const clients: { id: number; identifier: string; deleted: boolean }[] = [];
            try {
                for (const clientName of [label, `${label} 2`]) {
                    const created = await createBackendOAuthClient(admin, 'https://example.church.tools', { name: clientName });
                    const client = { id: created.id, identifier: created.identifier, deleted: false };
                    clients.push(client);
                    // Registered right after the create; undone after the assignment that names it (LIFO).
                    undo(`temporary OAuth client ${created.id} deleted (login save-adds case)`, async () => {
                        if (!client.deleted) await deleteBackendOAuthClient(admin, client.identifier);
                    });
                }
                await expectSaveAdds(admin, undo, { domainType: 'group_role', domainId: groupRoleIds[0]!, authId, what: 'login to external system' }, clients[0]!.id, clients[1]!.id);
            } finally {
                for (const client of [...clients].reverse()) {
                    await deleteBackendOAuthClient(admin, client.identifier);
                    client.deleted = true;
                }
            }
        });

        it('create and delete an OAuth client', async (ctx) => {
            const s = await make();
            if (!s.rights || !s.provision) return ctx.skip();
            const { admin, undo } = s.rights;
            // The name is the contract layer's (tests/contract/instance.ts TEMP_NAME): a crashed run's leftover is found by it.
            const created = await createBackendOAuthClient(admin, 'https://example.church.tools', { name: tempLabel(s.moduleKey) });
            // Registered right after the create, before anything can fail; once deleted, there is nothing left to undo.
            let deleted = false;
            undo('temporary OAuth client deleted', async () => {
                if (!deleted) await deleteBackendOAuthClient(admin, created.identifier);
            });
            expect(created.id).toBeGreaterThan(0);
            expect(created.identifier).not.toBe('');
            expect(created.secret).not.toBe('');
            // The numeric ID (the login right's dataId) is found by the identifier.
            expect(await admin.oauthClientNumericId(created.identifier)).toBe(created.id);
            await deleteBackendOAuthClient(admin, created.identifier);
            deleted = true;
            expect(await admin.oauthClientNumericId(created.identifier)).toBeNull();
            // Gone: a second delete is refused.
            await expect(deleteBackendOAuthClient(admin, created.identifier)).rejects.toBeInstanceOf(CtHttpError);
        });

        it('S1–S4 on a new person: security level person is a list and the service-user check passes', async (ctx) => {
            const s = await make();
            if (!s.rights || !s.provision) return ctx.skip();
            const { admin, categoryId, undo } = s.rights;
            const { id } = await throwawayPerson(s);
            const ids: RightIds = {
                catalog: await admin.permissionDefinitions(),
                // The cases may use one category only; S2/S3 on it for every name is enough for the shape.
                categories: { settings: categoryId, access: categoryId, encryptionSettings: categoryId, passwordStore: categoryId },
                departmentIds: (await admin.personMasterdata()).departments.map((d) => d.id),
            };
            const changes = changesFor('serviceUser', { kind: 'person', personId: id }, ids);
            undo(`temporary person ${id}: S1–S4 removed`, () => admin.applyPermissions(changes.map((c) => ({ ...c, operation: 'delete' as const }))));
            await admin.applyPermissions(changes);
            await eventuallyCt(async () => {
                const origins = await admin.permissionOrigins(id);
                // Measured 2026-11-15: ChurchTools answers a plain number (1, from the status); the layer gives [1].
                const level = origins.find((o) => o.module === 'churchdb' && o.auth === 'security level person');
                if (level) expect(Array.isArray(level.effectiveValue)).toBe(true);
                const failed = serviceUserFindings({ personId: id, createdBySetup: true, rights: effectiveRightsOf(origins) }, ids).filter((f) => f.level === 'fail');
                expect(failed).toEqual([]);
            });
        });
    });
}
