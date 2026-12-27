/**
 * What the wizards (setup, reconnect, migration, restore) say about a failed step that has no text of its own: the
 * general text with the error's class and, if known, the HTTP status, so an operator can report it. Never a message, a
 * response body or a detail of the server: those may hold values or secrets.
 */
import { CtForbiddenError, CtRateLimitedError } from 'ct-utils';
import { BackendProblem, retryMinutes } from '@/backend/problems';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** Why a stored `settings` or `access` value stops a step. No retry helps: somebody has to act first. */
export type StoredValueProblem = 'missing' | 'unreadable' | 'newer' | 'duplicates' | 'noServiceUser' | 'changed';

export class StoredValueError extends Error {
    category: 'settings' | 'access';
    problem: StoredValueProblem;
    constructor(category: StoredValueError['category'], problem: StoredValueProblem) {
        super(`The stored ${category} can't be used: ${problem}`);
        this.name = 'StoredValueError';
        this.category = category;
        this.problem = problem;
    }
}

/** The error for a store read (`Read`) that isn't `ok`. */
export const unusable = (category: StoredValueError['category'], state: 'missing' | 'invalid' | 'newer' | 'duplicates'): StoredValueError =>
    new StoredValueError(category, state === 'invalid' ? 'unreadable' : state);

function httpStatus(error: Error): number | undefined {
    const { status } = error as { status?: unknown };
    return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

/** `CtHttpError, HTTP 500`: the class and the status, both checked, so nothing else can get into the text. */
function causeOf(t: Translate, error: unknown): string {
    if (!(error instanceof Error)) return t('setup.unknownError');
    const name = /^[A-Za-z]{1,60}$/.test(error.name) ? error.name : 'Error';
    const status = httpStatus(error);
    return status === undefined ? name : `${name}, HTTP ${status}`;
}

/** Why something stopped, to put behind a text that says what stopped: a rate limit, a missing right, or the cause in brackets. */
export function reasonText(t: Translate, error: unknown): string {
    if (error instanceof CtForbiddenError) return t('setup.forbidden');
    return rateLimitText(t, error) ?? `(${causeOf(t, error)})`;
}

/** `general`: the key of the general text, when a page has its own (e.g. `backup.failed`). */
export function failureText(t: Translate, error: unknown, general = 'setup.failed'): string {
    if (error instanceof StoredValueError) return t(`setup.storedValue.${error.problem}`, { category: error.category });
    if (error instanceof CtForbiddenError) return t('setup.forbidden');
    return rateLimitText(t, error) ?? `${t(general)} ${reasonText(t, error)}`;
}

/** The text of a rate limit (ChurchTools or the backend) with the wait; `null` for anything else. */
export function rateLimitText(t: Translate, error: unknown): string | null {
    if (error instanceof CtRateLimitedError) return t('state.ctRateLimited', { n: retryMinutes(error.retryAfterMs / 1000) });
    if (error instanceof Error && httpStatus(error) === 429) return t('problems.rateLimited', { n: retryMinutes(error instanceof BackendProblem ? error.retryAfter : undefined) });
    return null;
}
