import type { CtApi } from '@/ct/api';
import { CtForbiddenError } from '@/ct/errors';
import type { OriginEntry, Permissions } from '@/ct/types';

/**
 * The operator (wizard spec W3, 3.1): a ChurchTools super admin who has also granted themselves `view` and
 * `create custom category` of the module. Only they may run setup, reconnect, backup and restore. Display only:
 * ChurchTools decides every request.
 */
export interface OperatorStatus {
    operator: boolean;
    superAdmin: boolean;
    /** The rights of the two that the person doesn't hold themselves. */
    missing: ('view' | 'create custom category')[];
}

const OPERATOR_RIGHTS = ['view', 'create custom category'] as const;

/**
 * `origins` are the person's own rights with where each comes from (`'forbidden'`: ChurchTools refused the call, which
 * only admins may make). A super admin is whoever has the `superAdmin` origin on any right; the rights themselves
 * are read from the effective `permissions`, and only a boolean `true` counts.
 */
export function operatorStatus(permissions: Permissions, origins: OriginEntry[] | 'forbidden'): OperatorStatus {
    const missing = OPERATOR_RIGHTS.filter((right) => permissions[right] !== true);
    const superAdmin = origins !== 'forbidden' && origins.some((o) => o.originTypes.includes('superAdmin'));
    return { operator: superAdmin && missing.length === 0, superAdmin, missing };
}

/**
 * One origins call, and only when the person has `create custom category` (everyone else can't be an operator, so
 * the call, which ChurchTools refuses to non-admins, is saved). A refusal means "not an operator"; other errors are
 * the caller's.
 */
export async function loadOperatorStatus(ct: CtApi, me: number, permissions: Permissions): Promise<OperatorStatus> {
    if (permissions['create custom category'] !== true) return operatorStatus(permissions, 'forbidden');
    try {
        return operatorStatus(permissions, await ct.permissionOrigins(me));
    } catch (error) {
        if (error instanceof CtForbiddenError) return operatorStatus(permissions, 'forbidden');
        throw error;
    }
}
