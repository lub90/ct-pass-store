<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Load;

use CtPassStore\Tests\Load\LoadTest;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * The load test's cleanup timings mean something only if the cleanup did its work: a web cron apply still incomplete
 * after its last call, or `bin/cleanup.php --apply` ending with an exit code other than 0, is an anomaly that fails
 * the run (spec 4.11, 4.12).
 */
final class CleanupAnomaliesTest extends TestCase
{
    /**
     * @return iterable<string, array{list<array{ms: float, body: array<mixed>|null}>, int, list<string>}>
     */
    public static function cases(): iterable
    {
        $complete = ['ms' => 1.0, 'body' => ['applied' => true, 'complete' => true]];
        $incomplete = ['ms' => 1.0, 'body' => ['applied' => true, 'complete' => false]];

        yield 'both did their work' => [[$incomplete, $complete], 0, []];
        yield 'web apply incomplete after the last call' => [[$incomplete, $incomplete], 0, ['The web cron apply was still incomplete after 2 calls.']];
        yield 'web apply without a body' => [[['ms' => 1.0, 'body' => null]], 0, ['The web cron apply was still incomplete after 1 calls.']];
        yield 'web apply never called' => [[], 0, ['The web cron apply was still incomplete after 0 calls.']];
        yield 'CLI apply failed' => [[$complete], 1, ['bin/cleanup.php --apply ended with exit code 1.']];
        yield 'both' => [[$incomplete], 2, ['The web cron apply was still incomplete after 1 calls.', 'bin/cleanup.php --apply ended with exit code 2.']];
    }

    /**
     * @param list<array{ms: float, body: array<mixed>|null}> $webApply
     * @param list<string> $expected
     */
    #[DataProvider('cases')]
    public function testACleanupThatDidNotDoItsWorkIsAnAnomaly(array $webApply, int $cliExit, array $expected): void
    {
        $cleanup = ['webApply' => $webApply, 'cliApply' => ['exit' => $cliExit, 'ms' => 1.0, 'lines' => 1, 'summary' => '']];

        self::assertSame($expected, LoadTest::cleanupAnomalies($cleanup));
    }
}
