<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Sandbox;

use CtPassStore\Tests\Sandbox\SandboxApp;
use CtPassStore\Tests\Support\RecordingChurchToolsClient;
use Firebase\JWT\JWT;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\ResponseInterface;
use Slim\Psr7\Factory\ServerRequestFactory;

/**
 * SandboxApp::create(), the app tests/Sandbox/router.php runs, in-process: the kernel must get the ChurchTools client
 * wrapped in SandboxChurchTools, so a machine client that exists only in CPS_SANDBOX_MACHINE_CLIENTS is accepted.
 * (RouterTest covers the router around it on PHP's built-in server.)
 *
 * The sandbox folder is a temporary one with a credentials.php of fixed dummy values, so no environment variable of
 * the test process is changed; router.php passes its own folder, whose credentials.php reads them from getenv().
 */
final class SandboxAppTest extends TestCase
{
    private const BACKEND_URL = 'https://backend.invalid/ctpassstore';
    private const CLIENT_ID = 'ct-radius-test';
    private const SETTINGS_CATEGORY = 10;
    private const PERSON = 10;

    private string $dir;

    private RecordingChurchToolsClient $inner;

    private string $secretKey;

    protected function setUp(): void
    {
        $this->dir = sys_get_temp_dir() . '/cps-sandbox-app-test-' . bin2hex(random_bytes(6));
        foreach (['', '/cache', '/logs'] as $sub) {
            mkdir($this->dir . $sub, 0o700);
        }
        // Dummy values: `.invalid` never resolves, so a client built from them can't reach anything.
        file_put_contents($this->dir . '/credentials.php', '<?php return ' . var_export([
            'CT_API_URL' => 'https://ct.invalid/api',
            'CT_API_TOKEN' => 'dummy-service-token',
            'CORS' => ['https://ct.invalid'],
            'OAUTH_CLIENT_ID' => 'dummy-client',
            'OAUTH_CLIENT_SECRET' => 'dummy-secret',
            'JWT_SECRET' => str_repeat('x', 64),
        ], true) . ';');

        $this->inner = new RecordingChurchToolsClient();
        // The instance's settings; its access category has no value (no machine client, as on the test instance).
        $this->inner->values[self::SETTINGS_CATEGORY] = [['id' => 1, 'dataCategoryId' => self::SETTINGS_CATEGORY, 'value' => json_encode([
            'requirePasswordForPasswordChange' => false,
            'allowCustomPassword' => true,
            'passwordLength' => 12,
            'backendUrl' => self::BACKEND_URL,
        ], JSON_THROW_ON_ERROR)]];
        $this->secretKey = sodium_crypto_sign_secretkey(sodium_crypto_sign_keypair());
    }

    protected function tearDown(): void
    {
        $iterator = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($this->dir, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::CHILD_FIRST);
        foreach ($iterator as $file) {
            if ($file instanceof \SplFileInfo) {
                $file->isDir() ? rmdir($file->getPathname()) : unlink($file->getPathname());
            }
        }
        rmdir($this->dir);
    }

    public function testAMachineClientOnlyInTheOverrideIsAccepted(): void
    {
        $token = $this->machineToken();
        $env = [...$this->env(), 'CPS_SANDBOX_MACHINE_CLIENTS' => json_encode([[
            'id' => self::CLIENT_ID,
            'name' => 'ct-radius contract test',
            'publicKeys' => [base64_encode(sodium_crypto_sign_publickey_from_secretkey($this->secretKey))],
            'permissions' => ['entries:read'],
            'createdAt' => '2026-11-15',
        ]], JSON_THROW_ON_ERROR)];

        $response = $this->get($env, $token);

        // Authorized: the person has no entry (the recording client answers "archived"), which is a 404, not 401/403.
        self::assertSame(404, $response->getStatusCode(), (string) $response->getBody());
        // The request went to the inner client (not to a client the kernel built itself) ...
        self::assertContains('status:' . self::PERSON, $this->inner->calls);
        // ... the made-up access category never reached it as a read (`values:<module>:<category>`) ...
        foreach ($this->inner->calls as $call) {
            self::assertDoesNotMatchRegularExpression('/^values:\d+:-1\b/', $call);
        }
        // ... and a GET writes nothing at all (writes are recorded as `create:`, `update:` and `delete:`).
        foreach ($this->inner->calls as $call) {
            self::assertDoesNotMatchRegularExpression('/^(create|update|delete):/', $call);
        }
        $this->assertLogWithoutToken($token);
    }

    public function testTheSameTokenWithoutTheOverrideIsRefused(): void
    {
        $token = $this->machineToken();

        $response = $this->get($this->env(), $token);

        self::assertSame(401, $response->getStatusCode(), (string) $response->getBody());
        $this->assertLogWithoutToken($token);
    }

    public function testWithoutACacheFolderItIsRefusedByName(): void
    {
        foreach ([[], ['CPS_SANDBOX_CACHE_DIR' => '']] as $env) {
            try {
                SandboxApp::create($this->dir, $env, $this->inner);
                self::fail('a missing cache folder must be refused');
            } catch (\InvalidArgumentException $e) {
                self::assertSame('CPS_SANDBOX_CACHE_DIR must be set.', $e->getMessage());
            }
        }
    }

    /** @return array<string, string> */
    private function env(): array
    {
        return ['CPS_SANDBOX_CACHE_DIR' => $this->dir . '/cache'];
    }

    private function machineToken(): string
    {
        $now = time();

        return JWT::encode([
            'iss' => self::CLIENT_ID,
            'sub' => self::CLIENT_ID,
            'aud' => self::BACKEND_URL,
            'iat' => $now,
            'exp' => $now + 60,
            'jti' => bin2hex(random_bytes(16)),
        ], base64_encode($this->secretKey), 'EdDSA', self::CLIENT_ID);
    }

    /** @param array<string, string|false> $env as `getenv()` gives them */
    private function get(array $env, string $token): ResponseInterface
    {
        $request = (new ServerRequestFactory())
            ->createServerRequest('GET', 'https://backend.invalid/v1/entries/' . self::PERSON, ['REMOTE_ADDR' => '203.0.113.7', 'HTTPS' => 'on'])
            ->withHeader('Authorization', 'Bearer ' . $token);

        return SandboxApp::create($this->dir, $env, $this->inner)->handle($request);
    }

    /**
     * The request wrote the app log next to the cache folder (logs/app.log, rotated daily as app-YYYY-MM-DD.log), and
     * the token isn't in it.
     */
    private function assertLogWithoutToken(string $token): void
    {
        $logs = glob($this->dir . '/logs/app*.log') ?: [];
        self::assertCount(1, $logs, 'the request must write the app log');
        self::assertStringNotContainsString($token, (string) file_get_contents($logs[0]));
        self::assertStringNotContainsString(explode('.', $token)[2], (string) file_get_contents($logs[0]), 'not even the signature');
    }
}
