<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Contract;

use CtPassStore\Tests\Support\LiveInstance\DryRunGuard;
use CtPassStore\Tests\Support\LiveInstance\LiveRun;
use PHPUnit\Framework\Attributes\Depends;
use PHPUnit\Framework\TestCase;

/**
 * The real gone-persons cleanup against the ChurchTools test instance (catalog LS-03; spec 4.11, 4.12, 5.8): the web
 * cron and then the CLI remove exactly the entries of archived and deleted persons, and leave the entries of active
 * persons and the baseline untouched. It asserts; it measures nothing (the load test measures).
 *
 * **Run it only against a dedicated TEST instance, never against a production instance.** It creates 6 persons
 * "CtPassStore Cleanup 01…06", gives each an entry in `passwordStore`, archives 2 and deletes 2, and runs the cleanup
 * with apply, which deletes entries.
 *
 * It runs only with the explicit opt-in `CPS_CLEANUP_CONTRACT=1`; without it the class is skipped before anything is
 * read or sent. The rails are those of the load test ({@see LiveRun}): the same-instance check, the admin token and
 * `admin_users.json`, the baseline that is never changed, a guarded dry run before every apply, and a teardown of
 * exactly what the run created, followed by the check that `passwordStore` equals the baseline.
 */
final class CleanupContractTest extends TestCase
{
    private const OPT_IN = 'CPS_CLEANUP_CONTRACT';
    private const LABEL = 'Cleanup contract';
    private const MAX_WEB_CALLS = 5;

    private static ?LiveRun $run = null;

    /** @var list<int> */
    private static array $archived = [];

    /** @var list<int> */
    private static array $deleted = [];

    /** @var array<int, int> person ID => value ID of the entry the setup gave them */
    private static array $entryOf = [];

    public static function setUpBeforeClass(): void
    {
        // First: without the explicit opt-in nothing is read, created or sent.
        LiveRun::requirePrerequisites(self::OPT_IN, self::LABEL);
        self::$run = LiveRun::open('Cleanup');
        try {
            self::createGoneAndActivePersons(self::$run);
        } catch (\Throwable $e) {
            // tearDownAfterClass doesn't run after a failed setUpBeforeClass.
            self::tearDownRun();

            throw $e;
        }
    }

    public static function tearDownAfterClass(): void
    {
        $teardown = self::tearDownRun();
        if ($teardown !== null) {
            self::assertSame([], $teardown['errors'], 'Teardown failed; check passwordStore and the persons by hand.');
            self::assertSame(6, $teardown['deletedPersons'], 'Not every created person is gone; check them by hand.');
            self::assertTrue($teardown['verified'], "passwordStore doesn't equal the baseline after teardown; check it by hand: " . implode('; ', $teardown['differences']));
        }
    }

    public function testTheWebCronRemovesExactlyTheGonePersonsEntries(): void
    {
        $run = self::liveRun();
        $before = $run->store();

        $dry = $run->webDryRun(count(self::gone()));
        $expected = ['applied' => false, 'complete' => true, 'deleted' => 0, 'failedDeletes' => 0, 'gone' => 4];
        $answered = array_intersect_key($dry['body'] ?? [], $expected);
        ksort($answered);
        self::assertSame($expected, $answered);
        self::assertSame(self::sorted($before), self::sorted($run->store()), 'The dry run changed the store.');

        $calls = $run->webApply(self::MAX_WEB_CALLS)['calls'];
        $last = $calls[array_key_last($calls)]['body'] ?? [];
        self::assertTrue($last['applied'] ?? null, 'The apply call answered as a dry run.');
        self::assertTrue($last['complete'] ?? null, 'The web cron did not complete within ' . self::MAX_WEB_CALLS . ' calls.');
        self::assertSame(4, array_sum(array_map(static fn(array $call): int => (int) ($call['body']['deleted'] ?? 0), $calls)));
        self::assertSame(0, array_sum(array_map(static fn(array $call): int => (int) ($call['body']['failedDeletes'] ?? 0), $calls)));

        self::assertSame(self::withoutEntriesOf($before, self::gone()), self::sorted($run->store()));
    }

