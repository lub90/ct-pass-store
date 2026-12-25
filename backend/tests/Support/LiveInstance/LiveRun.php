<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support\LiveInstance;

use CtPassStore\Application\Auth\UserTokens;
use CtPassStore\Config\PhpFile;
use CtPassStore\Infrastructure\Auth\FirebaseTokenCodec;
use CtPassStore\Infrastructure\Time\SystemClock;
use CtPassStore\Tests\Contract\Helpers\ContractPrerequisites;
use PHPUnit\Framework\Assert;

/**
 * One destructive run against the ChurchTools test instance, as the cleanup contract case and the load test make it:
 * the rails before anything is sent ({@see requirePrerequisites()}), the same-instance check and the baseline
 * ({@see open()}), the run's own persons ({@see TestPersons}) and entries, the store check after each step, the
 * sandbox backend ({@see LiveSandbox}) with the cleanup runs, and the teardown of exactly what the run created.
 *
 * Entries go out with the minimal service user's token from phpunit.xml; the admin login token from
 * `config/credentials.php` is used only for the run's persons. Tokens and the instance URL never appear in what it
 * records or throws.
 */
final class LiveRun
{
    public const FIXTURES = __DIR__ . '/../../Contract/fixtures/';

    private const CREDENTIALS = __DIR__ . '/../../../config/credentials.php';

    private const CATEGORY = 'passwordStore';

    private const NO_GUARDED_DRY_RUN = 'Run the guarded dry run right before the apply.';

    public readonly TestPersons $persons;

    public readonly RunEntries $entries;

    /** @var list<string> what the run noticed about its setup, for the results */
    public array $notes = [];

    private ?LiveSandbox $sandbox = null;

    private string $cleanupToken = '';

    /** Whether the last web cron call was a dry run that passed {@see DryRunGuard}; {@see webApply()} needs it. */
    private bool $guardedWebDryRun = false;

    /** Whether the last `bin/cleanup.php` run was a dry run that passed {@see DryRunGuard}; its `--apply` needs it. */
    private bool $guardedCliDryRun = false;

    /** @var array<int, int> value ID => person ID, for every value this run created */
    private array $created = [];

    /** @var \Closure(array<string, mixed>, string): LiveSandbox */
    private readonly \Closure $newSandbox;

    /**
     * @param array<string, mixed> $credentials the content of `config/credentials.php` (admin login token, JWT secret)
     * @param array<string, mixed> $settings the instance's raw settings, planted into the sandbox's cache only
     * @param (\Closure(array<string, mixed>, string): LiveSandbox)|null $newSandbox makes the sandbox from its
     *        credentials and JWT secret; a real {@see LiveSandbox} unless a unit test passes a double
     */
    public function __construct(
        public readonly ChurchToolsCalls $ct,
        #[\SensitiveParameter]
        private readonly array $credentials,
        #[\SensitiveParameter]
        private readonly string $serviceToken,
        public readonly string $valuesPath,
        public readonly int $categoryId,
        public readonly array $settings,
        string $namePrefix,
        ?\Closure $newSandbox = null,
    ) {
        $this->newSandbox = $newSandbox ?? static fn(array $credentials, string $jwtSecret): LiveSandbox => new LiveSandbox($credentials, $jwtSecret);
        $this->persons = new TestPersons($ct, (string) ($credentials['CT_API_TOKEN'] ?? ''), $namePrefix);
        $this->entries = new RunEntries($ct, $serviceToken, $valuesPath);
    }

    /**
     * The rails before anything is read or sent: the explicit opt-in first, then the contract prerequisites and
     * `admin_users.json`, then a reminder on STDERR. Call it first in `setUpBeforeClass`.
     */
    public static function requirePrerequisites(string $optIn, string $label): void
    {
        OptIn::requireOrSkip($optIn);
        ContractPrerequisites::assertMet();
        if (!is_readable(self::FIXTURES . 'admin_users.json')) {
            throw new \RuntimeException("The $label needs tests/Contract/fixtures/admin_users.json. See docs/development.md.");
        }
        fwrite(STDERR, "\n[$label] Reminder: run this only against a dedicated TEST instance, never production. It creates and deletes persons and entries.\n");
    }

    /**
     * Reads `config/credentials.php`, stops unless it and phpunit.xml point to the same instance and it holds an admin
     * login token, finds `passwordStore` and the settings, and takes the baseline. Reads only; writes nothing.
     */
    public static function open(string $namePrefix): self
    {
        $apiUrl = getenv('CT_API_URL');
        /** @var array<string, mixed> $credentials */
        $credentials = PhpFile::load(self::CREDENTIALS);

        // Making the client sends nothing; openWith() checks the instance before the first call.
        return self::openWith(new ChurchToolsCalls((string) $apiUrl), $credentials, $apiUrl, (string) getenv('CT_API_TOKEN'), $namePrefix);
    }

