<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Infrastructure\Setup;

use CtPassStore\Application\Exception\AlreadyConfiguredException;
use CtPassStore\Application\Exception\SetupCheckFailedException;
use CtPassStore\Application\SelfCheck\Check;
use CtPassStore\Application\SelfCheck\CheckOutcome;
use CtPassStore\Application\SelfCheck\SelfCheck;
use CtPassStore\Application\Setup\SetupReport;
use CtPassStore\Application\Setup\SetupValues;
use CtPassStore\Config\BackendConfig;
use CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\Credential;
use CtPassStore\Infrastructure\ChurchTools\Exception\UnavailableException;
use CtPassStore\Infrastructure\ChurchTools\LoginResult;
use CtPassStore\Infrastructure\Kv\KvSchema;
use CtPassStore\Infrastructure\Setup\CredentialsWriter;
use CtPassStore\Infrastructure\Setup\FileInstaller;
use CtPassStore\Infrastructure\Setup\InstanceAddress;
use CtPassStore\Tests\Support\FakeChurchToolsClient;
use Monolog\Handler\TestHandler;
use Monolog\Logger;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * Catalog SU-13 to SU-16: the installation of `POST /v1/setup` (spec 4.10 rules 5 to 9).
 */
final class FileInstallerTest extends TestCase
{
    private const ORIGIN = 'https://example.church.tools';
    private const LOGIN = 'ctpassstore-service';
    private const PASSWORD = 'Service-PASSWORD-4711';
    private const TOKEN = 'service-login-TOKEN-0815';
    private const SERVICE_USER = 77;
    private const CLIENT_ID = 'oauth-client-id';
    private const CLIENT_SECRET = 'oauth-client-SECRET-1234';
    private const IP = '203.0.113.7';
    private const NOT_RUN = 'Not run, because an earlier check failed.';

    /** Every check of install(), in order; `Local pre-check` is the stub of this test. */
    private const CHECKS = [
        'Instance address',
        'Local pre-check',
        'Service user login',
        'Extension module',
        'Service user rights',
        'Service user write rights',
        'Password store readable',
        'OAuth client',
    ];

    private string $root;
    private string $config;
    private string $cache;
    private string $logs;
    private FakeChurchToolsClient $churchTools;
    private TestHandler $log;
    private bool $precheckOk = true;
    /** @var array<string, int> */
    private array $categoryIds;
    /** @var list<BackendConfig> the configurations the final self-check was built with */
    private array $selfCheckConfigs = [];

    protected function setUp(): void
    {
        $this->root = sys_get_temp_dir() . '/ctps-install-' . bin2hex(random_bytes(6));
        $this->config = $this->root . '/config';
        $this->cache = $this->root . '/cache';
        $this->logs = $this->root . '/logs';
        mkdir($this->config, 0o700, true);

        $this->churchTools = new FakeChurchToolsClient();
        $this->categoryIds = $this->churchTools->addModule(KvSchema::EXTENSION_KEY, [
            KvSchema::SETTINGS_CATEGORY,
            KvSchema::ENCRYPTION_CATEGORY,
            KvSchema::PASSWORD_CATEGORY,
            KvSchema::ACCESS_CATEGORY,
        ]);
        $this->churchTools->setServiceUserPermissions($this->servicePermissions());
        $this->churchTools->addLogin(self::LOGIN, self::PASSWORD, self::SERVICE_USER);
        $this->churchTools->setLoginToken(self::SERVICE_USER, self::TOKEN);
        $this->churchTools->addUser(Credential::loginToken(self::TOKEN), self::SERVICE_USER, self::LOGIN, []);
        $this->churchTools->setOAuthClient(self::CLIENT_ID, self::CLIENT_SECRET);

        $this->log = new TestHandler();
    }

    protected function tearDown(): void
    {
        self::remove($this->root);
    }

