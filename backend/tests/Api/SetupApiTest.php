<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Api;

use CtPassStore\Http\Problem\ProblemType;
use CtPassStore\Infrastructure\ChurchTools\Credential;
use CtPassStore\Infrastructure\ChurchTools\GuzzleChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\GuzzleServiceTokenFetcher;
use CtPassStore\Infrastructure\ChurchTools\LoginResult;
use CtPassStore\Infrastructure\Kv\KvSchema;
use CtPassStore\Infrastructure\Setup\FileInstaller;
use CtPassStore\Infrastructure\Setup\InstanceAddress;
use CtPassStore\Kernel;
use CtPassStore\KernelSeams;
use CtPassStore\Tests\Support\PinnedClientAssertions;
use Firebase\JWT\JWT;
use Psr\Http\Message\ResponseInterface;
use Slim\App;
use Slim\Psr7\Factory\StreamFactory;

/**
 * Catalog SU-17, SU-18: `POST /v1/setup` through `Kernel::setup` with the real installer, and the normal app that
 * `Kernel::bootstrap` serves from the written `credentials.php` (spec 4.10).
 */
final class SetupApiTest extends ApiTestCase
{
    private const LOGIN = 'ctpassstore-service';
    private const PASSWORD = 'Service-PASSWORD-4711';
    private const TOKEN = 'service-login-TOKEN-0815';
    private const SERVICE_USER = 77;
    private const REDIRECT_URI = 'https://example.church.tools/ccm/ctpassstore/';

    private string $root;
    private string $credentials;
    private string $cache;
    private string $logFile;

    protected function setUp(): void
    {
        parent::setUp();
        $this->root = sys_get_temp_dir() . '/ctps-setup-api-' . bin2hex(random_bytes(6));
        mkdir($this->root . '/config', 0o700, true);
        $this->credentials = $this->root . '/config/credentials.php';
        $this->cache = $this->root . '/cache';
        $this->logFile = $this->root . '/logs/app.log';

        $this->churchTools->addLogin(self::LOGIN, self::PASSWORD, self::SERVICE_USER);
        $this->churchTools->setLoginToken(self::SERVICE_USER, self::TOKEN);
        $this->churchTools->addUser(Credential::loginToken(self::TOKEN), self::SERVICE_USER, self::LOGIN, []);
        $this->churchTools->setOAuthClient(self::OAUTH_CLIENT_ID, self::OAUTH_CLIENT_SECRET);
    }

