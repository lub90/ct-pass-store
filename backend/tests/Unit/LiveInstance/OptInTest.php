<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\LiveInstance;

use CtPassStore\Tests\Support\LiveInstance\OptIn;
use CtPassStore\Tests\Support\PhpProcess;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * The tests against a live ChurchTools instance write to it, so each runs only with an explicit opt-in variable that
 * is exactly `1` (the load test: `CPS_LOAD_TEST=1`; the cleanup contract test: `CPS_CLEANUP_CONTRACT=1`) and never as
 * part of a plain `phpunit` run.
 */
final class OptInTest extends TestCase
{
    private const BACKEND = __DIR__ . '/../../..';

    private const VARIABLE = 'CPS_OPT_IN_UNIT_TEST';

    /**
     * @return iterable<string, array{string|false}>
     */
    public static function notOptedIn(): iterable
    {
        yield 'unset' => [false];
        yield 'empty' => [''];
        yield 'zero' => ['0'];
        yield 'yes' => ['yes'];
        yield 'true' => ['true'];
        yield 'one with a space' => [' 1'];
        yield 'one with a newline' => ["1\n"];
        yield 'two' => ['2'];
    }

    #[DataProvider('notOptedIn')]
    public function testOnlyExactlyOneOptsIn(string|false $value): void
    {
        self::assertSame(
            'This test writes to a real ChurchTools instance and runs only with CPS_SOME_VARIABLE=1 (against a TEST instance, never production). See docs/development.md.',
            OptIn::skipReason('CPS_SOME_VARIABLE', $value),
        );
    }

    public function testOneOptsIn(): void
    {
        self::assertNull(OptIn::skipReason('CPS_SOME_VARIABLE', '1'));
    }

    #[DataProvider('notOptedIn')]
    public function testRequireOrSkipSkipsWithoutTheOptIn(string|false $value): void
    {
        self::assertSame('skipped: This test writes to a real ChurchTools instance and runs only with ' . self::VARIABLE . '=1 (against a TEST instance, never production). See docs/development.md.', self::requireOrSkip($value));
    }

    public function testRequireOrSkipLetsAnOptedInRunPass(): void
    {
        self::assertSame('ran', self::requireOrSkip('1'));
    }

    /**
     * Calls `OptIn::requireOrSkip()` in a fresh PHP whose environment holds only PATH and, unless `$value` is false,
     * the opt-in variable.
     */
    private static function requireOrSkip(string|false $value): string
    {
        $environment = ['PATH' => (string) getenv('PATH')];
        if ($value !== false) {
            $environment[self::VARIABLE] = $value;
        }
        $code = 'require $argv[1] . "/vendor/autoload.php";'
            . 'try { \\CtPassStore\\Tests\\Support\\LiveInstance\\OptIn::requireOrSkip($argv[2]); echo "ran"; }'
            . 'catch (\\PHPUnit\\Framework\\SkippedTest $e) { echo "skipped: " . $e->getMessage(); }';
        $result = PhpProcess::run(['-r', $code, self::BACKEND, self::VARIABLE], $environment, self::BACKEND);
        self::assertSame(0, $result['exit'], $result['output']);

        return $result['output'];
    }

    /**
     * @return iterable<string, array{string, string, string}>
     */
    public static function liveRuns(): iterable
    {
        yield 'load test' => ['tests/Load/LoadTest.php', 'CPS_LOAD_TEST', '[Load] Reminder'];
        yield 'cleanup contract case (LS-03)' => ['tests/Contract/CleanupContractTest.php', 'CPS_CLEANUP_CONTRACT', '[Cleanup contract] Reminder'];
    }

    /**
     * Without the opt-in the whole class is skipped before anything else runs: before the prerequisites check (which
     * would fail here, as this checkout has no local configuration) and so before credentials are read or any request
     * is sent. The environment holds only PATH: no opt-in variable, no CT_API_URL, no CT_API_TOKEN.
     */
    #[DataProvider('liveRuns')]
    public function testWithoutOptInARunAgainstALiveInstanceSkipsBeforeItsPrerequisites(string $test, string $variable, string $reminder): void
    {
        $result = PhpProcess::run(
            [self::BACKEND . '/vendor/bin/phpunit', '-c', self::BACKEND . '/phpunit.xml.dist', '--do-not-cache-result', '--display-skipped', '--colors=never', self::BACKEND . '/' . $test],
            ['PATH' => (string) getenv('PATH')],
            self::BACKEND,
        );

        self::assertSame(0, $result['exit'], $result['output']);
        self::assertStringContainsString("runs only with $variable=1", $result['output']);
        self::assertMatchesRegularExpression('/OK, but some tests were skipped!/', $result['output']);
        self::assertStringNotContainsString('contract tests need', $result['output']);
        self::assertStringNotContainsString($reminder, $result['output']);
    }

    /**
     * @return iterable<string, array{string}>
     */
    public static function configurations(): iterable
    {
        yield 'phpunit.xml.dist' => ['phpunit.xml.dist'];
        yield 'phpunit-example.xml' => ['phpunit-example.xml'];
    }

    /** A plain `phpunit -c <file>` without a suite or path runs only Unit and Api. */
    #[DataProvider('configurations')]
    public function testConfigurationsDefaultToUnitAndApi(string $file): void
    {
        $xml = simplexml_load_file(self::BACKEND . '/' . $file);
        self::assertNotFalse($xml);

        self::assertSame('Unit,Api', (string) $xml['defaultTestSuite']);
    }
}