    #[Depends('testTheWebCronRemovesExactlyTheGonePersonsEntries')]
    public function testTheCliRemovesExactlyTheGonePersonsEntries(): void
    {
        $run = self::liveRun();
        $recreated = [self::$archived[0], self::$deleted[0]];
        foreach ($recreated as $person) {
            self::$entryOf[$person] = $run->createEntry($person, self::ciphertext());
        }
        $before = $run->store();

        $dry = $run->cliCleanup(false, self::gone());
        self::assertSame(0, $dry['exit'], $dry['output']);
        self::assertEqualsCanonicalizing($recreated, DryRunGuard::cliPersons($dry['output']));
        self::assertStringContainsString('would delete 2 entries (dry run)', $dry['output']);
        self::assertSame(self::sorted($before), self::sorted($run->store()), 'The dry run changed the store.');

        $apply = $run->cliCleanup(true, self::gone());
        self::assertSame(0, $apply['exit'], $apply['output']);
        foreach ($recreated as $person) {
            self::assertStringContainsString("deleted entry of person $person\n", $apply['output']);
        }
        self::assertStringContainsString('deleted 2 entries', $apply['output']);

        self::assertSame(self::withoutEntriesOf($before, $recreated), self::sorted($run->store()));
    }

    /**
     * 6 persons with one entry each: 2 archived, 2 deleted, 2 active. Then the sandbox backend.
     */
    private static function createGoneAndActivePersons(LiveRun $run): void
    {
        $persons = $run->persons->create(6);
        foreach ($persons as $person) {
            self::$entryOf[$person] = $run->createEntry($person, self::ciphertext());
        }
        self::$archived = array_slice($persons, 0, 2);
        self::$deleted = array_slice($persons, 2, 2);
        $run->persons->archive(self::$archived);
        $run->persons->delete(self::$deleted);
        $run->startSandbox();
    }

    /**
     * Deletes exactly what the run created and checks the baseline; null if nothing was opened. Never throws.
     *
     * @return array{deletedValues: int, notFound: int, deletedPersons: int, sandboxRemoved: bool, verified: bool, finalCount: int|null, differences: list<string>, errors: list<string>}|null
     */
    private static function tearDownRun(): ?array
    {
        if (self::$run === null) {
            return null;
        }
        $teardown = self::$run->teardown();
        self::$run = null;
        fwrite(STDERR, "\n[" . self::LABEL . '] teardown: ' . json_encode($teardown) . "\n");
        if (!$teardown['verified']) {
            fwrite(STDERR, "\n[" . self::LABEL . "] !!! TEARDOWN VERIFICATION FAILED: passwordStore doesn't equal the baseline. Check it by hand. !!!\n");
        }

        return $teardown;
    }

    private static function liveRun(): LiveRun
    {
        return self::$run ?? throw new \LogicException('No run.');
    }

    /**
     * @return list<int> the archived and the deleted persons
     */
    private static function gone(): array
    {
        return [...self::$archived, ...self::$deleted];
    }

    /**
     * @param array<int, int> $store value ID => person ID
     * @param list<int> $persons
     * @return array<int, int> the store without the entries the setup gave `$persons`, sorted by value ID
     */
    private static function withoutEntriesOf(array $store, array $persons): array
    {
        $ids = array_map(static fn(int $person): int => self::$entryOf[$person], $persons);
        foreach ($ids as $id) {
            self::assertArrayHasKey($id, $store, "Entry $id was missing before the cleanup.");
        }

        return self::sorted(array_diff_key($store, array_flip($ids)));
    }

    /**
     * @param array<int, int> $store
     * @return array<int, int>
     */
    private static function sorted(array $store): array
    {
        ksort($store);

        return $store;
    }

    private static function ciphertext(): string
    {
        return base64_encode(random_bytes(64));
    }
}
