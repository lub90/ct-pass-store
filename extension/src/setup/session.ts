/**
 * The wizard session (wizard spec 5): what the setup knows only in memory. It holds the OAuth secret and the
 * service-user password, so it is never serialised: no `toJSON`, no storage, no logging. A reload drops it. The cron
 * token never gets here: the connect page shows it and forgets it.
 */
import type { SetupDone } from '../backend/api';

export interface CreatedObject {
    type: 'category' | 'group' | 'person' | 'oauthClient' | 'rights';
    /** The object's name; for `rights` the person who got O1 (extension spec 16.2). */
    name: string;
    id: number | string;
}

export interface SetupSession {
    backendUrl?: string;
    /** Everything the setup created (spec 5 rule 3); a resume before `access` exists reuses the groups and the person from here. */
    created: CreatedObject[];
    oauth?: { identifier: string; secret: string };
    password?: string;
    /** The service user's login name, for `POST /v1/setup`; set together with `password`. */
    serviceLogin?: string;
    /** The OAuth client that the new one replaces (reconnect); deleted after the binding check. */
    staleOAuthIdentifier?: string;
    /**
     * The `201` of `POST /v1/setup` without the cron token, or `conflict`: a retried POST answered `409`, so only the
     * binding login can tell whether the setup was ours (wizard spec 5 step 8).
     */
    done?: (Omit<SetupDone, 'cleanupToken'> & { conflict?: false }) | { conflict: true };
    /** Outcome of the binding check (step 9); `done` is only reached with `ok`. */
    binding?: 'ok' | 'failed';
}

export const newSession = (): SetupSession => ({ created: [] });

export const findCreated = (session: SetupSession, type: CreatedObject['type'], name: string): CreatedObject | undefined =>
    session.created.find((object) => object.type === type && object.name === name);
