/**
 * The backend side of the setup (wizard spec 5 steps 2, 8 and 9; backend spec 4.10): the pre-check before anything is
 * created in ChurchTools, and the binding check of the answer to `POST /v1/setup`. No UI; the pages turn the outcomes
 * into texts. Nothing here keeps or logs the values of the setup.
 */
import { createBackendApi, type BackendApi, type SetupDone } from '../../backend/api';
import { BackendProblem, BackendUnreachable, UnexpectedResponse } from '../../backend/problems';
import { sameMajorMinor } from '../../app/version';

/**
 * - `certificate`: no answer at all. The browser doesn't tell a bad certificate from DNS, CORS, network or a timeout,
 *   so the page's text names the certificate as the likely cause.
 * - `not-ctpassstore`: an answer, but not one of a CtPassStore backend in setup mode (HTML, other JSON, another problem).
 * - `configured`: `409 already-configured` (→ reconnect, wizard spec 6).
 * - `misconfigured`: `500 misconfigured`; `detail` is the backend's technical text (for „Details“ only).
 * - `version`: another `MAJOR.MINOR`; `detail` is the backend's version.
 * - `tests`: at least one local check failed; `failed` has their names and messages (the backend's plain text) in its order.
 */
export type PrecheckOutcome =
    | { kind: 'ok' }
    | { kind: 'certificate' | 'not-ctpassstore' | 'configured' | 'misconfigured' | 'version'; detail?: string }
    | { kind: 'tests'; failed: { name: string; message: string }[] };

const withoutToken = (baseUrl: string): Pick<BackendApi, 'getSetup'> => createBackendApi(baseUrl, () => null);

/**
 * `GET /v1/setup` at `baseUrl`, judged in the order of wizard spec 5 step 2: an answer at all, a CtPassStore answer,
 * the version, the checks. Rejects for an address that isn't https (`BackendConfigError`, before any request) and
 * for a `429`; the page checks the address first (`newBackendUrlProblem`). `backend` makes the API (tests and the demo pass a fake).
 */
export async function precheck(
    baseUrl: string,
    extensionVersion: string,
    backend: (baseUrl: string) => Pick<BackendApi, 'getSetup'> = withoutToken,
): Promise<PrecheckOutcome> {
    const api = backend(baseUrl);
    let answer;
    try {
        answer = await api.getSetup();
    } catch (error) {
        if (error instanceof BackendUnreachable) return { kind: 'certificate' };
        if (error instanceof BackendProblem && error.status === 409 && error.slug === 'already-configured') return { kind: 'configured' };
        if (error instanceof BackendProblem && error.status === 500 && error.slug === 'misconfigured') {
            return error.detail === undefined ? { kind: 'misconfigured' } : { kind: 'misconfigured', detail: error.detail };
        }
        // A rate limit (the host's or a proxy's) says nothing about what answers there: the page names it.
        if ((error instanceof BackendProblem || error instanceof UnexpectedResponse) && error.status !== 429) return { kind: 'not-ctpassstore' };
        throw error;
    }
    if (!sameMajorMinor(extensionVersion, answer.version)) return { kind: 'version', detail: answer.version };
    const failed = answer.tests.filter((t) => t.status === 'fail').map(({ name, message }) => ({ name, message }));
    return failed.length > 0 ? { kind: 'tests', failed } : { kind: 'ok' };
}

/**
 * Whether the backend that answered `201` was set up by us (D6): its `instanceUrl` is exactly our page's origin and its
 * `oauthClientId` exactly the client we created. Exact string equality, no normalising: a trailing slash, another
 * case or an explicit port is a mismatch, and so are empty values of ours.
 */
export function bindingCheck(done: Pick<SetupDone, 'instanceUrl' | 'oauthClientId'>, expected: { instanceOrigin: string; oauthClientId: string }): boolean {
    if (expected.instanceOrigin === '' || expected.oauthClientId === '') return false;
    return done.instanceUrl === expected.instanceOrigin && done.oauthClientId === expected.oauthClientId;
}
