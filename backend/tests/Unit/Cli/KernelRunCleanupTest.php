<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Cli;

use CtPassStore\Infrastructure\Kv\KvSchema;
use CtPassStore\Kernel;
use CtPassStore\KernelSeams;
use CtPassStore\Tests\Support\FakeChurchToolsClient;
use CtPassStore\Tests\Support\FrozenClock;
use PHPUnit\Framework\TestCase;

/**
 * Catalog GP-20.
 */
final class KernelRunCleanupTest extends TestCase
{
    private string $folder;

    protected function setUp(): void
    {
        $this->folder = sys_get_temp_dir() . '/ctps-run-' . bin2hex(random_bytes(6));
        mkdir($this->folder . '/config', 0o700, true);
        file_put_contents($this->folder . '/config/credentials.php', "<?php\nreturn " . var_export([
            'CT_API_URL' => 'https://example.church.tools/api',
            'CT_API_TOKEN' => 'service-token',
            'OAUTH_CLIENT_ID' => 'client',
            'OAUTH_CLIENT_SECRET' => 'secret',
            'JWT_SECRET' => str_repeat('s', 40),
        ], true) . ";\n");
    }

    protected function tearDown(): void
    {
        $this->remove($this->folder);
    }

    private function remove(string $path): void
    {
        if (is_link($path) || is_file($path)) {
            unlink($path);

            return;
        }
        foreach (scandir($path) ?: [] as $name) {
            if ($name !== '.' && $name !== '..') {
                $this->remove($path . '/' . $name);
            }
        }
        rmdir($path);
    }

    public function testUnexpectedErrorExitsTwoAndLogsTheClassOnly(): void
    {
        $fake = new FakeChurchToolsClient();
        $fake->failNext('serviceUserGlobalPermissions', new \LogicException('secret-detail-with-a-name'));
        $out = fopen('php://memory', 'w+');
        $err = fopen('php://memory', 'w+');
        self::assertIsResource($out);
        self::assertIsResource($err);

        $exit = Kernel::runCleanup($this->folder . '/config/credentials.php', $this->folder . '/cache', $this->folder . '/logs/app.log', $this->folder . '/config/tuning.php', [], new KernelSeams($fake, null, null, $out, $err));

        self::assertSame(2, $exit);
        rewind($err);
        self::assertSame("Aborted with an unexpected error; see the log.\n", stream_get_contents($err));
        $log = '';
        foreach (glob($this->folder . '/logs/*.log') ?: [] as $file) {
            $log .= (string) file_get_contents($file);
        }
        self::assertStringContainsString('Cleanup aborted with an unexpected error: LogicException', $log);
        self::assertStringNotContainsString('secret-detail-with-a-name', $log);
    }

    public function testABrokenTuningFileExitsTwo(): void
    {
        file_put_contents($this->folder . '/config/tuning.php', "<?php return ['CLEANUP_COOLDOWN_SECONDS' => 60];");
        $fake = new FakeChurchToolsClient();
        $out = fopen('php://memory', 'w+');
        $err = fopen('php://memory', 'w+');
        self::assertIsResource($out);
        self::assertIsResource($err);

        $exit = Kernel::runCleanup($this->folder . '/config/credentials.php', $this->folder . '/cache', $this->folder . '/logs/app.log', $this->folder . '/config/tuning.php', [], new KernelSeams($fake, null, null, $out, $err));

        self::assertSame(2, $exit);
        rewind($err);
        self::assertSame("Configuration error: CLEANUP_COOLDOWN_SECONDS in config/tuning.php must be between 600 and 3600 (default 600).\n", stream_get_contents($err));
        self::assertSame([], $fake->calls());
    }

    public function testAParseErrorInTheTuningFileExitsTwo(): void
    {
        file_put_contents($this->folder . '/config/tuning.php', '<?php return [');
        $fake = new FakeChurchToolsClient();
        $out = fopen('php://memory', 'w+');
        $err = fopen('php://memory', 'w+');
        self::assertIsResource($out);
        self::assertIsResource($err);

        $previous = ini_set('error_log', '/dev/null');
        try {
            $exit = Kernel::runCleanup($this->folder . '/config/credentials.php', $this->folder . '/cache', $this->folder . '/logs/app.log', $this->folder . '/config/tuning.php', [], new KernelSeams($fake, null, null, $out, $err));
        } finally {
            ini_set('error_log', (string) $previous);
        }

        self::assertSame(2, $exit);
        rewind($err);
        $output = (string) stream_get_contents($err);
        self::assertSame("Configuration error: config/tuning.php can't be loaded (a syntax or runtime error in the file).\n", $output);
        self::assertStringNotContainsString('syntax error', $output);
        self::assertStringNotContainsString('unexpected', $output);
        self::assertSame([], $fake->calls());
    }

