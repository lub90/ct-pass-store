/**
 * The wizard session (wizard spec 5): what the setup knows only in memory. It holds the OAuth secret, the service-user
 * password and the cron token, so it is never serialised: no `toJSON`, no storage, no logging. A reload drops it.
 */
import type { SetupDone } from '../backend/api';

export interface CreatedObject {
    type: 'category' | 'group' | 'person' | 'oauthClient' | 'rights';
    name: string;
    id: number | string;
}

export interface SetupSession {
    backendUrl?: string;
    /** Everything the setup created (spec 5 rule 3); a resume before `access` exists reuses the groups and the person from here. */
    created: CreatedObject[];
    oauth?: { identifier: string; secret: string };
    password?: string;
    /** The OAuth client that the new one replaces (reconnect); deleted after the binding check. */
    staleOAuthIdentifier?: string;
    done?: SetupDone;
    /** Outcome of the binding check (step 9); `done` is only reached with `ok`. */
    binding?: 'ok' | 'failed';
}

export const newSession = (): SetupSession => ({ created: [] });

export const findCreated = (session: SetupSession, type: CreatedObject['type'], name: string): CreatedObject | undefined =>
    session.created.find((object) => object.type === type && object.name === name);
