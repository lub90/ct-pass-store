<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support\LiveInstance;

use PHPUnit\Framework\Assert;

/**
 * The explicit opt-in of a test against a live instance: it writes to a real ChurchTools instance, so it runs only when
 * its environment variable is exactly `1` (the load test: `CPS_LOAD_TEST`; the cleanup contract test:
 * `CPS_CLEANUP_CONTRACT`). Checked first, before anything is read or sent.
 */
final class OptIn
{
    /**
     * @param string $variable the name of the opt-in variable
     * @param string|false $value its value, as getenv() returns it
     * @return string|null why the test is skipped, or null when it may run
     */
    public static function skipReason(string $variable, string|false $value): ?string
    {
        if ($value === '1') {
            return null;
        }

        return 'This test writes to a real ChurchTools instance and runs only with ' . $variable . '=1 (against a TEST instance, never production). See docs/development.md.';
    }

    /**
     * Marks the running test (or, from `setUpBeforeClass`, the whole class) skipped unless `$variable` is exactly `1`.
     * Call it first, before anything is read or sent.
     */
    public static function requireOrSkip(string $variable): void
    {
        $reason = self::skipReason($variable, getenv($variable));
        if ($reason !== null) {
            Assert::markTestSkipped($reason);
        }
    }
}
