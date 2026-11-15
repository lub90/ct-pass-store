import { describe, expect, it, vi } from 'vitest';
import type { CtApi } from '@/ct/api';
import { CtForbiddenError, CtHttpError } from '@/ct/errors';
import type { OriginEntry, Permissions } from '@/ct/types';
import { loadOperatorStatus, operatorStatus } from './operator';

const perms = (over: Partial<Permissions> = {}): Permissions => ({
    view: true,
    'create custom category': true,
    'view custom category': [],
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': [],
    'create custom data': [],
    'edit custom data': [],
    'delete custom data': [],
    ...over,
});
const entry = (auth: string, originTypes: string[]): OriginEntry => ({ module: 'ctpassstore', auth, authId: 1, originTypes, effectiveValue: true });
const SUPER = [entry('view', ['superAdmin', 'person']), entry('create custom category', ['superAdmin'])];

describe('operatorStatus', () => {
    it('superAdmin with both rights is operator', () => {
        expect(operatorStatus(perms(), SUPER)).toEqual({ operator: true, superAdmin: true, missing: [] });
    });

    it('superAdmin without create custom category is not, and missing names it', () => {
        expect(operatorStatus(perms({ 'create custom category': false }), SUPER)).toEqual({
            operator: false,
            superAdmin: true,
            missing: ['create custom category'],
        });
        expect(operatorStatus(perms({ view: false, 'create custom category': false }), SUPER).missing).toEqual(['view', 'create custom category']);
    });

    it('forbidden origins is not operator', () => {
        expect(operatorStatus(perms(), 'forbidden')).toEqual({ operator: false, superAdmin: false, missing: [] });
    });

    it('both rights without the superAdmin origin is not operator', () => {
        expect(operatorStatus(perms(), [entry('view', ['person']), entry('create custom category', ['groupRole'])])).toEqual({
            operator: false,
            superAdmin: false,
            missing: [],
        });
        expect(operatorStatus(perms(), []).operator).toBe(false);
    });

    it('only the boolean true counts as a right', () => {
        const odd = perms({ 'create custom category': 'true' as unknown as boolean, view: 1 as unknown as boolean });
        expect(operatorStatus(odd, SUPER)).toMatchObject({ operator: false, missing: ['view', 'create custom category'] });
    });
});

describe('loadOperatorStatus', () => {
    const ct = (origins: () => Promise<OriginEntry[]>) => ({ permissionOrigins: vi.fn(origins) }) as unknown as CtApi & { permissionOrigins: ReturnType<typeof vi.fn> };

    it('a non-admin with create custom category triggers exactly one origins call, and 403 is forbidden', async () => {
        const api = ct(() => Promise.reject(new CtForbiddenError('no', 'administer persons')));
        expect(await loadOperatorStatus(api, 7, perms())).toEqual({ operator: false, superAdmin: false, missing: [] });
        expect(api.permissionOrigins).toHaveBeenCalledTimes(1);
        expect(api.permissionOrigins).toHaveBeenCalledWith(7);
    });

    it('a super admin with both rights is operator after one call', async () => {
        const api = ct(() => Promise.resolve(SUPER));
        expect((await loadOperatorStatus(api, 7, perms())).operator).toBe(true);
        expect(api.permissionOrigins).toHaveBeenCalledTimes(1);
    });

    it('without create custom category no origins call', async () => {
        const api = ct(() => Promise.resolve(SUPER));
        expect(await loadOperatorStatus(api, 7, perms({ 'create custom category': false }))).toEqual({
            operator: false,
            superAdmin: false,
            missing: ['create custom category'],
        });
        expect(api.permissionOrigins).not.toHaveBeenCalled();
    });

    it('other errors are passed on', async () => {
        const api = ct(() => Promise.reject(new CtHttpError(500)));
        await expect(loadOperatorStatus(api, 7, perms())).rejects.toBeInstanceOf(CtHttpError);
    });
});
