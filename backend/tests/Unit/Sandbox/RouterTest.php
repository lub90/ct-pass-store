<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Sandbox;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * tests/Sandbox/router.php on PHP's built-in server with a dummy configuration: no ChurchTools, no network. (The
 * override class itself is tested in SandboxChurchToolsTest.) Ported from the extension's former
 * sandbox-overrides.unit.test.ts, plus the cases of the router's move onto Kernel::bootstrap().
 */
final class RouterTest extends TestCase
{
    private const KEY = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
    private const DUMMY_TOKEN = 'dummy-token-7f3a91c2';
    private const READY_SECONDS = 20;

    /** @var list<string> */
    private array $dirs = [];

    protected function tearDown(): void
    {
        foreach ($this->dirs as $dir) {
            self::removeTree($dir);
        }
        $this->dirs = [];
    }

    /** @return array<string, string> */
    private static function settings(): array
    {
        return ['CPS_SANDBOX_SETTINGS' => '{"allowCustomPassword":false}', 'CPS_SANDBOX_SETTINGS_CATEGORY_ID' => '10', 'CPS_SANDBOX_ADMIN_GROUP_ID' => '7'];
    }

    /** @return array<string, string> */
    private static function machineClients(mixed $list): array
    {
        return ['CPS_SANDBOX_MACHINE_CLIENTS' => json_encode($list, JSON_THROW_ON_ERROR)];
    }

    /** @return array<string, mixed> */
    private static function client(string $id, string $key = self::KEY): array
    {
        return ['id' => $id, 'name' => 'ct-radius contract test', 'publicKeys' => [$key], 'permissions' => ['entries:read'], 'createdAt' => '2026-11-15'];
    }

    /** @return iterable<string, array{array<string, string>, int, string}> */
    public static function normalModeCases(): iterable
    {
        $settings = self::settings();

        yield 'no override: the real client, unknown route is 404' => [[], 404, ''];
        yield 'well-formed settings override' => [$settings, 404, ''];
        yield 'malformed settings (passwordLength)' => [[...$settings, 'CPS_SANDBOX_SETTINGS' => '{"passwordLength":64}'], 500, 'CPS_SANDBOX_SETTINGS'];
        yield 'malformed admin group (0)' => [[...$settings, 'CPS_SANDBOX_ADMIN_GROUP_ID' => '0'], 500, 'CPS_SANDBOX_ADMIN_GROUP_ID'];
        yield 'machine clients with one bad entry still start' => [self::machineClients([self::client('ct-radius-test'), self::client('bad-key', 'not-a-key')]), 404, ''];
        yield 'machine clients as {} are refused' => [['CPS_SANDBOX_MACHINE_CLIENTS' => '{}'], 500, 'CPS_SANDBOX_MACHINE_CLIENTS'];
        // Valid overrides with a broken configuration: the kernel's own misconfigured answer, not a PHP fatal.
        yield 'empty ChurchTools URL is the kernel\'s misconfigured 500' => [['CPS_SANDBOX_CT_API_URL' => ''], 500, 'CT_API_URL'];
        yield 'empty token is refused before the kernel starts' => [['CPS_SANDBOX_CT_API_TOKEN' => ''], 500, 'credential'];
        // The override is parsed (and refused) before the kernel looks at the empty URL, so the log names the override.
        yield 'empty URL with a malformed override: the override is refused first' => [['CPS_SANDBOX_CT_API_URL' => '', 'CPS_SANDBOX_MACHINE_CLIENTS' => '{}'], 500, 'CPS_SANDBOX_MACHINE_CLIENTS'];
    }