    private static function remove(string $path): void
    {
        if (is_link($path) || is_file($path)) {
            @unlink($path);

            return;
        }
        if (!is_dir($path)) {
            return;
        }
        @chmod($path, 0o700);
        foreach (scandir($path) ?: [] as $name) {
            if ($name !== '.' && $name !== '..') {
                self::remove($path . '/' . $name);
            }
        }
        @rmdir($path);
    }

    /**
     * The minimal service user (S1-S4 of the wizard spec).
     *
     * @param array<string, mixed> $extension replaces single `ctpassstore` rights
     * @param array<string, mixed> $more further modules
     * @return array<string, mixed>
     */
    private function servicePermissions(array $extension = [], array $more = []): array
    {
        $all = array_values($this->categoryIds);
        $store = [$this->categoryIds[KvSchema::PASSWORD_CATEGORY]];

        return $more + [
            KvSchema::EXTENSION_KEY => $extension + [
                'view' => true,
                'view custom category' => $all,
                'view custom data' => $all,
                'create custom data' => $store,
                'edit custom data' => $store,
                'delete custom data' => $store,
            ],
            'churchdb' => ['view' => true, 'view alldata' => [1], 'view archive' => true, 'view hidden persons' => true],
        ];
    }

    private function installer(): FileInstaller
    {
        $logger = new Logger('test');
        $logger->pushHandler($this->log);
        $precheck = new class ($this->precheckOk) implements Check {
            public function __construct(private readonly bool $ok) {}

            public function name(): string
            {
                return 'Local pre-check';
            }

            public function run(): CheckOutcome
            {
                return $this->ok ? CheckOutcome::ok('fine') : CheckOutcome::fail('config/ is not writable.');
            }
        };
        $churchTools = $this->churchTools;

        return new FileInstaller(
            $this->config,
            $this->cache,
            $this->logs,
            new CredentialsWriter($this->config),
            [$precheck],
            static fn(string $origin): InstanceAddress => InstanceAddress::fromOrigin($origin, static fn(string $host): array => ['93.184.216.34']),
            static fn(InstanceAddress $address): FakeChurchToolsClient => $churchTools,
            static fn(InstanceAddress $address, Credential $credential): ChurchToolsClient => $churchTools,
            function (BackendConfig $config, ChurchToolsClient $client) use ($logger): SelfCheck {
                $this->selfCheckConfigs[] = $config;

                return new SelfCheck([new class implements Check {
                    public function name(): string
                    {
                        return 'Self-check after setup';
                    }

                    public function run(): CheckOutcome
                    {
                        return CheckOutcome::ok('fine');
                    }
                }], $logger);
            },
            $logger,
            '1.2.3',
        );
    }

    private function install(string $origin = self::ORIGIN, string $password = self::PASSWORD): SetupReport
    {
        return $this->installer()->install($origin, new SetupValues(self::LOGIN, $password, self::CLIENT_ID, self::CLIENT_SECRET), self::IP);
    }

    private static function base64urlBytes(string $value): int
    {
        self::assertMatchesRegularExpression('/^[A-Za-z0-9_-]+$/', $value, 'base64url without padding');
        $decoded = base64_decode(strtr($value, '-_', '+/'), true);
        self::assertIsString($decoded);

        return strlen($decoded);
    }

    /** @return array<string, mixed> */
    private function writtenCredentials(): array
    {
        $values = require $this->config . '/credentials.php';
        self::assertIsArray($values);

        return $values;
    }

    // ---------------------------------------------------------------- SU-13