    /**
     * {@see open()} without reading the environment or the credentials file: stops unless `$credentials` and
     * `$phpunitUrl` point to the same instance and `$credentials` holds an admin login token, both before any call
     * goes out; then finds `passwordStore` and the settings and takes the baseline. Reads only; writes nothing.
     *
     * @param array<string, mixed> $credentials the content of `config/credentials.php`
     * @param string|false $phpunitUrl `CT_API_URL` from phpunit.xml, as getenv() returns it
     * @param (\Closure(array<string, mixed>, string): LiveSandbox)|null $newSandbox see the constructor
     */
    public static function openWith(
        ChurchToolsCalls $ct,
        #[\SensitiveParameter]
        array $credentials,
        string|false $phpunitUrl,
        #[\SensitiveParameter]
        string $serviceToken,
        string $namePrefix,
        ?\Closure $newSandbox = null,
    ): self {
        SameInstance::assert($phpunitUrl, $credentials);
        Assert::assertNotSame('', (string) ($credentials['CT_API_TOKEN'] ?? ''), 'config/credentials.php needs CT_API_TOKEN, an admin login token of the test instance.');

        $module = self::okWith($ct, 'custommodules/ctpassstore', $serviceToken);
        $moduleId = (int) ($module['data']['id'] ?? 0);
        $categories = [];
        foreach (self::okWith($ct, "custommodules/$moduleId/customdatacategories", $serviceToken)['data'] ?? [] as $category) {
            if (is_array($category)) {
                $categories[(string) ($category['name'] ?? '')] = (int) ($category['id'] ?? 0);
            }
        }
        $categoryId = $categories[self::CATEGORY] ?? 0;
        Assert::assertGreaterThan(0, $categoryId, self::CATEGORY . ' not found.');
        $settingsValues = self::okWith($ct, "custommodules/$moduleId/customdatacategories/" . ($categories['settings'] ?? 0) . '/customdatavalues', $serviceToken)['data'] ?? [];
        Assert::assertCount(1, $settingsValues, 'Exactly one settings value expected.');
        $settings = json_decode((string) $settingsValues[0]['value'], true, 512, JSON_THROW_ON_ERROR);
        Assert::assertIsArray($settings);

        $run = new self($ct, $credentials, $serviceToken, "custommodules/$moduleId/customdatacategories/$categoryId/customdatavalues", $categoryId, $settings, $namePrefix, $newSandbox);
        $run->entries->snapshot();

        return $run;
    }

    /**
     * A GET as the service user that must answer 200.
     *
     * @return array<mixed>
     */
    public function serviceGet(string $path): array
    {
        return self::okWith($this->ct, $path, $this->serviceToken);
    }

    /**
     * A direct call as the service user, for timing. It must answer 200; a failed request stops the run.
     *
     * @return array{status: int, body: array<mixed>|null, bytes: int, ms: float}
     */
    public function serviceCall(string $method, string $path): array
    {
        $response = $this->ct->call($method, $path, $this->serviceToken);
        Assert::assertSame(200, $response['status'], $method . ' ' . preg_replace('/\d+/', '{n}', explode('?', $path)[0]) . " answered {$response['status']}.");

        return $response;
    }

    /**
     * Writes an entry for `$person` with the service user's token and remembers it for teardown.
     *
     * @return int the value ID
     */
    public function createEntry(int $person, string $ciphertext): int
    {
        $response = $this->ct->call('POST', $this->valuesPath, $this->serviceToken, [
            'dataCategoryId' => $this->categoryId,
            'value' => json_encode(['personId' => $person, 'secondaryPwd' => $ciphertext], JSON_THROW_ON_ERROR),
        ]);
        Assert::assertContains($response['status'], [200, 201], "Creating an entry failed with {$response['status']}.");
        $id = (int) ($response['body']['data']['id'] ?? 0);
        Assert::assertGreaterThan(0, $id);
        Assert::assertFalse($this->entries->isBaseline($id), 'ChurchTools answered the ID of a baseline value.');
        $this->created[$id] = $person;

        return $id;
    }

