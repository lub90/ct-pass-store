<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support\LiveInstance;

use PHPUnit\Framework\Assert;

/**
 * Baseline protection before a cleanup with apply against a live instance: the dry run before it must find no gone
 * person the run didn't make gone, so the apply never deletes an entry of the baseline. The web cron's answer holds
 * counts only (spec 4.12), so there the count must not exceed the run's gone persons; the CLI names person IDs (spec
 * 4.11), so there every named person must be one of them.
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
     * Fails unless the CLI dry run names only persons of `$gone`.
     *
     * @param list<int> $gone the persons the run made gone
     * @return list<int> the persons the dry run named
     */
    public static function assertCliOnly(string $output, array $gone): array
    {
        $named = self::cliPersons($output);
        $foreign = array_diff($named, $gone);
        if ($foreign !== []) {
            Assert::fail("The cleanup would delete the entries of persons this run didn't make gone (" . implode(', ', $foreign) . '); ' . self::STOP);
        }

        return $named;
    }

    /**
     * Fails unless the web cron's answer is a dry run that found at most `$maxGone` gone persons.
     *
     * @param array<mixed>|null $body the answer of `POST /v1/cleanup`
     */
    public static function assertWebWithin(?array $body, int $maxGone): void
    {
        if (($body['applied'] ?? null) !== false || !is_int($body['gone'] ?? null)) {
            Assert::fail('The web cron dry run did not answer as a dry run; ' . self::STOP);
        }
        if ($body['gone'] > $maxGone) {
            Assert::fail("The cleanup would delete the entries of {$body['gone']} gone persons, more than the $maxGone this run made gone; " . self::STOP);
        }
    }
}
