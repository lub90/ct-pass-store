import { CtForbiddenError } from 'ct-utils';

/** ChurchTools caches rights for a few seconds (docs/reference/churchtools-platform.md 6): a fresh grant may still answer 403. */
const RIGHTS_WAITS = [1000, 2000, 4000];
const isForbidden = (error: unknown): boolean => error instanceof CtForbiddenError;

/**
 * Runs `call`; while it fails with a retryable error (default: `CtForbiddenError` only), waits the next of `waits`
 * and tries again. After the last wait the error is rethrown. Every other error passes at once.
 */
export async function withRightsRetry<T>(call: () => Promise<T>, waits: readonly number[] = RIGHTS_WAITS, retryOn: (error: unknown) => boolean = isForbidden): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await call();
        } catch (error) {
            const wait = waits[attempt];
            if (wait === undefined || !retryOn(error)) throw error;
            await new Promise((resolve) => setTimeout(resolve, wait));
        }
    }
}
