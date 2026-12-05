<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Api;

use CtPassStore\Application\Exception\SetupCheckFailedException;
use CtPassStore\Application\Port\Installer;
use CtPassStore\Application\Setup\SetupReport;
use CtPassStore\Application\Setup\SetupValues;
use CtPassStore\Http\Problem\ProblemType;
use CtPassStore\Kernel;
use PHPUnit\Framework\Attributes\DataProvider;
use Psr\Http\Message\ResponseInterface;
use Slim\App;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Factory\StreamFactory;

/**
 * Catalog SU-01 to SU-05: the three modes of the backend and the routes of the setup mode.
 */
final class SetupModesApiTest extends ApiTestCase
{
    private string $dir;
    private string $credentials;

    protected function setUp(): void
    {
        parent::setUp();
        $this->dir = sys_get_temp_dir() . '/ctps-setup-' . bin2hex(random_bytes(6));
        mkdir($this->dir, 0o700);
        $this->credentials = $this->dir . '/credentials.php';
    }

    protected function tearDown(): void
    {
        parent::tearDown();
        @chmod($this->credentials, 0o600);
        foreach (array_merge(glob($this->dir . '/logs/*') ?: [], glob($this->dir . '/*') ?: []) as $file) {
            @unlink($file);
        }
        @rmdir($this->dir . '/logs');
        @rmdir($this->dir);
    }

    /** @param \ArrayObject<int, string>|null $installs */
    private function stub(?\Throwable $installThrows = null, ?\ArrayObject $installs = null): Installer
    {
        $installs ??= new \ArrayObject();

        return new class ($installThrows, $installs) implements Installer {
            /** @param \ArrayObject<int, string> $installs */
            public function __construct(private readonly ?\Throwable $throws, private readonly \ArrayObject $installs) {}

            public function precheck(): SetupReport
            {
                return new SetupReport('1.2.3', [['name' => 'Cache folder', 'status' => 'ok', 'message' => 'fine']]);
            }

            public function install(string $origin, SetupValues $values, string $clientIp): SetupReport
            {
                $this->installs[] = $origin;
                if ($this->throws !== null) {
                    throw $this->throws;
                }

                return new SetupReport('1.2.3', [['name' => 'OAuth client', 'status' => 'ok', 'message' => 'fine']], $origin, $values->oauthClientId);
            }
        };
    }

    /** @return App<null> */
    private function bootstrap(): App
    {
        $previous = ini_set('error_log', '/dev/null');
        try {
            return Kernel::bootstrap($this->credentials, $this->dir, $this->dir . '/logs/app.log', $this->dir . '/tuning.php');
        } finally {
            ini_set('error_log', (string) $previous);
        }
    }

    /** @return App<null> */
    private function setupApp(?Installer $installer = null): App
    {
        return Kernel::setup($this->credentials, $this->dir, $this->dir . '/logs/app.log', $installer ?? $this->stub(), '1.2.3');
    }

    /** @return App<null> */
    private function configuredApp(): App
    {
        file_put_contents($this->credentials, '<?php return ' . var_export([
            'CT_API_URL' => self::ORIGIN . '/api',
            'CT_API_TOKEN' => 'service-token-value',
            'CORS' => [self::ORIGIN],
            'OAUTH_CLIENT_ID' => 'client-id-value',
            'OAUTH_CLIENT_SECRET' => 'client-secret-value',
            'JWT_SECRET' => 'jwt-secret-value-with-at-least-32-bytes',
        ], true) . ';');

        return $this->bootstrap();
    }

    /**
     * @param App<null> $app
     * @param array<string, string> $headers
     */
    private function call(App $app, string $method, string $path, ?string $body = null, array $headers = []): ResponseInterface
    {
        $request = (new ServerRequestFactory())->createServerRequest($method, 'https://backend.example.org' . $path, ['HTTPS' => 'on', 'REMOTE_ADDR' => '203.0.113.7']);
        foreach ($headers as $name => $value) {
            $request = $request->withHeader($name, $value);
        }
        if ($body !== null) {
            $request = $request->withHeader('Content-Type', 'application/json')->withBody((new StreamFactory())->createStream($body));
        }
        $previous = ini_set('error_log', '/dev/null');
        try {
            return $app->handle($request);
        } finally {
            ini_set('error_log', (string) $previous);
        }
    }

    /** @return array<string, mixed> */
    private function body(ResponseInterface $response): array
    {
        return $this->json($response);
    }

    public function testMissingCredentialsGivesSetupMode(): void
    {
        $response = $this->call($this->bootstrap(), 'GET', '/v1/setup');

        self::assertSame(200, $response->getStatusCode());
        $body = $this->body($response);
        self::assertSame('unconfigured', $body['state']);
        self::assertArrayHasKey('version', $body);
        self::assertArrayHasKey('tests', $body);
    }