    protected function tearDown(): void
    {
        parent::tearDown();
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

    /** @return App<null> */
    private function setupApp(): App
    {
        $churchTools = $this->churchTools;

        return $this->quietly(fn(): App => Kernel::setup(
            $this->credentials,
            $this->cache,
            $this->logFile,
            Kernel::installer(
                $this->credentials,
                $this->cache,
                $this->logFile,
                '1.2.3',
                static fn(string $origin): InstanceAddress => InstanceAddress::fromOrigin($origin, static fn(string $host): array => ['93.184.216.34']),
                static fn(InstanceAddress $address) => $churchTools,
                static fn(InstanceAddress $address, Credential $credential) => $churchTools,
            ),
            '1.2.3',
        ));
    }

    /** @return App<null> */
    private function bootstrapped(): App
    {
        return $this->quietly(fn(): App => Kernel::bootstrap($this->credentials, $this->cache, $this->logFile, $this->credentials . '.no-tuning', new KernelSeams($this->churchTools)));
    }

    /**
     * Runs with PHP's error log going nowhere, so the setup logger's fallback doesn't clutter the test output.
     *
     * @template T
     * @param \Closure(): T $call
     * @return T
     */
    private function quietly(\Closure $call): mixed
    {
        $previous = ini_set('error_log', '/dev/null');
        try {
            return $call();
        } finally {
            ini_set('error_log', (string) $previous);
        }
    }

    /**
     * @param App<null> $app
     * @param array<string, mixed>|null $json
     * @param array<string, string> $headers
     */
    private function call(App $app, string $method, string $path, ?array $json = null, array $headers = []): ResponseInterface
    {
        $request = $this->serverRequest($method, $path);
        foreach ($headers as $name => $value) {
            $request = $request->withHeader($name, $value);
        }
        if ($json !== null) {
            $request = $request->withHeader('Content-Type', 'application/json')
                ->withBody((new StreamFactory())->createStream(json_encode($json, JSON_THROW_ON_ERROR)));
        }

        return $this->quietly(static fn(): ResponseInterface => $app->handle($request));
    }

    /**
     * @param App<null> $app
     * @param array<string, string> $headers
     */
    private function postSetup(App $app, array $headers = ['Origin' => self::ORIGIN]): ResponseInterface
    {
        return $this->call($app, 'POST', '/v1/setup', [
            'serviceLogin' => self::LOGIN,
            'servicePassword' => self::PASSWORD,
            'oauthClientId' => self::OAUTH_CLIENT_ID,
            'oauthClientSecret' => self::OAUTH_CLIENT_SECRET,
        ], $headers);
    }

    public function testPrecheckListsTheLocalChecks(): void
    {
        $response = $this->call($this->setupApp(), 'GET', '/v1/setup');

        self::assertSame(200, $response->getStatusCode(), (string) $response->getBody());
        $body = $this->json($response);
        self::assertSame(
            ['PHP version and extensions', 'Config folder writable', 'Cache folder', 'Log folder', 'File locking'],
            array_column($body['tests'], 'name'),
        );
        self::assertSame(['ok'], array_values(array_unique(array_column($body['tests'], 'status'))), (string) $response->getBody());
        self::assertFileDoesNotExist($this->credentials);
        self::assertDirectoryDoesNotExist($this->cache);
        self::assertDirectoryDoesNotExist(dirname($this->logFile), 'The pre-check creates nothing.');
    }

    public function testFullSetupThenNormalApp(): void
    {
        $response = $this->postSetup($this->setupApp());

        self::assertSame(201, $response->getStatusCode(), (string) $response->getBody());
        $body = $this->json($response);
        self::assertSame(self::ORIGIN, $body['instanceUrl']);
        self::assertSame(self::OAUTH_CLIENT_ID, $body['oauthClientId']);
        self::assertSame('1.2.3', $body['version']);
        self::assertContains('Service user rights', array_column($body['tests'], 'name'), 'The tests of the self-check (spec 4.8).');
        self::assertNotContains('Tuning', array_column($body['tests'], 'name'), 'Setup mode does not read tuning.php.');
        self::assertFileExists($this->credentials);

        // The next request finds credentials.php: the normal app.
        $app = $this->bootstrapped();
        $accessToken = JWT::encode([
            'iss' => 'CtPassStore',
            'aud' => self::OAUTH_CLIENT_ID,
            'sub' => '42',
            'scopes' => ['api'],
            'iat' => time(),
            'exp' => time() + 3600,
            'jti' => bin2hex(random_bytes(8)),
        ], (string) file_get_contents(__DIR__ . '/../keys/privateKey1.pem'), 'RS256');
        $this->churchTools->addAuthorizationCode('code-1', str_repeat('v', 43), self::REDIRECT_URI, $accessToken);
        $this->churchTools->addUser(Credential::bearerToken($accessToken), 42, 'alice', [KvSchema::EXTENSION_KEY => ['view' => true]]);

        $login = $this->call($app, 'POST', '/v1/auth/token', ['code' => 'code-1', 'codeVerifier' => str_repeat('v', 43), 'redirectUri' => self::REDIRECT_URI]);

        self::assertSame(200, $login->getStatusCode(), (string) $login->getBody());
        self::assertArrayHasKey('accessToken', $this->json($login));
        foreach (['GET', 'POST'] as $method) {
            $this->assertProblem(ProblemType::AlreadyConfigured, $this->call($app, $method, '/v1/setup', $method === 'POST' ? [] : null));
        }
    }

    public function testSecondPostAfterSuccessIs409(): void
    {
        $app = $this->setupApp();
        self::assertSame(201, $this->postSetup($app)->getStatusCode());
        $written = (string) file_get_contents($this->credentials);

        $this->assertProblem(ProblemType::AlreadyConfigured, $this->postSetup($app));
        $this->assertProblem(ProblemType::AlreadyConfigured, $this->call($app, 'GET', '/v1/setup'));
        self::assertSame($written, file_get_contents($this->credentials));
    }

    public function testOriginHeaderMissingIs422(): void
    {
        $response = $this->postSetup($this->setupApp(), []);

        $body = $this->assertProblem(ProblemType::SetupCheckFailed, $response);
        self::assertSame('Instance address', $body['tests'][0]['name']);
        self::assertSame('fail', $body['tests'][0]['status']);
        self::assertSame('Not run, because an earlier check failed.', $body['tests'][1]['message']);
        self::assertFileDoesNotExist($this->credentials);
        self::assertSame([], $this->churchTools->calls());
    }

    public function testResponseContainsNoSecrets(): void
    {
        // The log folder exists, so the setup logger writes to the real file and the assertions below can fail.
        mkdir(dirname($this->logFile), 0o700);
        $response = $this->postSetup($this->setupApp());

        self::assertSame(201, $response->getStatusCode(), (string) $response->getBody());
        $raw = (string) $response->getBody();
        $credentials = require $this->credentials;
        self::assertIsArray($credentials);
        $secrets = [self::PASSWORD, self::TOKEN, self::OAUTH_CLIENT_SECRET, (string) $credentials['JWT_SECRET'], (string) $credentials['CLEANUP_TOKEN']];
        // The CLEANUP_TOKEN is the one secret the response returns, once (wizard spec 11.1).
        foreach (array_slice($secrets, 0, 4) as $secret) {
            self::assertStringNotContainsString($secret, $raw);
        }
        $body = $this->json($response);
        self::assertSame(['instanceUrl', 'oauthClientId', 'version', 'tests', 'cleanupToken'], array_keys($body));
        self::assertSame($credentials['CLEANUP_TOKEN'], $body['cleanupToken']);
        $logged = $this->loggedLines();
        self::assertStringContainsString('Backend set up for ' . self::ORIGIN, $logged, 'The success line is in the log file.');
        foreach ($secrets as $secret) {
            self::assertStringNotContainsString($secret, $logged);
        }

        // The web cron of the new backend takes that token (wizard spec 11.1).
        $cleanup = $this->call($this->bootstrapped(), 'POST', '/v1/cleanup', null, ['Authorization' => 'Bearer ' . $body['cleanupToken']]);

        self::assertSame(200, $cleanup->getStatusCode(), (string) $cleanup->getBody());
    }

    public function testFailedSetupsLogNoSecrets(): void
    {
        mkdir(dirname($this->logFile), 0o700);
        $app = $this->setupApp();

        $wrongPassword = $this->call($app, 'POST', '/v1/setup', [
            'serviceLogin' => self::LOGIN,
            'servicePassword' => 'Wrong-PASSWORD-0042',
            'oauthClientId' => self::OAUTH_CLIENT_ID,
            'oauthClientSecret' => self::OAUTH_CLIENT_SECRET,
        ], ['Origin' => self::ORIGIN]);
        self::assertSame(422, $wrongPassword->getStatusCode(), (string) $wrongPassword->getBody());

        $this->churchTools->addLogin(self::LOGIN, self::PASSWORD, self::SERVICE_USER, LoginResult::STATUS_TOTP);
        $totp = $this->postSetup($app);
        self::assertSame(422, $totp->getStatusCode(), (string) $totp->getBody());

        $logged = $this->loggedLines();
        self::assertStringContainsString('Setup refused for a request from', $logged, 'The refusals are in the log file.');
        foreach (['Wrong-PASSWORD-0042', self::PASSWORD, self::TOKEN, self::OAUTH_CLIENT_SECRET] as $secret) {
            self::assertStringNotContainsString($secret, $logged);
            self::assertStringNotContainsString($secret, (string) $wrongPassword->getBody() . (string) $totp->getBody());
        }
        self::assertFileDoesNotExist($this->credentials);
    }

    public function testTheProductionFactoriesOfTheInstallerPinTheConnection(): void
    {
        $installer = Kernel::installer($this->credentials, $this->cache, $this->logFile, '1.2.3');
        $address = InstanceAddress::fromOrigin('https://example.church.tools', static fn(string $host): array => ['93.184.216.34']);
        $property = static fn(string $name): \Closure => (new \ReflectionProperty(FileInstaller::class, $name))->getValue($installer);

        $fetcher = $property('fetchers')($address);
        self::assertInstanceOf(GuzzleServiceTokenFetcher::class, $fetcher);
        PinnedClientAssertions::assertPinned((new \ReflectionProperty(GuzzleServiceTokenFetcher::class, 'http'))->getValue($fetcher), $address);

        $client = $property('clients')($address, Credential::loginToken(self::TOKEN));
        PinnedClientAssertions::assertPinned((new \ReflectionProperty(GuzzleChurchToolsClient::class, 'http'))->getValue($client), $address);
    }

    private function loggedLines(): string
    {
        $files = glob(dirname($this->logFile) . '/app-*.log') ?: [];
        self::assertNotSame([], $files, 'The setup logger wrote a log file.');

        return implode("\n", array_map(static fn(string $file): string => (string) file_get_contents($file), $files));
    }

    /** SU-18 */
    public function testWriteFailureWithUnwritableLogsStillAnswersAProblem(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            self::markTestSkipped('Permissions are not enforced for root.');
        }
        mkdir(dirname($this->logFile), 0o700);
        $app = $this->setupApp();
        // After the pre-checks passed: config/ and logs/ lose their write right before the last check.
        $this->churchTools->beforeNext('exchangeAuthorizationCode', function (): void {
            chmod($this->root . '/config', 0o500);
            chmod(dirname($this->logFile), 0o500);
        });

        $response = $this->postSetup($app);

        $body = $this->assertProblem(ProblemType::Misconfigured, $response);
        self::assertStringContainsString('config/', (string) $body['detail']);
        self::assertFileDoesNotExist($this->credentials);
    }

    /** SU-18 */
    public function testSetupLoggerFallsBackToTheErrorLogAndCreatesNothing(): void
    {
        $errorLog = $this->root . '/php-error.log';
        $previous = ini_set('error_log', $errorLog);
        try {
            $logger = Kernel::setupLogger($this->root . '/missing/logs/app.log', '1.2.3');
            $logger->warning('Setup refused for a request from 203.0.113.7.');
        } finally {
            ini_set('error_log', (string) $previous);
        }

        self::assertDirectoryDoesNotExist($this->root . '/missing');
        self::assertStringContainsString('Setup refused for a request from 203.0.113.7.', (string) file_get_contents($errorLog));
    }
}
