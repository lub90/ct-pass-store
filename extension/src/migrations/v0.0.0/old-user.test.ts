import { describe, expect, it } from 'vitest';
import { oldUserRefusal } from './old-user';

const facts = { operatorId: 1, serviceUserId: 2 as number | null, groupMembers: new Set([3, 4]) };

describe('oldUserRefusal (Review Focus 4)', () => {
    it('refuses the operator, the new service user and members of the users or admins group, each with its reason', () => {
        expect(oldUserRefusal(1, facts)).toBe('operator');
        expect(oldUserRefusal(2, facts)).toBe('serviceUser');
        expect(oldUserRefusal(3, facts)).toBe('member');
        expect(oldUserRefusal(4, facts)).toBe('member');
    });
    it('allows any other person', () => {
        expect(oldUserRefusal(5, facts)).toBeNull();
    });
    it('works without a service user yet', () => {
        expect(oldUserRefusal(2, { ...facts, serviceUserId: null })).toBeNull();
        expect(oldUserRefusal(1, { ...facts, serviceUserId: null })).toBe('operator');
    });
    it('checks operator first, then service user, then member', () => {
        const all = { operatorId: 1, serviceUserId: 1, groupMembers: new Set([1]) };
        expect(oldUserRefusal(1, all)).toBe('operator');
        expect(oldUserRefusal(2, { operatorId: 1, serviceUserId: 2, groupMembers: new Set([2]) })).toBe('serviceUser');
    });
});