    /**
     * Stops the run if the baseline changed or a value appeared that this run didn't create; adopts values the
     * backend created for the run's persons (its own ones and `$alsoOwn`; a PUT may create one).
     *
     * @param list<int> $alsoOwn persons outside {@see TestPersons} the run wrote entries for
     * @return array<int, int> value ID => person ID of every value now in the store
     */
    public function store(array $alsoOwn = []): array
    {
        $baseline = $this->entries->baseline();
        $own = [...$this->persons->ids(), ...$alsoOwn];
        $now = [];
        foreach ($this->serviceGet($this->valuesPath)['data'] ?? [] as $value) {
            $id = (int) $value['id'];
            $raw = (string) $value['value'];
            $now[$id] = (int) (json_decode($raw, true)['personId'] ?? 0);
            if (isset($baseline[$id])) {
                Assert::assertSame($baseline[$id], $raw, "Baseline value $id changed by someone else; stopping.");
            } elseif (!isset($this->created[$id])) {
                Assert::assertContains($now[$id], $own, "Value $id appeared that this run didn't create; stopping.");
                $this->created[$id] = $now[$id];
            }
        }
        foreach (array_keys($baseline) as $id) {
            Assert::assertArrayHasKey($id, $now, "Baseline value $id disappeared; stopping.");
        }

        return $now;
    }

    /**
     * Starts the backend in a sandbox: the real credentials with the service user's token and a random
     * `CLEANUP_TOKEN` that only this object knows.
     */
    public function startSandbox(): LiveSandbox
    {
        $this->cleanupToken = bin2hex(random_bytes(32));
        $credentials = $this->credentials;
        $credentials['CT_API_TOKEN'] = $this->serviceToken;
        $credentials['CLEANUP_TOKEN'] = $this->cleanupToken;
        foreach (['OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET'] as $key) {
            if (!isset($credentials[$key])) {
                // Not used: the run mints backend tokens directly.
                $credentials[$key] = 'live-run-unused-' . bin2hex(random_bytes(4));
                $this->notes[] = "$key is missing in config/credentials.php; the sandbox uses a dummy value.";
            }
        }
        $this->sandbox = ($this->newSandbox)($credentials, (string) ($this->credentials['JWT_SECRET'] ?? ''));
        $this->sandbox->start();

        return $this->sandbox;
    }

    public function sandbox(): LiveSandbox
    {
        return $this->sandbox ?? throw new \LogicException('No sandbox.');
    }

    /** Issues backend tokens as a login would (spec 4.3), with the JWT secret of `config/credentials.php`. */
    public function userTokens(): UserTokens
    {
        return new UserTokens((string) ($this->credentials['JWT_SECRET'] ?? ''), new SystemClock(), new FirebaseTokenCodec());
    }

