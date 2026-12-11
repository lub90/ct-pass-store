<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support;

use PHPUnit\Framework\Assert;

/**
 * Tests with a forked local server (CC-15, CC-22, CC-23) need pcntl and posix. Without them they skip on a developer's
 * machine, but fail in CI (`CI` set, as GitHub Actions does), so a missing extension can't silently drop them there.
 */
final class ForkRequirement
{
    public const RUN = 'run';
    public const SKIP = 'skip';
    public const FAIL = 'fail';

    /**
     * @param string|false $ci the value of the `CI` environment variable, false if unset
     * @return self::RUN|self::SKIP|self::FAIL
     */
    public static function decide(bool $available, string|false $ci): string
    {
        if ($available) {
            return self::RUN;
        }

        return $ci === false || in_array(strtolower(trim($ci)), ['', '0', 'false'], true) ? self::SKIP : self::FAIL;
    }

    /**
     * Ends the test unless pcntl and posix are loaded.
     *
     * @param string $what what they are needed for, e.g. "the local TLS server"
     * @param bool|null $available only for tests; null checks this process
     * @param string|false|null $ci only for tests; null reads the `CI` environment variable
     */
    public static function require(string $what, ?bool $available = null, string|false|null $ci = null): void
    {
        $available ??= function_exists('pcntl_fork') && function_exists('posix_kill');
        $ci ??= getenv('CI');

        $decision = self::decide($available, $ci);
        if ($decision === self::FAIL) {
            Assert::fail("pcntl and posix are needed for $what; in CI this test must run, not skip.");
        }
        if ($decision === self::SKIP) {
            Assert::markTestSkipped("pcntl and posix are needed for $what.");
        }
    }
}