    public function testAValidTuningFileIsUsed(): void
    {
        file_put_contents($this->folder . '/config/tuning.php', "<?php return ['KV_IDS_CACHE_SECONDS' => 300];");
        $fake = new FakeChurchToolsClient();
        $fake->setServiceUserPermissions(['churchdb' => ['view' => true, 'view alldata' => [1], 'view archive' => true, 'view hidden persons' => true]]);
        $categories = $fake->addModule(KvSchema::EXTENSION_KEY, [KvSchema::PASSWORD_CATEGORY, KvSchema::SETTINGS_CATEGORY, KvSchema::ENCRYPTION_CATEGORY, KvSchema::ACCESS_CATEGORY]);
        $fake->seedValue($categories[KvSchema::SETTINGS_CATEGORY], json_encode([
            KvSchema::SETTING_REQUIRE_PRIMARY_PASSWORD => true,
            KvSchema::SETTING_ALLOW_CUSTOM_PASSWORD => false,
            KvSchema::SETTING_PASSWORD_LENGTH => 16,
            KvSchema::SETTING_BACKEND_URL => 'https://backend.example.org/ctpassstore',
        ], JSON_THROW_ON_ERROR));
        $clock = new FrozenClock();
        $run = function () use ($fake, $clock): int {
            $out = fopen('php://memory', 'w+');
            $err = fopen('php://memory', 'w+');
            self::assertIsResource($out);
            self::assertIsResource($err);

            return Kernel::runCleanup($this->folder . '/config/credentials.php', $this->folder . '/cache', $this->folder . '/logs/app.log', $this->folder . '/config/tuning.php', [], new KernelSeams($fake, null, $clock, $out, $err));
        };

        self::assertSame(0, $run());
        $lookups = $fake->countCalls(['getModuleByKey']);
        self::assertGreaterThan(0, $lookups);

        $clock->advance(299);
        self::assertSame(0, $run());
        self::assertSame($lookups, $fake->countCalls(['getModuleByKey']), 'Still the cached IDs.');

        $clock->advance(2);
        self::assertSame(0, $run());
        self::assertSame($lookups + 1, $fake->countCalls(['getModuleByKey']), 'The IDs were looked up again.');
    }

    public function testTheDryRunSummaryGoesToTheOutputStreamOfTheSeams(): void
    {
        $fake = new FakeChurchToolsClient();
        $fake->setServiceUserPermissions(['churchdb' => ['view' => true, 'view alldata' => [1], 'view archive' => true, 'view hidden persons' => true]]);
        $categories = $fake->addModule(KvSchema::EXTENSION_KEY, [KvSchema::PASSWORD_CATEGORY, KvSchema::SETTINGS_CATEGORY, KvSchema::ENCRYPTION_CATEGORY, KvSchema::ACCESS_CATEGORY]);
        $fake->seedValue($categories[KvSchema::SETTINGS_CATEGORY], json_encode([
            KvSchema::SETTING_REQUIRE_PRIMARY_PASSWORD => true,
            KvSchema::SETTING_ALLOW_CUSTOM_PASSWORD => false,
            KvSchema::SETTING_PASSWORD_LENGTH => 16,
            KvSchema::SETTING_BACKEND_URL => 'https://backend.example.org/ctpassstore',
        ], JSON_THROW_ON_ERROR));
        $out = fopen('php://memory', 'w+');
        $err = fopen('php://memory', 'w+');
        self::assertIsResource($out);
        self::assertIsResource($err);

        $exit = Kernel::runCleanup($this->folder . '/config/credentials.php', $this->folder . '/cache', $this->folder . '/logs/app.log', $this->folder . '/config/tuning.php', [], new KernelSeams($fake, null, new FrozenClock(), $out, $err));

        self::assertSame(0, $exit);
        rewind($out);
        self::assertSame("checked 0 persons, would delete 0 entries (dry run)\n", stream_get_contents($out));
        rewind($err);
        self::assertSame('', stream_get_contents($err));
    }

    public function testTheConfiguredTimeoutReachesTheRealClient(): void
    {
        file_put_contents($this->folder . '/config/tuning.php', "<?php return ['CT_TIMEOUT_SECONDS' => 9];");
        $seen = [];
        $handler = static function (\Psr\Http\Message\RequestInterface $request, array $options) use (&$seen): \GuzzleHttp\Promise\PromiseInterface {
            $seen[] = $options;

            return new \GuzzleHttp\Promise\FulfilledPromise(new \GuzzleHttp\Psr7\Response(500));
        };
        $out = fopen('php://memory', 'w+');
        $err = fopen('php://memory', 'w+');
        self::assertIsResource($out);
        self::assertIsResource($err);

        Kernel::runCleanup($this->folder . '/config/credentials.php', $this->folder . '/cache', $this->folder . '/logs/app.log', $this->folder . '/config/tuning.php', [], new KernelSeams(null, \Closure::fromCallable($handler), null, $out, $err));

        self::assertNotSame([], $seen, 'The cleanup made no ChurchTools request.');
        self::assertSame(9.0, $seen[0][\GuzzleHttp\RequestOptions::TIMEOUT]);
        self::assertSame(9.0, $seen[0][\GuzzleHttp\RequestOptions::CONNECT_TIMEOUT]);
    }
}
