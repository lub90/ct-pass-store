<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support\LiveInstance;

use PHPUnit\Framework\Assert;

/**
 * Baseline protection before a cleanup with apply against a live instance: the dry run before it must have checked
 * every person and found no gone person the run didn't make gone, so the apply never deletes an entry of the baseline.
 * It fails closed. The web cron's answer holds counts only (spec 4.12), so there the dry run must be `complete` and its
 * count must not exceed the run's gone persons; the CLI names person IDs (spec 4.11), so there it must end with exit 0,
 * its summary must count exactly the persons it named, and every named person must be one of them.
 */
final class DryRunGuard
{
    private const STOP = 'stopping before the apply.';

    /**
     * @return list<int> the persons whose entry a CLI dry run would delete, as its output names them
     */
    public static function cliPersons(string $output): array
    {
        preg_match_all('/^would delete entry of person (\d+) \(dry run\)$/m', $output, $matches);

        return array_map(intval(...), $matches[1]);
    }

    /**
     * Fails unless the CLI dry run ended with exit 0, printed its summary, named as many persons as its summary counts
     * and named only persons of `$gone`.
     *
     * @param list<int> $gone the persons the run made gone
     * @return list<int> the persons the dry run named
     */
    public static function assertCliOnly(int $exit, string $output, array $gone): array
    {
        if ($exit !== 0) {
            Assert::fail("The CLI dry run ended with exit code $exit; " . self::STOP);
        }
        if (preg_match('/^checked \d+ persons?, would delete (\d+) entr(?:y|ies) \(dry run\)$/m', $output, $summary) !== 1) {
            Assert::fail('The CLI dry run printed no summary line; ' . self::STOP);
        }
        $named = self::cliPersons($output);
        if ((int) $summary[1] !== count($named)) {
            Assert::fail("The CLI dry run would delete {$summary[1]} entries but named " . count($named) . ' persons; ' . self::STOP);
        }
        $foreign = array_diff($named, $gone);
        if ($foreign !== []) {
            Assert::fail("The cleanup would delete the entries of persons this run didn't make gone (" . implode(', ', $foreign) . '); ' . self::STOP);
        }

        return $named;
    }

    /**
     * Fails unless the web cron's answer is a complete dry run that found at most `$maxGone` gone persons. An
     * incomplete one (the deadline passed, spec 4.12) checked only part of the persons, so it stops the run too.
     *
     * @param array<mixed>|null $body the answer of `POST /v1/cleanup`
     */
    public static function assertWebWithin(?array $body, int $maxGone): void
    {
        if (($body['applied'] ?? null) !== false || !is_int($body['gone'] ?? null)) {
            Assert::fail('The web cron dry run did not answer as a dry run; ' . self::STOP);
        }
        if (($body['complete'] ?? null) !== true) {
            Assert::fail('The web cron dry run did not complete within its deadline; ' . self::STOP);
        }
        if ($body['gone'] > $maxGone) {
            Assert::fail("The cleanup would delete the entries of {$body['gone']} gone persons, more than the $maxGone this run made gone; " . self::STOP);
        }
    }
}
