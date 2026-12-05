<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Load;

use CtPassStore\Domain\PersonId;
use CtPassStore\Domain\PersonPrincipal;
use CtPassStore\Tests\Load\Helpers\ResultsFile;
use CtPassStore\Tests\Load\Helpers\StageMeasurement;
use CtPassStore\Tests\Support\LiveInstance\LiveRun;
use PHPUnit\Framework\TestCase;
use Random\Randomizer;

/**
 * Load test of the backend against a real ChurchTools instance (see docs/development.md, "Load test"). It measures;
 * what the cleanup removes is checked by the cleanup contract case (catalog LS-03).
 *
 * **Run it only against a dedicated TEST instance, never against a production instance.** It creates and deletes 20
 * persons, writes up to 500 entries into `passwordStore`, archives and deletes persons and runs the cleanup job,
 * which deletes entries.
 *
 * The rails are those of {@see LiveRun}: the explicit opt-in `CPS_LOAD_TEST=1` (without it the class is skipped before
 * anything is read or sent), the same-instance check, the admin token and `admin_users.json`, the baseline that is
 * never changed, a guarded dry run before every apply, and a teardown of exactly what the run created, followed by the
 * check that `passwordStore` equals the baseline. All requests are sequential; a failed request stops the run.
 *
 * Results go to STDERR and to a new JSON file ({@see ResultsFile}: env `LOAD_RESULTS_FILE`, which must not exist yet,
 * or a random name in the temp folder; mode 600; its path is printed). They name person IDs only, never names, tokens
 * or the instance URL.
 */
final class LoadTest extends TestCase
{
    private const STAGES = [50, 200, 500];
    private const LOAD_PERSONS = 20;
    private const MAX_WEB_CALLS = 10;
    private const CLI_RECREATED = 4;
    private const OPT_IN = 'CPS_LOAD_TEST';

    private static ?LiveRun $run = null;
    private static ?ResultsFile $resultsFile = null;

    /** @var array<int, string> person ID => the ciphertext stored for them */
    private static array $stored = [];

    /** @var array<string, mixed> */
    private static array $results = [];

    private static int $adminId = 0;
    private static string $adminUsername = '';

    /** @var list<int> existing persons without an entry, in random order */
    private array $candidates = [];

    public static function setUpBeforeClass(): void
    {
        // First: without the explicit opt-in nothing is read, created or sent.
        LiveRun::requirePrerequisites(self::OPT_IN, 'Load');
    }

    public static function tearDownAfterClass(): void
    {
        self::cleanUpRun();
    }

