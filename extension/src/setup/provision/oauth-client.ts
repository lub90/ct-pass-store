import type { CtApi } from '@/ct/api';
import { CtHttpError } from '@/ct/errors';
import type { PermissionCatalog, PermissionChange } from '@/ct/types';
import { authIdOf, RIGHTS } from '../rights';
import { withRightsRetry } from './retry';

/** The start of every client's name in ChurchTools (wizard spec 5 step 7); the creation time follows. */
export const OAUTH_CLIENT_NAME = 'CtPassStore';
/** Highest numeric suffix tried after a taken name: ` (2)` … ` (9)`. */
const MAX_SUFFIX = 9;
const REDIRECT_PATH = '/ccm/ctpassstore/auth/callback';
const LOGIN = { module: 'churchcore', key: 'login to external system' } as const;

/** The client as the wizard keeps it: in memory only. `secret` is never logged and never part of an error. */
export interface BackendOAuthClient {
    id: number;
    identifier: string;
    secret: string;
    /** The name the client got in ChurchTools (`CtPassStore <date> <time>`, maybe with a suffix). */
    name: string;
}

/** Every name up to ` (9)` is taken: ChurchTools refused them all as duplicates. */
export class OAuthClientNameTakenError extends Error {
    constructor() {
        super('ChurchTools refused every OAuth client name tried (taken or invalid)');
        this.name = 'OAuthClientNameTakenError';
    }
}

const two = (n: number): string => String(n).padStart(2, '0');

/** `CtPassStore 2026-11-15 10:42`, the local time of the operator's browser. */
export function oauthClientName(now: Date): string {
    return `${OAUTH_CLIENT_NAME} ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())}`;
}

/** The instance's address isn't `https://` with a host name, so no redirect URI the backend accepts can be built. */
export class InstanceNotHttpsError extends Error {
    constructor() {
        super('The ChurchTools address is not an https:// address with a host');
        this.name = 'InstanceNotHttpsError';
    }
}

/** The origin of an `https://` address with a host name; `null` for anything else. */
export function httpsOrigin(address: string): string | null {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return null;
    }
    return url.protocol === 'https:' && url.hostname !== '' ? url.origin : null;
}

/**
 * Creates the confidential client the backend uses for the users' logins (wizard spec 5 step 7). The redirect URI is
 * `<origin of the instance>/ccm/ctpassstore/auth/callback`; an instance that isn't https is refused before anything is
 * created (`InstanceNotHttpsError`). ChurchTools refuses a name that exists (measured: `400`), so the name carries the
 * creation time; on a `400` the same name with ` (2)` … ` (9)` is tried, then `OAuthClientNameTakenError`. Never looks
 * up or deletes a client by name. `options.name` (tests that must find their leftovers) is used exactly, without retry.
 */
export async function createBackendOAuthClient(ct: CtApi, instanceOrigin: string, options: { name?: string; now?: Date } = {}): Promise<BackendOAuthClient> {
    const origin = httpsOrigin(instanceOrigin);
    if (origin === null) throw new InstanceNotHttpsError();
    const redirectUri = `${origin}${REDIRECT_PATH}`;
    const attempt = async (name: string): Promise<BackendOAuthClient> => {
        const created = await ct.createOAuthClient(name, redirectUri);
        return { id: created.id, identifier: created.identifier, secret: created.clientSecret, name };
    };
    if (options.name !== undefined) return attempt(options.name);
    const base = oauthClientName(options.now ?? new Date());
    for (let n = 1; n <= MAX_SUFFIX; n++) {
        try {
            return await attempt(n === 1 ? base : `${base} (${n})`);
        } catch (e) {
            if (!(e instanceof CtHttpError && e.status === 400)) throw e;
        }
    }
    throw new OAuthClientNameTakenError();
}

/** Deletes a client by its identifier (wizard spec rule 2: a closed tab leaves one behind; the new run deletes it). */
export function deleteBackendOAuthClient(ct: CtApi, identifier: string): Promise<void> {
    return ct.deleteOAuthClient(identifier);
}

/** The login right is not effective on some roles after the retries (ChurchTools answers 204 for a role it ignores). */
export class LoginRightNotEffectiveError extends Error {
    roleIds: number[];
    constructor(roleIds: number[]) {
        super(`The login right for the OAuth client is not effective on role(s) ${roleIds.join(', ')}`);
        this.name = 'LoginRightNotEffectiveError';
        this.roleIds = roleIds;
    }
}

/**
 * Grants U3 / A1 ("login to external system" for this client, nothing else) to every given role, which are the roles of
 * the users group and of the admins group together, with one bulk call (`save`: repeatable). Then reads each role's
 * rights back: ChurchTools answers 204 for an unknown role without effect and caches rights briefly. The read is
 * repeated with `withRightsRetry`'s waits; still missing: `LoginRightNotEffectiveError`.
 */
export async function grantLogin(ct: CtApi, roleIds: number[], clientId: number, catalog: PermissionCatalog): Promise<void> {
    const roles = [...new Set(roleIds)];
    if (roles.length === 0) throw new Error('No role to grant the login right to');
    // The row is the one of the rights table (U3, A1), so the catalog entry and the target stay defined in one place.
    if (!RIGHTS.some((r) => r.module === LOGIN.module && r.key === LOGIN.key && r.on === 'oauthClient')) throw new Error('The rights table has no login right');
    const authId = authIdOf(LOGIN, catalog);
    const changes = roles.map((domainId): PermissionChange => ({ domainType: 'group_role', domainId, operation: 'save', authId, dataId: [clientId] }));
    await withRightsRetry(() => ct.applyPermissions(changes));
    await withRightsRetry(
        async () => {
            const missing: number[] = [];
            for (const roleId of roles) {
                const held = (await ct.domainPermissions('group_role', roleId)).find((r) => r.authId === authId);
                if (!held?.dataId?.includes(clientId)) missing.push(roleId);
            }
            if (missing.length > 0) throw new LoginRightNotEffectiveError(missing);
        },
        undefined,
        (error) => error instanceof LoginRightNotEffectiveError,
    );
}