    /** @return iterable<string, array{string, string}> */
    public static function otherRoutes(): iterable
    {
        yield 'GET entry' => ['GET', '/v1/entries/1'];
        yield 'POST token' => ['POST', '/v1/auth/token'];
        yield 'PUT setup' => ['PUT', '/v1/setup'];
        yield 'unknown' => ['GET', '/nothing'];
    }

    #[DataProvider('otherRoutes')]
    public function testOtherRoutesInSetupModeAre503(string $method, string $path): void
    {
        $response = $this->call($this->setupApp(), $method, $path);

        $this->assertProblem(ProblemType::NotConfigured, $response);
    }

    public function testUnreadableCredentialsIsMisconfiguredNotSetup(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            self::markTestSkipped('root can read everything.');
        }
        file_put_contents($this->credentials, '<?php return [];');
        chmod($this->credentials, 0o000);

        $response = $this->call($this->bootstrap(), 'GET', '/v1/setup');

        $this->assertProblem(ProblemType::Misconfigured, $response);
    }

    public function testBrokenCredentialsIsMisconfiguredNotSetup(): void
    {
        file_put_contents($this->credentials, '<?php return 42;');

        $response = $this->call($this->bootstrap(), 'GET', '/v1/setup');

        $this->assertProblem(ProblemType::Misconfigured, $response);
    }

    public function testSyntaxErrorCredentialsIsMisconfiguredNotSetup(): void
    {
        file_put_contents($this->credentials, '<?php return [');

        $response = $this->call($this->bootstrap(), 'GET', '/v1/setup');

        $body = $this->assertProblem(ProblemType::Misconfigured, $response);
        self::assertStringNotContainsString('unexpected', strtolower((string) $body['detail']), 'No parser output to the client.');
    }

    public function testConfiguredBackendAnswers409(): void
    {
        $app = $this->configuredApp();
        foreach (['GET', 'POST'] as $method) {
            $response = $this->call($app, $method, '/v1/setup', $method === 'POST' ? '{}' : null);

            $this->assertProblem(ProblemType::AlreadyConfigured, $response);
            self::assertStringNotContainsString('church.tools', (string) $response->getBody(), 'Nothing about the instance.');
        }
    }

    public function testPreflightOnSetupHasWildcardInAllModes(): void
    {
        file_put_contents($this->credentials, '<?php return 42;');
        $misconfigured = $this->bootstrap();
        $apps = ['setup' => $this->setupApp(), 'misconfigured' => $misconfigured];
        unlink($this->credentials);
        $apps['configured'] = $this->configuredApp();

        foreach ($apps as $mode => $app) {
            $response = $this->call($app, 'OPTIONS', '/v1/setup', null, ['Origin' => 'https://evil.example', 'Access-Control-Request-Method' => 'POST']);

            self::assertSame(204, $response->getStatusCode(), $mode);
            self::assertSame('*', $response->getHeaderLine('Access-Control-Allow-Origin'), $mode);
            self::assertSame('GET, POST, OPTIONS', $response->getHeaderLine('Access-Control-Allow-Methods'), $mode);
            self::assertSame('Content-Type', $response->getHeaderLine('Access-Control-Allow-Headers'), $mode);
            self::assertFalse($response->hasHeader('Access-Control-Allow-Credentials'), $mode);
        }
    }

    public function testSetupResponsesCarryWildcardInAllModes(): void
    {
        file_put_contents($this->credentials, '<?php return 42;');
        $apps = ['misconfigured' => $this->bootstrap(), 'setup' => $this->setupApp()];
        unlink($this->credentials);
        $apps['configured'] = $this->configuredApp();

        foreach ($apps as $mode => $app) {
            $response = $this->call($app, 'GET', '/v1/setup', null, ['Origin' => 'https://evil.example']);

            self::assertSame('*', $response->getHeaderLine('Access-Control-Allow-Origin'), $mode);
            self::assertFalse($response->hasHeader('Access-Control-Allow-Credentials'), $mode);
        }
    }

    public function testOtherPathsGetNoSetupCors(): void
    {
        $response = $this->call($this->configuredApp(), 'OPTIONS', '/v1/entries/1', null, ['Origin' => 'https://evil.example']);

        self::assertNotSame('*', $response->getHeaderLine('Access-Control-Allow-Origin'));
        self::assertFalse($response->hasHeader('Access-Control-Allow-Origin'));
    }

    /** @return iterable<string, array{string}> */
    public static function missingFields(): iterable
    {
        foreach (['serviceLogin', 'servicePassword', 'oauthClientId', 'oauthClientSecret'] as $field) {
            yield "$field missing" => [$field];
        }
    }

    #[DataProvider('missingFields')]
    public function testPostWithoutAFieldIs400NamingIt(string $field): void
    {
        $values = ['serviceLogin' => 'svc', 'servicePassword' => 'pw-VALUE', 'oauthClientId' => 'id', 'oauthClientSecret' => 'secret'];
        unset($values[$field]);
        $installs = new \ArrayObject();

        $response = $this->call($this->setupApp($this->stub(null, $installs)), 'POST', '/v1/setup', json_encode($values, JSON_THROW_ON_ERROR), ['Origin' => self::ORIGIN]);

        $body = $this->assertProblem(ProblemType::InvalidBody, $response);
        self::assertStringContainsString($field, (string) $body['detail']);
        self::assertCount(0, $installs);
    }

    public function testPostWithEmptyFieldIs400(): void
    {
        $body = json_encode(['serviceLogin' => 'svc', 'servicePassword' => '', 'oauthClientId' => 'id', 'oauthClientSecret' => 's'], JSON_THROW_ON_ERROR);

        $response = $this->call($this->setupApp(), 'POST', '/v1/setup', $body, ['Origin' => self::ORIGIN]);

        $this->assertProblem(ProblemType::InvalidBody, $response);
        self::assertStringContainsString('servicePassword', (string) $this->body($response)['detail']);
    }

    public function testPostSuccessAnswers201WithoutCleanupTokenWhenNoneIsReported(): void
    {
        $body = json_encode(['serviceLogin' => 'svc', 'servicePassword' => 'pw', 'oauthClientId' => 'id-1', 'oauthClientSecret' => 's'], JSON_THROW_ON_ERROR);

        $response = $this->call($this->setupApp(), 'POST', '/v1/setup', $body, ['Origin' => self::ORIGIN]);

        self::assertSame(201, $response->getStatusCode());
        $answer = $this->body($response);
        self::assertSame(self::ORIGIN, $answer['instanceUrl']);
        self::assertSame('id-1', $answer['oauthClientId']);
        self::assertSame('1.2.3', $answer['version']);
        self::assertArrayHasKey('tests', $answer);
        self::assertArrayNotHasKey('cleanupToken', $answer);
    }

    public function testPostPassesCleanupTokenThroughOnlyWhenReported(): void
    {
        $installer = new class implements Installer {
            public function precheck(): SetupReport
            {
                return new SetupReport('1', []);
            }

            public function install(string $origin, SetupValues $values, string $clientIp): SetupReport
            {
                return new SetupReport('1', [], $origin, $values->oauthClientId, 'TOKEN-ONCE');
            }
        };
        $body = json_encode(['serviceLogin' => 'svc', 'servicePassword' => 'pw', 'oauthClientId' => 'id', 'oauthClientSecret' => 's'], JSON_THROW_ON_ERROR);

        $answer = $this->body($this->call($this->setupApp($installer), 'POST', '/v1/setup', $body, ['Origin' => self::ORIGIN]));

        self::assertSame('TOKEN-ONCE', $answer['cleanupToken']);
    }

    public function testCheckFailureIs422WithTests(): void
    {
        $report = new SetupReport('1.2.3', [['name' => 'Service user login', 'status' => 'fail', 'message' => 'no']]);
        $body = json_encode(['serviceLogin' => 'svc', 'servicePassword' => 'pw', 'oauthClientId' => 'id', 'oauthClientSecret' => 's'], JSON_THROW_ON_ERROR);

        $response = $this->call($this->setupApp($this->stub(new SetupCheckFailedException($report))), 'POST', '/v1/setup', $body, ['Origin' => self::ORIGIN]);

        $answer = $this->assertProblem(ProblemType::SetupCheckFailed, $response);
        self::assertSame('Service user login', $answer['tests'][0]['name']);
        self::assertSame('*', $response->getHeaderLine('Access-Control-Allow-Origin'));
    }

    public function testSecretsAreRedactedInDebugOutput(): void
    {
        $values = new SetupValues('svc', 'PW-SECRET', 'id', 'CLIENT-SECRET');
        $report = new SetupReport('1', [], null, null, 'TOKEN-SECRET');

        $dump = print_r($values, true) . print_r($report, true);
        ob_start();
        var_dump($values, $report);
        $dump .= (string) ob_get_clean();

        foreach (['PW-SECRET', 'CLIENT-SECRET', 'TOKEN-SECRET'] as $secret) {
            self::assertStringNotContainsString($secret, $dump);
        }
    }
}