    public function testLoad(): void
    {
        $this->prepare();
        foreach (self::STAGES as $stage) {
            $this->growTo($stage);
            $this->measureStage($stage);
        }
        $this->measureCleanup();
        self::writeResults();

        self::assertSame([], self::$results['anomalies'] ?? [], 'Anomalies, see the results file.');
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Setup
    // ---------------------------------------------------------------------------------------------------------------

    private function prepare(): void
    {
        // First, so an existing or planted results file stops the run before anything is read or created.
        self::$resultsFile = ResultsFile::create(getenv('LOAD_RESULTS_FILE'), sys_get_temp_dir());
        fwrite(STDERR, "\n[Load] Results file: " . self::$resultsFile->path . "\n");
        $run = self::$run = LiveRun::open('Load');
        self::$results = ['started' => date('c'), 'php' => PHP_VERSION, 'anomalies' => [], 'notes' => []];
        self::$results['baselineCount'] = count($run->entries->baseline());
        self::$results['requirePrimaryPassword'] = (bool) ($run->settings['requirePasswordForPasswordChange'] ?? false);

        // The admin of the fixture: its token carries `admin: true`, so it needs no entry in the instance's settings.
        $admins = json_decode((string) file_get_contents(LiveRun::FIXTURES . 'admin_users.json'), true, 512, JSON_THROW_ON_ERROR);
        self::assertIsArray($admins[0] ?? null, 'admin_users.json needs one user.');
        self::$adminId = (int) $admins[0]['id'];
        self::$adminUsername = (string) $admins[0]['username'];

        $excluded = $this->excludedPersons();
        // 20 gone persons-to-be.
        $run->persons->create(self::LOAD_PERSONS);
        self::$results['loadPersons'] = $run->persons->ids();
        self::$results['privacyFieldsNeeded'] = $run->persons->privacyFieldsNeeded();
        $this->candidates = $this->candidates($excluded);
        self::$results['candidates'] = count($this->candidates);

        $run->startSandbox();
        self::$results['notes'] = [...self::$results['notes'], ...$run->notes];
    }

    /**
     * Who must never get an entry from this run: the fixture users, the service user and every person with an entry
     * in the baseline.
     *
     * @return array<int, true>
     */
    private function excludedPersons(): array
    {
        $excluded = [self::$adminId => true];
        foreach (glob(LiveRun::FIXTURES . '*.json') ?: [] as $file) {
            $data = json_decode((string) file_get_contents($file), true);
            array_walk_recursive($data, static function (mixed $value, mixed $key) use (&$excluded): void {
                if (is_int($value) && ($key === 'id' || !is_int($key))) {
                    $excluded[$value] = true;
                }
            });
        }
        $excluded[(int) (self::liveRun()->serviceGet('whoami')['data']['id'] ?? 0)] = true;
        foreach (self::liveRun()->entries->baseline() as $value) {
            $excluded[(int) (json_decode($value, true)['personId'] ?? 0)] = true;
        }

        return $excluded;
    }

    /**
     * @param array<int, true> $excluded
     * @return list<int> existing persons, not archived, not excluded and not the run's own, in random order
     */
    private function candidates(array $excluded): array
    {
        $candidates = [];
        for ($page = 1; ; $page++) {
            $body = self::liveRun()->serviceGet("persons?limit=100&page=$page");
            foreach ($body['data'] ?? [] as $person) {
                $id = (int) ($person['id'] ?? 0);
                if ($id > 0 && !($person['isArchived'] ?? false) && !isset($excluded[$id]) && !in_array($id, self::loadPersons(), true)) {
                    $candidates[] = $id;
                }
            }
            if ($page >= (int) ($body['meta']['pagination']['lastPage'] ?? 1)) {
                return (new Randomizer())->shuffleArray($candidates);
            }
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Entries
    // ---------------------------------------------------------------------------------------------------------------

    private function growTo(int $total): void
    {
        $todo = array_values(array_diff(self::loadPersons(), array_keys(self::$stored)));
        while (count(self::$stored) + count($todo) < $total && $this->candidates !== []) {
            $todo[] = (int) array_shift($this->candidates);
        }
        if (count(self::$stored) + count($todo) < $total) {
            self::$results['notes'][] = 'Only ' . (count(self::$stored) + count($todo)) . " persons available for stage $total.";
        }
        $start = hrtime(true);
        foreach ($todo as $person) {
            $this->createEntry($person);
        }
        self::$results['stages'][$total]['createMs'] = round((hrtime(true) - $start) / 1e6);
        self::$results['stages'][$total]['entries'] = count(self::$stored);
        $this->checkStore();
    }

    private function createEntry(int $person): void
    {
        $ciphertext = base64_encode(random_bytes(512));
        self::liveRun()->createEntry($person, $ciphertext);
        self::$stored[$person] = $ciphertext;
    }

    /**
     * Stops the run if the baseline changed or a value appeared that this run didn't create ({@see LiveRun::store()}).
     *
     * @return array<int, int> value ID => person ID of every value now in the store
     */
    private function checkStore(): array
    {
        return self::liveRun()->store(array_keys(self::$stored));
    }

    private function measureStage(int $stage): void
    {
        $measurement = new StageMeasurement(self::liveRun(), $this->adminToken(...), self::$stored, self::loadPersons());
        self::$results['stages'][$stage] += $measurement->measure($stage);
        self::$stored = $measurement->stored;
        self::$results['anomalies'] = [...self::$results['anomalies'], ...$measurement->anomalies];
        self::writeResults();
        fwrite(STDERR, "\n[Load] stage $stage done: " . json_encode(self::$results['stages']) . "\n");
    }

    /**
     * A token as a login of an admin-group member would issue it; the admin role is the token's claim (spec 4.3).
     */
    private function adminToken(): string
    {
        return self::liveRun()->userTokens()->issue(new PersonPrincipal(new PersonId(self::$adminId), self::$adminUsername, admin: true))->token;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Cleanup durations
    // ---------------------------------------------------------------------------------------------------------------

    /**
     * Archives 10 load persons and deletes 10, then times the web cron (dry run, then apply until complete) and
     * `bin/cleanup.php` (dry run; then a few gone entries again, dry run and `--apply`).
     */
    private function measureCleanup(): void
    {
        $run = self::liveRun();
        $archived = array_slice(self::loadPersons(), 0, self::LOAD_PERSONS / 2);
        $deleted = array_slice(self::loadPersons(), self::LOAD_PERSONS / 2);
        $run->persons->archive($archived);
        $run->persons->delete($deleted);
        $result = ['entriesBefore' => count($this->checkStore())];

        $result['webDryRun'] = $run->webDryRun(self::LOAD_PERSONS);
        $apply = $run->webApply(self::MAX_WEB_CALLS);
        $result['webApply'] = $apply['calls'];
        $result['cooldownRecordFound'] = $apply['cooldownRecordFound'];
        $result['entriesAfterWeb'] = count($this->checkStore());

        $result['cliDryRunEmpty'] = self::cli($run->cliCleanup(false, self::loadPersons()));
        $recreated = [...array_slice($archived, 0, self::CLI_RECREATED / 2), ...array_slice($deleted, 0, self::CLI_RECREATED / 2)];
        foreach ($recreated as $person) {
            $this->createEntry($person);
        }
        $this->checkStore();
        $result['cliDryRun'] = self::cli($run->cliCleanup(false, self::loadPersons()));
        $result['cliApply'] = self::cli($run->cliCleanup(true, self::loadPersons()));
        $result['entriesAfterCli'] = count($this->checkStore());

        self::$results['cleanup'] = $result;
        self::$results['anomalies'] = [...self::$results['anomalies'], ...self::cleanupAnomalies($result)];
    }

    /**
     * The timings of a cleanup that didn't do its work mean nothing: a web cron apply still not `complete` after its
     * last call, or a `bin/cleanup.php --apply` ending with an exit code other than 0, is an anomaly and fails the run.
     *
     * @param array{webApply: list<array{ms: float, body: array<mixed>|null}>, cliApply: array{exit: int, ms: float, lines: int, summary: string}} $cleanup
     * @return list<string>
     */
    public static function cleanupAnomalies(array $cleanup): array
    {
        $anomalies = [];
        $last = end($cleanup['webApply']);
        if ($last === false || ($last['body']['complete'] ?? false) !== true) {
            $calls = count($cleanup['webApply']);
            $anomalies[] = 'The web cron apply was still incomplete after ' . $calls . ($calls === 1 ? ' call.' : ' calls.');
        }
        if ($cleanup['cliApply']['exit'] !== 0) {
            $anomalies[] = "bin/cleanup.php --apply ended with exit code {$cleanup['cliApply']['exit']}.";
        }

        return $anomalies;
    }

    /**
     * @param array{exit: int, output: string, ms: float} $run
     * @return array{exit: int, ms: float, lines: int, summary: string}
     */
    private static function cli(array $run): array
    {
        $lines = array_values(array_filter(explode("\n", trim($run['output']))));

        return ['exit' => $run['exit'], 'ms' => round($run['ms'], 1), 'lines' => count($lines), 'summary' => (string) end($lines)];
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Teardown and helpers
    // ---------------------------------------------------------------------------------------------------------------

    private static function cleanUpRun(): void
    {
        if (self::$run === null) {
            self::$resultsFile?->close();

            return;
        }
        // Values the backend created for this run's persons (a PUT) count as created.
        $teardown = self::$run->teardown(array_keys(self::$stored));
        self::$results['teardown'] = $teardown;
        self::$results['events'] = self::$run->ct->events;
        self::$results['finished'] = date('c');
        self::$run = null;
        self::writeResults();
        self::$resultsFile?->close();
        fwrite(STDERR, LiveRun::teardownReport('Load', $teardown));
    }

    private static function liveRun(): LiveRun
    {
        return self::$run ?? throw new \LogicException('No run.');
    }

    /**
     * @return list<int> the load persons created so far
     */
    private static function loadPersons(): array
    {
        return self::$run?->persons->ids() ?? [];
    }

    private static function writeResults(): void
    {
        self::$resultsFile?->write(self::$results);
    }
}
