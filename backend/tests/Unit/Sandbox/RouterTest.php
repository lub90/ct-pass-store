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

    /**
     * Per case: the extra environment, the status, a text the stderr must contain, and who answered: true when the
     * kernel ran (it writes the app log), false when the router refused the start itself (500, no body, no app log).
     *
     * @return iterable<string, array{array<string, string>, int, string, bool}>
     */
    public static function normalModeCases(): iterable
    {
        $settings = self::settings();

        yield 'no override: the real client, unknown route is 404' => [[], 404, '', true];
        yield 'well-formed settings override' => [$settings, 404, '', true];
        yield 'malformed settings (passwordLength)' => [[...$settings, 'CPS_SANDBOX_SETTINGS' => '{"passwordLength":64}'], 500, 'CPS_SANDBOX_SETTINGS', false];
        yield 'malformed admin group (0)' => [[...$settings, 'CPS_SANDBOX_ADMIN_GROUP_ID' => '0'], 500, 'CPS_SANDBOX_ADMIN_GROUP_ID', false];
        yield 'machine clients with one bad entry still start' => [self::machineClients([self::client('ct-radius-test'), self::client('bad-key', 'not-a-key')]), 404, '', true];
        yield 'machine clients as {} are refused' => [['CPS_SANDBOX_MACHINE_CLIENTS' => '{}'], 500, 'CPS_SANDBOX_MACHINE_CLIENTS', false];
        // Valid overrides with a broken configuration: the kernel's own misconfigured answer, not a PHP fatal.
        yield 'empty ChurchTools URL is the kernel\'s misconfigured 500' => [['CPS_SANDBOX_CT_API_URL' => ''], 500, 'CT_API_URL', true];
        yield 'empty token is refused before the kernel starts' => [['CPS_SANDBOX_CT_API_TOKEN' => ''], 500, 'credential', false];
        // The override is parsed (and refused) before the kernel looks at the empty URL, so the log names the override.
        yield 'empty URL with a malformed override: the override is refused first' => [['CPS_SANDBOX_CT_API_URL' => '', 'CPS_SANDBOX_MACHINE_CLIENTS' => '{}'], 500, 'CPS_SANDBOX_MACHINE_CLIENTS', false];
    }

    /** @return array<string, string> a working dummy configuration */
    private static function normalEnv(string $dir): array
    {
        return [
            'PATH' => (string) getenv('PATH'),
            'CPS_SANDBOX_CACHE_DIR' => $dir . '/cache',
            // Dummy values: `.invalid` never resolves, and an unknown route never reaches ChurchTools.
            'CPS_SANDBOX_CT_API_URL' => 'https://ct.invalid/api',
            'CPS_SANDBOX_CT_API_TOKEN' => self::DUMMY_TOKEN,
            'CPS_SANDBOX_OAUTH_CLIENT_ID' => 'dummy-client',
            'CPS_SANDBOX_OAUTH_CLIENT_SECRET' => 'dummy-secret',
            'CPS_SANDBOX_JWT_SECRET' => str_repeat('x', 64),
        ];
    }

    /**
     * @param array<string, string> $extraEnv
     */
    #[DataProvider('normalModeCases')]
    public function testNormalMode(array $extraEnv, int $status, string $stderrContains, bool $kernelAnswered): void
    {
        $dir = $this->tempDir();

        [$actual, $stderr, $body] = $this->routerAnswer([...self::normalEnv($dir), ...$extraEnv]);

        self::assertSame($status, $actual, $stderr);
        if ($stderrContains !== '') {
            // The developer sees which variable is at fault (the message names it, never its value).
            self::assertStringContainsString($stderrContains, $stderr);
        }
        self::assertStringNotContainsString(self::DUMMY_TOKEN, $stderr, 'the token must never reach the log');
        self::assertStringNotContainsString(self::DUMMY_TOKEN, $body, 'the token must never reach the answer');
        self::assertSame(0, preg_match('/PHP (Warning|Deprecated|Notice|Fatal)/', $stderr), 'PHP complained: ' . $stderr);
        if (!$kernelAnswered) {
            self::assertSame('', $body, 'a refusal of the router itself has no body');
        }
        // An unknown route writes no app log (the next test makes one that does); whatever is there has no token.
        foreach (glob($dir . '/logs/app*.log') ?: [] as $log) {
            self::assertStringNotContainsString(self::DUMMY_TOKEN, (string) file_get_contents($log), 'the token must never reach the app log');
        }
    }

    /**
     * An unknown route writes no app log, so the token check above would look at nothing. A request with a bearer token
     * that is no valid login token does: the kernel answers 401 and logs, and the service token stays out of the log.
     * (The dummy service token is sent as the bearer token, the worst case for a log line that echoes its input.)
     */
    public function testTheAppLogOfARefusedRequestHasNoToken(): void
    {
        $dir = $this->tempDir();

        [$status, $stderr, $body] = $this->routerAnswer(self::normalEnv($dir), '/v1/entries/1', 'Bearer ' . self::DUMMY_TOKEN);

        self::assertSame(401, $status, $stderr);
        // Not `missing-token`: the header has reached the kernel.
        self::assertStringContainsString('#invalid-token', $body);
        self::assertStringNotContainsString(self::DUMMY_TOKEN, $body . $stderr);
        $logs = glob($dir . '/logs/app*.log') ?: [];
        self::assertCount(1, $logs, 'the refused request must write the app log');
        self::assertStringNotContainsString(self::DUMMY_TOKEN, (string) file_get_contents($logs[0]));
    }

    /** @return iterable<string, array{string}> */
    public static function malformedHosts(): iterable
    {
        yield 'user info' => ['a@b'];
        yield 'space' => ['a b'];
        yield 'stray bracket' => ['x[y'];
        yield 'port out of range' => ['ct.invalid:99999'];
    }

    /**
     * The backend never uses the client's `Host`, so a malformed one changes nothing: the usual Problem Details with the
     * security headers, not a PHP fatal error while Slim builds the request.
     */
    #[DataProvider('malformedHosts')]
    public function testAMalformedHostGetsTheUsualAnswer(string $host): void
    {
        [$status, $stderr, $body, $headers] = $this->routerAnswer(self::normalEnv($this->tempDir()), '/v1/entries/1', host: $host);

        self::assertSame(401, $status, $stderr);
        self::assertStringContainsString('#missing-token', $body);
        self::assertContains('Content-Type: application/problem+json', $headers);
        self::assertContains('Cache-Control: no-store', $headers);
        self::assertContains('X-Content-Type-Options: nosniff', $headers);
        self::assertSame(0, preg_match('/PHP (Warning|Deprecated|Notice|Fatal)/', $stderr), 'PHP complained: ' . $stderr);
    }

    public function testTheSandboxAllowsTheOriginOfItsChurchToolsUrl(): void
    {
        $dir = $this->tempDir();

        [$status, $stderr, , $headers] = $this->routerAnswer(self::normalEnv($dir), '/v1/no-such-route', '', null, 'https://ct.invalid');

        self::assertSame(404, $status, $stderr);
        self::assertContains('Access-Control-Allow-Origin: https://ct.invalid', $headers);
    }

    public function testWithoutACacheFolderTheRouterAnswers500WithoutABody(): void
    {
        $dir = $this->tempDir();
        $env = self::normalEnv($dir);
        unset($env['CPS_SANDBOX_CACHE_DIR']);
        $empty = [...$env, 'CPS_SANDBOX_CACHE_DIR' => ''];

        foreach ([$env, $empty] as $variant) {
            [$status, $stderr, $body] = $this->routerAnswer($variant);

            self::assertSame(500, $status, $stderr);
            self::assertSame('', $body);
            self::assertStringContainsString('CPS_SANDBOX_CACHE_DIR', $stderr);
            self::assertSame(0, preg_match('/PHP (Warning|Deprecated|Notice|Fatal)/', $stderr), 'PHP complained: ' . $stderr);
        }
        self::assertSame([], glob($dir . '/logs/app*.log') ?: []);
    }

    public function testNormalModeRunsThroughSandboxApp(): void
    {
        // The router must not start the kernel by itself: the overrides live in SandboxApp (tested in SandboxAppTest).
        // Comment lines are left out: they name the kernel too.
        $lines = file(dirname(__DIR__, 2) . '/Sandbox/router.php', FILE_IGNORE_NEW_LINES);
        self::assertIsArray($lines);
        $source = implode("\n", array_filter($lines, static fn(string $line): bool => !str_starts_with(ltrim($line), '//')));

        self::assertStringContainsString('SandboxApp::create(', $source);
        self::assertStringContainsString('$app->run(CtPassStore\Http\IncomingRequest::fromGlobals());', $source);
        // The kernel is started once, directly only in setup mode: after the setup-mode check, before the normal path.
        self::assertSame(1, substr_count($source, 'Kernel::bootstrap('));
        $setupCheck = strpos($source, 'CPS_SANDBOX_SETUP_MODE');
        $bootstrap = strpos($source, 'Kernel::bootstrap(');
        $create = strpos($source, 'SandboxApp::create(');
        self::assertIsInt($setupCheck);
        self::assertIsInt($bootstrap);
        self::assertIsInt($create);
        self::assertGreaterThan($setupCheck, $bootstrap);
        self::assertLessThan($create, $bootstrap);
    }

    /** @return array<string, array{array<string, string>}> */
    public static function setupModeEnvs(): array
    {
        return [
            'plain' => [[]],
            // Setup mode has no ChurchTools override: a malformed one is not even looked at.
            'with a malformed machine clients variable' => [['CPS_SANDBOX_MACHINE_CLIENTS' => '{}']],
        ];
    }

    /**
     * @param array<string, string> $extraEnv
     */
    #[DataProvider('setupModeEnvs')]
    public function testSetupModeAnswersWithoutCredentialsFile(array $extraEnv): void
    {
        $dir = $this->tempDir();
        $env = ['PATH' => (string) getenv('PATH'), 'CPS_SANDBOX_CACHE_DIR' => $dir . '/cache', 'CPS_SANDBOX_SETUP_MODE' => '1', 'CPS_SANDBOX_CONFIG_DIR' => $dir . '/config', ...$extraEnv];

        [$unknown, $unknownErrors] = $this->routerAnswer($env);
        [$setup, $setupErrors] = $this->routerAnswer($env, '/v1/setup');

        self::assertSame(503, $unknown, $unknownErrors);
        self::assertSame(200, $setup, $setupErrors);
        [$badHost, $badHostErrors] = $this->routerAnswer($env, '/v1/setup', host: 'a@b');
        self::assertSame(200, $badHost, $badHostErrors);
        self::assertSame(0, preg_match('/PHP (Warning|Deprecated|Notice|Fatal)/', $unknownErrors . $setupErrors), 'PHP complained');
    }

    public function testSetupModeWithoutItsConfigFolderDoesNotStart(): void
    {
        $dir = $this->tempDir();
        $env = ['PATH' => (string) getenv('PATH'), 'CPS_SANDBOX_CACHE_DIR' => $dir . '/cache', 'CPS_SANDBOX_SETUP_MODE' => '1', 'CPS_SANDBOX_CONFIG_DIR' => ''];

        [$status, $stderr, $body] = $this->routerAnswer($env);

        self::assertSame(500, $status, $stderr);
        self::assertSame('', $body);
        self::assertStringContainsString('CPS_SANDBOX_CONFIG_DIR', $stderr);
        self::assertSame(0, preg_match('/PHP (Warning|Deprecated|Notice|Fatal)/', $stderr), 'PHP complained: ' . $stderr);
    }

    public function testTheNoDevFixtureHasNoDevAutoloadFiles(): void
    {
        $backend = $this->noDevBackend();

        $files = (static fn(): mixed => require $backend . '/vendor/composer/autoload_files.php')();

        self::assertIsArray($files);
        self::assertNotSame([], $files);
        foreach ($files as $file) {
            self::assertIsString($file);
            self::assertStringNotContainsString('/phpunit/', $file);
            self::assertStringNotContainsString('/phpstan/', $file);
        }
    }

    public function testRouterStartsOnANoDevInstall(): void
    {
        $backend = $this->noDevBackend();
        $dir = $this->tempDir();

        [$status, $stderr] = $this->routerAnswer(self::normalEnv($dir), '/v1/no-such-route', '', $backend . '/tests/Sandbox/router.php');

        self::assertSame(404, $status, $stderr);
        self::assertSame(0, preg_match('/Class|not found|Fatal/', $stderr), 'the router failed: ' . $stderr);
    }

    public function testTheSandboxAutoloaderLoadsOnlyItsOwnPrefix(): void
    {
        $backend = $this->noDevBackend();
        $code = 'require $argv[1] . "/vendor/autoload.php"; require $argv[1] . "/tests/Sandbox/autoload.php";'
            . 'echo json_encode([class_exists("CtPassStore\\Tests\\Sandbox\\SandboxApp"), class_exists("CtPassStore\\Tests\\Support\\RecordingChurchToolsClient")]);';
        $process = proc_open([PHP_BINARY, '-r', $code, $backend], [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        self::assertIsResource($process);
        $out = (string) stream_get_contents($pipes[1]);
        $err = (string) stream_get_contents($pipes[2]);
        proc_close($process);

        self::assertSame('[true,false]', $out, $err);
    }

    /**
     * A temp backend folder whose vendor autoloader is built with --no-dev: src and public linked, tests/Sandbox
     * copied (PHP's __DIR__ resolves symlinks, so a link would point the router back at the real tree), vendor/composer
     * copied (dump-autoload writes there), the packages themselves linked.
     */
    private function noDevBackend(): string
    {
        $real = dirname(__DIR__, 3);
        $dir = sys_get_temp_dir() . '/cps-nodev-test-' . bin2hex(random_bytes(6));
        $this->dirs[] = $dir;
        foreach (['', '/tests', '/tests/Sandbox', '/vendor', '/home'] as $sub) {
            mkdir($dir . $sub, 0o700);
        }
        foreach (['src', 'public'] as $link) {
            symlink($real . '/' . $link, $dir . '/' . $link);
        }
        foreach (glob($real . '/tests/Sandbox/*.php') ?: [] as $file) {
            copy($file, $dir . '/tests/Sandbox/' . basename($file));
        }
        foreach (['composer.json', 'composer.lock', 'vendor/autoload.php'] as $file) {
            copy($real . '/' . $file, $dir . '/' . $file);
        }
        mkdir($dir . '/vendor/composer', 0o700);
        foreach (glob($real . '/vendor/composer/*') ?: [] as $file) {
            is_file($file) ? copy($file, $dir . '/vendor/composer/' . basename($file)) : symlink($file, $dir . '/vendor/composer/' . basename($file));
        }
        foreach (scandir($real . '/vendor') ?: [] as $entry) {
            if (!in_array($entry, ['.', '..', 'autoload.php', 'composer'], true)) {
                symlink($real . '/vendor/' . $entry, $dir . '/vendor/' . $entry);
            }
        }

        $process = proc_open(
            ['composer', 'dump-autoload', '--no-dev', '--no-plugins', '--no-scripts', '--no-interaction'],
            [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
            $pipes,
            $dir,
            ['PATH' => (string) getenv('PATH'), 'HOME' => $dir . '/home', 'COMPOSER_HOME' => $dir . '/home'],
        );
        self::assertIsResource($process);
        $output = stream_get_contents($pipes[1]) . stream_get_contents($pipes[2]);
        self::assertSame(0, proc_close($process), 'composer dump-autoload failed: ' . $output);

        return $dir;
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
     * @param string $authorization the value of an Authorization header to send, '' for none
     * @param string|null $routerPath the router to start, null for the real one
     * @param string $origin the value of an Origin header to send, '' for none
     * @param string $host the value of the Host header to send, '' for the server's own address
     * @return array{int, string, string, list<string>} the status, everything the server wrote to stderr, the body and the response header lines
     */
    private function routerAnswer(array $env, string $path = '/v1/no-such-route', string $authorization = '', ?string $routerPath = null, string $origin = '', string $host = ''): array
    {
        $root = dirname(__DIR__, 3);
        $routerPath ??= $root . '/tests/Sandbox/router.php';
        $errors = (string) tempnam(sys_get_temp_dir(), 'cps-router-stderr-');
        $process = proc_open(
            [PHP_BINARY, '-S', '127.0.0.1:0', $routerPath],
            [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', $errors, 'w']],
            $pipes,
            dirname($routerPath, 3) . '/public',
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
            $context = stream_context_create(['http' => ['ignore_errors' => true, 'timeout' => self::READY_SECONDS, 'header' => implode("\r\n", array_filter([$authorization === '' ? '' : 'Authorization: ' . $authorization, $origin === '' ? '' : 'Origin: ' . $origin, $host === '' ? '' : 'Host: ' . $host]))]]);
            do {
                $stream = @fopen('http://127.0.0.1:' . $port . $path, 'r', false, $context);
                if ($stream === false) {
                    self::assertLessThan($deadline, microtime(true), 'the router did not answer');
                    usleep(100_000);
                }
            } while ($stream === false);
            // The status line is the first entry of the wrapper data (the response-header variable that file_get_contents() sets is deprecated in PHP 8.5).
            $meta = stream_get_meta_data($stream);
            $body = (string) stream_get_contents($stream);
            fclose($stream);
            $wrapperData = $meta['wrapper_data'] ?? [];
            self::assertIsArray($wrapperData);
            self::assertSame(1, preg_match('~^HTTP/\S+ (\d{3})~', (string) ($wrapperData[0] ?? ''), $status));

            return [(int) $status[1], (string) file_get_contents($errors), $body, array_values(array_map('strval', $wrapperData))];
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