    public function testHappyPathWritesTheCredentialsAndReports(): void
    {
        $report = $this->install();

        $path = $this->config . '/credentials.php';
        $values = $this->writtenCredentials();
        $config = BackendConfig::fromArray($values, $path, $this->cache);
        self::assertSame('https://example.church.tools/api', $config->apiUrl);
        self::assertSame('https://example.church.tools', $config->instanceOrigin());
        self::assertSame(self::TOKEN, $config->apiToken);
        self::assertSame(self::CLIENT_ID, $config->oauthClientId);
        self::assertSame(self::CLIENT_SECRET, $config->oauthClientSecret);
        self::assertSame(48, self::base64urlBytes($config->jwtSecret));
        self::assertIsString($values['CLEANUP_TOKEN']);
        self::assertSame(43, strlen($values['CLEANUP_TOKEN']));
        self::assertSame(32, self::base64urlBytes($values['CLEANUP_TOKEN']));
        self::assertSame($values['CLEANUP_TOKEN'], $report->cleanupToken);
        self::assertSame(['CT_API_URL', 'CT_API_TOKEN', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET', 'JWT_SECRET', 'CLEANUP_TOKEN'], array_keys($values));
        self::assertSame(0o600, fileperms($path) & 0o777);

        self::assertSame(self::ORIGIN, $report->instanceUrl);
        self::assertSame(self::CLIENT_ID, $report->oauthClientId);
        self::assertSame('1.2.3', $report->version);
        self::assertSame([['name' => 'Self-check after setup', 'status' => 'ok', 'message' => 'fine']], $report->tests);
        self::assertCount(1, $this->selfCheckConfigs, 'The self-check runs once, with the new values.');
        self::assertSame($config->jwtSecret, $this->selfCheckConfigs[0]->jwtSecret);

        foreach ([$this->cache, $this->logs] as $folder) {
            self::assertDirectoryExists($folder);
            self::assertSame(0o700, fileperms($folder) & 0o777);
        }
        self::assertTrue($this->log->hasInfoThatContains('Backend set up for https://example.church.tools from ' . self::IP));
    }

    public function testTheSuccessLineIsLoggedEvenIfALaterStepFails(): void
    {
        // credentials.php is written, then the log folder can't be made: the installation happened and must be on record.
        file_put_contents($this->logs, 'in the way');

        try {
            $this->install();
            self::fail('The folder step must fail.');
        } catch (\Throwable) {
        }

        self::assertFileExists($this->config . '/credentials.php');
        self::assertTrue($this->log->hasInfoThatContains('Backend set up for https://example.church.tools from ' . self::IP));
    }

    public function testTheOriginIsUsedExactlyAsReceived(): void
    {
        $this->install('https://example.church.tools:8443');

        $values = $this->writtenCredentials();
        self::assertSame('https://example.church.tools:8443/api', $values['CT_API_URL']);
        self::assertArrayNotHasKey('CORS', $values);
        self::assertSame('https://example.church.tools:8443', BackendConfig::fromArray($values, '/x', sys_get_temp_dir())->instanceOrigin());
    }

    public function testTheSecretsDifferBetweenInstallations(): void
    {
        $first = $this->install();
        $firstValues = $this->writtenCredentials();
        unlink($this->config . '/credentials.php');

        $second = $this->install();

        self::assertNotSame($first->cleanupToken, $second->cleanupToken);
        self::assertNotSame($firstValues['JWT_SECRET'], $this->writtenCredentials()['JWT_SECRET']);
    }

    public function testPrecheckRunsTheLocalChecks(): void
    {
        $report = $this->installer()->precheck();

        self::assertSame('1.2.3', $report->version);
        self::assertSame([['name' => 'Local pre-check', 'status' => 'ok', 'message' => 'fine']], $report->tests);
        self::assertSame([], $this->churchTools->calls(), 'The pre-check calls nothing outside the server.');
        self::assertFalse(file_exists($this->cache) || file_exists($this->logs));
    }

    // ---------------------------------------------------------------- SU-14

    /** @return iterable<string, array{string, string}> */
    public static function failingChecks(): iterable
    {
        yield 'bad origin' => ['bad origin', 'Instance address'];
        yield 'pre-check' => ['pre-check', 'Local pre-check'];
        yield 'wrong password' => ['wrong password', 'Service user login'];
        yield 'token of another person' => ['another person', 'Service user login'];
        yield 'login name hidden' => ['hidden login name', 'Service user login'];
        yield 'token not accepted by whoami' => ['token rejected', 'Service user login'];
        yield 'totp' => ['totp', 'Service user login'];
        yield 'missing module' => ['missing module', 'Extension module'];
        yield 'administrative rights' => ['admin rights', 'Service user rights'];
        yield 'missing write rights' => ['no write rights', 'Service user write rights'];
        yield 'OAuth client rejected' => ['oauth rejected', 'OAuth client'];
        yield 'OAuth client ID with whitespace' => ['oauth whitespace', 'OAuth client'];
    }

    #[DataProvider('failingChecks')]
    public function testAFailingCheckStopsTheRunAndWritesNothing(string $case, string $failing): void
    {
        $origin = self::ORIGIN;
        $password = self::PASSWORD;
        $clientId = self::CLIENT_ID;
        switch ($case) {
            case 'bad origin':
                $origin = 'http://example.church.tools';
                break;
            case 'pre-check':
                $this->precheckOk = false;
                break;
            case 'wrong password':
                $password = 'wrong';
                break;
            case 'another person':
                $this->churchTools->addUser(Credential::loginToken(self::TOKEN), 4711, 'someone-else', []);
                break;
            case 'hidden login name':
                $this->churchTools->hideUsername(Credential::loginToken(self::TOKEN));
                break;
            case 'token rejected':
                $this->churchTools->setLoginToken(self::SERVICE_USER, 'token-whoami-does-not-know');
                break;
            case 'totp':
                $this->churchTools->addLogin(self::LOGIN, self::PASSWORD, self::SERVICE_USER, LoginResult::STATUS_TOTP);
                break;
            case 'missing module':
                $this->churchTools->removeModule(KvSchema::EXTENSION_KEY);
                break;
            case 'admin rights':
                $this->churchTools->setServiceUserPermissions($this->servicePermissions([], ['churchcore' => ['administer settings' => true]]));
                break;
            case 'no write rights':
                $this->churchTools->setServiceUserPermissions($this->servicePermissions(['delete custom data' => []]));
                break;
            case 'oauth rejected':
                $this->churchTools->setOAuthClient(self::CLIENT_ID, 'another-secret');
                break;
            case 'oauth whitespace':
                $clientId = 'client id';
                break;
        }

        try {
            $this->installer()->install($origin, new SetupValues(self::LOGIN, $password, $clientId, self::CLIENT_SECRET), self::IP);
            self::fail('SetupCheckFailedException expected.');
        } catch (SetupCheckFailedException $e) {
            $tests = $e->report->tests;
        }

        self::assertSame(self::CHECKS, array_column($tests, 'name'));
        $index = array_search($failing, self::CHECKS, true);
        foreach ($tests as $i => $test) {
            if ($i < $index) {
                self::assertSame('ok', $test['status'], $test['name'] . ': ' . $test['message']);
            } elseif ($i === $index) {
                self::assertSame('fail', $test['status'], $test['name']);
                self::assertNotSame(self::NOT_RUN, $test['message']);
                self::assertNotSame('', $test['message']);
            } else {
                self::assertSame(['name' => $test['name'], 'status' => 'fail', 'message' => self::NOT_RUN], $test);
            }
        }
        $this->assertNothingWritten();
        self::assertSame([], $this->selfCheckConfigs);
        self::assertTrue($this->log->hasWarningThatContains($failing), 'The failed check is logged by name.');
        self::assertTrue($this->log->hasWarningThatContains(self::IP), 'The failure is logged with the IP.');
    }

    public function testAnotherPersonsTokenIsExplained(): void
    {
        $this->churchTools->addUser(Credential::loginToken(self::TOKEN), 4711, 'someone-else', []);

        try {
            $this->install();
            self::fail('SetupCheckFailedException expected.');
        } catch (SetupCheckFailedException $e) {
            self::assertStringContainsString('another person', $e->report->tests[2]['message']);
        }
    }

    public function testAHiddenLoginNameNamesTheMissingRight(): void
    {
        $this->churchTools->hideUsername(Credential::loginToken(self::TOKEN));

        try {
            $this->install();
            self::fail('SetupCheckFailedException expected.');
        } catch (SetupCheckFailedException $e) {
            self::assertStringContainsString('security level view own data', $e->report->tests[2]['message']);
            self::assertStringContainsString('no login name', $e->report->tests[2]['message']);
        }
    }

    public function testTheAddressMessageComesFromTheCheck(): void
    {
        try {
            $this->install('');
            self::fail('SetupCheckFailedException expected.');
        } catch (SetupCheckFailedException $e) {
            self::assertSame('fail', $e->report->tests[0]['status']);
            self::assertStringContainsString('https://your.church.tools', $e->report->tests[0]['message']);
        }
        self::assertSame([], $this->churchTools->calls(), 'No call to ChurchTools before the address is checked.');
    }

    private function assertNothingWritten(): void
    {
        self::assertFileDoesNotExist($this->config . '/credentials.php');
        self::assertDirectoryDoesNotExist($this->cache);
        self::assertDirectoryDoesNotExist($this->logs);
        $left = array_values(array_diff(scandir($this->config) ?: [], ['.', '..', '.setup.lock']));
        self::assertSame([], $left, 'No temp file in config/.');
    }

    // ---------------------------------------------------------------- SU-15

    public function testChurchToolsUnavailablePropagatesAndWritesNothing(): void
    {
        $this->churchTools->failNext('fetch', new UnavailableException('POST login: no connection.'));

        try {
            $this->install();
            self::fail('UnavailableException expected.');
        } catch (UnavailableException) {
        }

        $this->assertNothingWritten();
    }

    public function testChurchToolsUnavailableDuringWhoamiPropagates(): void
    {
        $this->churchTools->failNext('whoami', new UnavailableException('GET whoami: no connection.'));

        $this->expectException(UnavailableException::class);
        try {
            $this->install();
        } finally {
            $this->assertNothingWritten();
        }
    }

    public function testSecondInstallIsAlreadyConfigured(): void
    {
        $this->install();
        $before = (string) file_get_contents($this->config . '/credentials.php');
        $calls = count($this->churchTools->calls());

        try {
            $this->install();
            self::fail('AlreadyConfiguredException expected.');
        } catch (AlreadyConfiguredException) {
        }

        self::assertSame($before, file_get_contents($this->config . '/credentials.php'));
        self::assertSame($calls, count($this->churchTools->calls()), 'Refused before any check runs.');
    }

    public function testPrecheckWithCredentialsIsAlreadyConfigured(): void
    {
        file_put_contents($this->config . '/credentials.php', '<?php return [];');

        $this->expectException(AlreadyConfiguredException::class);
        $this->installer()->precheck();
    }

    public function testADanglingSymlinkCountsAsConfigured(): void
    {
        symlink($this->root . '/nowhere', $this->config . '/credentials.php');

        $this->expectException(AlreadyConfiguredException::class);
        $this->install();
    }

    // ---------------------------------------------------------------- SU-16

    public function testPasswordAndTokenNeverLogged(): void
    {
        $report = $this->install();
        $jwtSecret = (string) $this->writtenCredentials()['JWT_SECRET'];
        unlink($this->config . '/credentials.php');
        $this->churchTools->setOAuthClient(self::CLIENT_ID, 'another-secret');
        try {
            $this->install();
        } catch (SetupCheckFailedException $e) {
            $failed = $e->report;
        }
        self::assertTrue(isset($failed));

        $logged = '';
        foreach ($this->log->getRecords() as $record) {
            $logged .= $record['message'] . json_encode($record['context']) . json_encode($record['extra']);
        }
        self::assertNotSame('', $logged);
        $serialized = json_encode(get_object_vars($report), JSON_THROW_ON_ERROR) . json_encode(get_object_vars($failed), JSON_THROW_ON_ERROR)
            . print_r($report, true) . print_r($failed, true);
        foreach ([self::PASSWORD, self::TOKEN, self::CLIENT_SECRET, $jwtSecret] as $secret) {
            self::assertStringNotContainsString($secret, $logged);
            self::assertStringNotContainsString($secret, $serialized);
        }
        self::assertStringNotContainsString((string) $report->cleanupToken, $logged, 'The cleanup token is never logged.');
    }
}
