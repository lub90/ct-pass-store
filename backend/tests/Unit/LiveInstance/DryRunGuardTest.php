<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\LiveInstance;

use CtPassStore\Tests\Support\LiveInstance\DryRunGuard;
use PHPUnit\Framework\AssertionFailedError;
use PHPUnit\Framework\TestCase;

/**
 * Baseline protection before a cleanup with apply against a live instance: the dry run must have checked everyone
 * (web cron: `complete`; CLI: exit 0 and a summary that matches the persons it named) and must not find more gone
 * persons (web cron) or other gone persons (CLI) than the run made gone, so an apply never deletes an entry the run
 * didn't create. Anything else fails closed.
 */
final class DryRunGuardTest extends TestCase
{
    private const CLI_OUTPUT = "would delete entry of person 501 (dry run)\nwould delete entry of person 503 (dry run)\nchecked 7 persons, would delete 2 entries (dry run)\n";

    public function testTheCliDryRunNamesThePersonsItWouldDeleteTheEntryOf(): void
    {
        self::assertSame([501, 503], DryRunGuard::cliPersons(self::CLI_OUTPUT));
        self::assertSame([], DryRunGuard::cliPersons("checked 5 persons, would delete 0 entries (dry run)\n"));
    }

    public function testACliDryRunNamingOnlyTheRunsGonePersonsPasses(): void
    {
        self::assertSame([501, 503], DryRunGuard::assertCliOnly(0, self::CLI_OUTPUT, [501, 502, 503]));
        self::assertSame([], DryRunGuard::assertCliOnly(0, "checked 1 person, would delete 0 entries (dry run)\n", [501]));
        self::assertSame([501], DryRunGuard::assertCliOnly(0, "would delete entry of person 501 (dry run)\nchecked 1 person, would delete 1 entry (dry run)\n", [501]));
    }

    public function testACliDryRunNamingAnotherPersonStopsTheRun(): void
    {
        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage("The cleanup would delete the entries of persons this run didn't make gone (503); stopping before the apply.");
        DryRunGuard::assertCliOnly(0, self::CLI_OUTPUT, [501]);
    }

    /**
     * An aborted dry run (spec 4.11: exit 2, nothing on stdout) names nobody; it must not pass as "nothing to delete".
     */
    public function testACliDryRunThatDidNotEndWithExitZeroStopsTheRun(): void
    {
        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('The CLI dry run ended with exit code 2; stopping before the apply.');
        DryRunGuard::assertCliOnly(2, "Another cleanup is running.\n", [501]);
    }

    public function testACliDryRunWithoutItsSummaryLineStopsTheRun(): void
    {
        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('The CLI dry run printed no summary line; stopping before the apply.');
        DryRunGuard::assertCliOnly(0, "would delete entry of person 501 (dry run)\n", [501]);
    }

    public function testACliDryRunWhoseSummaryCountDiffersFromTheNamedPersonsStopsTheRun(): void
    {
        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('The CLI dry run would delete 3 entries but named 2 persons; stopping before the apply.');
        DryRunGuard::assertCliOnly(0, "would delete entry of person 501 (dry run)\nwould delete entry of person 503 (dry run)\nchecked 7 persons, would delete 3 entries (dry run)\n", [501, 503]);
    }

    public function testAWebDryRunWithinTheRunsGonePersonsPasses(): void
    {
        DryRunGuard::assertWebWithin(['applied' => false, 'complete' => true, 'gone' => 4, 'deleted' => 0], 4);
        DryRunGuard::assertWebWithin(['applied' => false, 'complete' => true, 'gone' => 0, 'deleted' => 0], 4);

        $this->addToAssertionCount(1);
    }

    /**
     * A dry run that hit the deadline (spec 4.12: `complete: false`) checked only part of the persons; the apply would
     * reach persons it never checked.
     */
    public function testAnIncompleteWebDryRunStopsTheRun(): void
    {
        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('The web cron dry run did not complete within its deadline; stopping before the apply.');
        DryRunGuard::assertWebWithin(['applied' => false, 'complete' => false, 'gone' => 1, 'deleted' => 0], 4);
    }

    public function testAWebDryRunFindingMoreGonePersonsStopsTheRun(): void
    {
        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('The cleanup would delete the entries of 5 gone persons, more than the 4 this run made gone; stopping before the apply.');
        DryRunGuard::assertWebWithin(['applied' => false, 'complete' => true, 'gone' => 5, 'deleted' => 0], 4);
    }

    public function testAWebAnswerThatIsNoDryRunStopsTheRun(): void
    {
        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('The web cron dry run did not answer as a dry run; stopping before the apply.');
        DryRunGuard::assertWebWithin(['applied' => true, 'complete' => true, 'gone' => 0, 'deleted' => 0], 4);
    }

    public function testAWebDryRunWithoutABodyStopsTheRun(): void
    {
        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('The web cron dry run did not answer as a dry run; stopping before the apply.');
        DryRunGuard::assertWebWithin(null, 4);
    }
}
