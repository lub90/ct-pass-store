export type PhpCrossCheckMode = 'run' | 'skip';

/**
 * Decides whether the PHP cross-check in keypair.test.ts runs. Only the exact value '1' of CPS_PHP_CROSS_CHECK is an
 * opt-in (extension.yml sets it): then the case must run, so a missing PHP or backend/vendor fails it. Without the
 * opt-in it runs when both are there and is skipped otherwise. CI plays no role, so the release build (no PHP, no
 * backend/vendor) skips it.
 */
export function phpCrossCheckMode(
    env: Record<string, string | undefined>,
    hasPhp: boolean,
    hasVendor: boolean,
): PhpCrossCheckMode {
    if (env.CPS_PHP_CROSS_CHECK === '1') return 'run';
    return hasPhp && hasVendor ? 'run' : 'skip';
}