    /**
     * One request to the sandbox backend. A 502/503 from it (ChurchTools unavailable or rate limiting) is recorded,
     * waited out and retried once; the retried request's time counts.
     *
     * @param array<string, mixed>|null $json
     * @return array{status: int, body: array<mixed>|null, ms: float}
     */
    public function backend(string $method, string $path, #[\SensitiveParameter] ?string $bearer, ?array $json, ?int $expected): array
    {
        $what = $method . ' ' . preg_replace('/\d+/', '{n}', $path);
        for ($attempt = 1; ; $attempt++) {
            $response = $this->sandbox()->request($method, $path, $bearer, $json);
            $ms = $response['ms'];
            $raw = $response['raw'];
            $body = json_decode($raw, true);
            $status = $response['status'];
            if (in_array($status, [502, 503], true) && $attempt === 1) {
                $wait = max(5, (int) $response['retryAfter']);
                $this->ct->events[] = sprintf('%s backend %s: %d %s, waited %d s', date('H:i:s'), $what, $status, (string) ($body['type'] ?? ''), $wait);
                sleep($wait);

                continue;
            }
            if ($expected !== null) {
                Assert::assertSame($expected, $status, "$what: " . substr($raw, 0, 300));
            }

            return ['status' => $status, 'body' => is_array($body) ? $body : null, 'ms' => $ms];
        }
    }

    /**
     * The web cron's dry run (spec 4.12) on the sandbox, after removing its cooldown record. It must answer 200, and
     * {@see DryRunGuard} stops the run unless it is `complete` and found at most `$maxGone` gone persons; only then
     * may {@see webApply()} follow.
     *
     * @return array{ms: float, body: array<mixed>|null}
     */
    public function webDryRun(int $maxGone): array
    {
        $this->guardedWebDryRun = false;
        $this->sandbox()->plantSettings($this->settings);
        $this->sandbox()->clearCleanupCooldown();
        $dry = $this->backend('POST', '/v1/cleanup', $this->cleanupToken, null, 200);
        DryRunGuard::assertWebWithin($dry['body'], $maxGone);
        $this->guardedWebDryRun = true;

        return ['ms' => round($dry['ms'], 1), 'body' => $dry['body']];
    }

    /**
     * The web cron with `?apply=1` until `complete` (at most `$maxCalls` calls), removing the sandbox's cooldown record
     * before each call; each must answer 200. Only right after {@see webDryRun()}.
     *
     * @return array{calls: list<array{ms: float, body: array<mixed>|null}>, cooldownRecordFound: list<bool>}
     */
    public function webApply(int $maxCalls): array
    {
        if (!$this->guardedWebDryRun) {
            throw new \LogicException(self::NO_GUARDED_DRY_RUN);
        }
        $this->guardedWebDryRun = false;
        $result = ['calls' => [], 'cooldownRecordFound' => []];
        for ($call = 1; $call <= $maxCalls; $call++) {
            $this->sandbox()->plantSettings($this->settings);
            $result['cooldownRecordFound'][] = $this->sandbox()->clearCleanupCooldown();
            $apply = $this->backend('POST', '/v1/cleanup?apply=1', $this->cleanupToken, null, 200);
            $result['calls'][] = ['ms' => round($apply['ms'], 1), 'body' => $apply['body']];
            if (($apply['body']['complete'] ?? false) === true) {
                break;
            }
        }

        return $result;
    }

    /**
     * `bin/cleanup.php` (spec 4.11) in the sandbox. {@see DryRunGuard} stops a dry run unless it ends with exit 0, its
     * summary counts exactly the persons it names, and all of them are in `$gone`; `--apply` runs only right after such
     * a dry run.
     *
     * @param list<int> $gone the persons the run made gone
     * @return array{exit: int, output: string, ms: float}
     */
    public function cliCleanup(bool $apply, array $gone): array
    {
        if ($apply && !$this->guardedCliDryRun) {
            throw new \LogicException(self::NO_GUARDED_DRY_RUN);
        }
        $this->guardedCliDryRun = false;
        $this->sandbox()->plantSettings($this->settings);
        $run = $this->sandbox()->runCleanupScript($apply ? ['--apply'] : []);
        if (!$apply) {
            DryRunGuard::assertCliOnly($run['exit'], $run['output'], $gone);
            $this->guardedCliDryRun = true;
        }

        return $run;
    }

    /**
     * Deletes the values this run created (and those of its persons), deletes its persons, removes the sandbox and
     * checks that the store equals the baseline. Never throws.
     *
     * @param list<int> $alsoOwn persons outside {@see TestPersons} the run wrote entries for
     * @return array{deletedValues: int, notFound: int, deletedPersons: int, sandboxRemoved: bool, verified: bool, finalCount: int|null, differences: list<string>, errors: list<string>}
     */
    public function teardown(array $alsoOwn = []): array
    {
        $values = $this->entries->teardown(array_keys($this->created), [...$this->persons->ids(), ...$alsoOwn]);
        $this->persons->teardown();
        $this->sandbox?->stopAndRemove();
        $check = $this->entries->verify();

        return [
            'deletedValues' => $values['deletedValues'],
            'notFound' => $values['notFound'],
            'deletedPersons' => $this->persons->deletedCount(),
            'sandboxRemoved' => $this->sandbox === null || !is_dir($this->sandbox->folder),
            'verified' => $check['verified'],
            'finalCount' => $check['finalCount'],
            'differences' => $check['differences'],
            'errors' => [...$values['errors'], ...$this->persons->teardownErrors(), ...$check['errors']],
        ];
    }

    /**
     * What a run prints to STDERR after its teardown: the result, and a loud line if `passwordStore` doesn't equal the
     * baseline. Names value and person IDs only.
     *
     * @param array{verified: bool} $teardown the result of {@see teardown()}
     */
    public static function teardownReport(string $label, array $teardown): string
    {
        $report = "\n[$label] teardown: " . json_encode($teardown) . "\n";
        if (!$teardown['verified']) {
            $report .= "\n[$label] !!! TEARDOWN VERIFICATION FAILED: passwordStore doesn't equal the baseline. Check it by hand. !!!\n";
        }

        return $report;
    }

    /**
     * @return array<mixed>
     */
    private static function okWith(ChurchToolsCalls $ct, string $path, #[\SensitiveParameter] string $token): array
    {
        $response = $ct->call('GET', $path, $token);
        Assert::assertSame(200, $response['status'], 'GET ' . preg_replace('/\d+/', '{n}', explode('?', $path)[0]) . " answered {$response['status']}.");

        return $response['body'] ?? [];
    }
}