    /**
     * @param array<string, string> $extraEnv
     */
    #[DataProvider('normalModeCases')]
    public function testNormalMode(array $extraEnv, int $status, string $stderrContains): void
    {
        $dir = $this->tempDir();
        $env = [
            'PATH' => (string) getenv('PATH'),
            'CPS_SANDBOX_CACHE_DIR' => $dir . '/cache',
            // Dummy values: `.invalid` never resolves, and an unknown route never reaches ChurchTools.
            'CPS_SANDBOX_CT_API_URL' => 'https://ct.invalid/api',
            'CPS_SANDBOX_CT_API_TOKEN' => self::DUMMY_TOKEN,
            'CPS_SANDBOX_CORS_ORIGIN' => 'https://ct.invalid',
            'CPS_SANDBOX_OAUTH_CLIENT_ID' => 'dummy-client',
            'CPS_SANDBOX_OAUTH_CLIENT_SECRET' => 'dummy-secret',
            'CPS_SANDBOX_JWT_SECRET' => str_repeat('x', 64),
            ...$extraEnv,
        ];

        [$actual, $stderr] = $this->routerStatus($env);

        self::assertSame($status, $actual, $stderr);
        if ($stderrContains !== '') {
            // The developer sees which variable is at fault (the message names it, never its value).
            self::assertStringContainsString($stderrContains, $stderr);
        }
        self::assertStringNotContainsString(self::DUMMY_TOKEN, $stderr, 'the token must never reach the log');
        $appLog = $dir . '/logs/app.log';
        if (is_file($appLog)) {
            self::assertStringNotContainsString(self::DUMMY_TOKEN, (string) file_get_contents($appLog), 'the token must never reach the app log');
        }
    }

    public function testSetupModeAnswersWithoutCredentialsFile(): void
    {
        $dir = $this->tempDir();
        $env = ['PATH' => (string) getenv('PATH'), 'CPS_SANDBOX_CACHE_DIR' => $dir . '/cache', 'CPS_SANDBOX_SETUP_MODE' => '1', 'CPS_SANDBOX_CONFIG_DIR' => $dir . '/config'];

        [$unknown] = $this->routerStatus($env);
        [$setup] = $this->routerStatus($env, '/v1/setup');
        // Without its config folder named, the sandbox doesn't start.
        [$noConfig] = $this->routerStatus([...$env, 'CPS_SANDBOX_CONFIG_DIR' => '']);

        self::assertSame(503, $unknown);
        self::assertSame(200, $setup);
        self::assertSame(500, $noConfig);
    }

    private function tempDir(): string
    {
        $dir = sys_get_temp_dir() . '/cps-router-test-' . bin2hex(random_bytes(6));
        foreach (['', '/cache', '/logs', '/config'] as $sub) {
            mkdir($dir . $sub, 0o700);
        }
        $this->dirs[] = $dir;

        return $dir;
    }

    /**
     * Starts the router on port 0 (a free port the system picks, named in the server's start line, so no other
     * process can take it between choosing and binding), asks for `$path` and stops the server.
     *
     * @param array<string, string> $env the complete environment of the server process
     * @return array{int, string} the status and everything the server wrote to stderr
     */
    private function routerStatus(array $env, string $path = '/v1/no-such-route'): array
    {
        $root = dirname(__DIR__, 3);
        $errors = (string) tempnam(sys_get_temp_dir(), 'cps-router-stderr-');
        $process = proc_open(
            [PHP_BINARY, '-S', '127.0.0.1:0', $root . '/tests/Sandbox/router.php'],
            [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', $errors, 'w']],
            $pipes,
            $root . '/public',
            $env,
        );
        self::assertIsResource($process);
        try {
            $deadline = microtime(true) + self::READY_SECONDS;
            $port = null;
            while ($port === null) {
                if (preg_match('~Development Server \(http://127\.0\.0\.1:(\d+)\) started~', (string) file_get_contents($errors), $m) === 1) {
                    $port = (int) $m[1];
                } elseif (microtime(true) > $deadline || !proc_get_status($process)['running']) {
                    self::fail('the router did not start: ' . file_get_contents($errors));
                } else {
                    usleep(50_000);
                }
            }
            $context = stream_context_create(['http' => ['ignore_errors' => true, 'timeout' => self::READY_SECONDS]]);
            do {
                $body = @file_get_contents('http://127.0.0.1:' . $port . $path, false, $context);
                if ($body === false) {
                    self::assertLessThan($deadline, microtime(true), 'the router did not answer');
                    usleep(100_000);
                }
            } while ($body === false);
            /** @var list<string> $http_response_header set by file_get_contents() */
            $headers = $http_response_header;
            self::assertSame(1, preg_match('~^HTTP/\S+ (\d{3})~', $headers[0] ?? '', $status));

            return [(int) $status[1], (string) file_get_contents($errors)];
        } finally {
            proc_terminate($process, 9);
            proc_close($process);
            unlink($errors);
        }
    }

    private static function removeTree(string $dir): void
    {
        foreach (new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::CHILD_FIRST) as $file) {
            if ($file instanceof \SplFileInfo) {
                $file->isDir() && !$file->isLink() ? rmdir($file->getPathname()) : unlink($file->getPathname());
            }
        }
        rmdir($dir);
    }
}
