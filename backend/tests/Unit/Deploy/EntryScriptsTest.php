<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Deploy;

use CtPassStore\Tests\Support\PhpProcess;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * Catalog DP-04: the real entry scripts, run from a deploy-like copy, read `config/tuning.php`, and write to the `cache/` and `logs/` folders next to them.
 */
final class EntryScriptsTest extends TestCase
{
    private const BACKEND = __DIR__ . '/../../..';

    private string $folder;

    protected function setUp(): void
    {
        $this->folder = sys_get_temp_dir() . '/ctps-entry-' . bin2hex(random_bytes(6));
        mkdir($this->folder . '/bin', 0o700, true);
        mkdir($this->folder . '/public', 0o700);
        mkdir($this->folder . '/config', 0o700);
        mkdir($this->folder . '/cache', 0o700);
        mkdir($this->folder . '/logs', 0o700);
        copy(self::BACKEND . '/public/index.php', $this->folder . '/public/index.php');
        copy(self::BACKEND . '/bin/cleanup.php', $this->folder . '/bin/cleanup.php');
        copy(self::BACKEND . '/VERSION', $this->folder . '/VERSION');
        symlink(self::BACKEND . '/vendor', $this->folder . '/vendor');
        $this->writeConfig('credentials.php', [
            'CT_API_URL' => 'https://ct.invalid/api',
            'CT_API_TOKEN' => 'service-token',
            'OAUTH_CLIENT_ID' => 'client',
            'OAUTH_CLIENT_SECRET' => 'secret',
            'JWT_SECRET' => str_repeat('s', 40),
        ]);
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

    /**
     * @param array<string, mixed> $values
     */
    private function writeConfig(string $name, array $values): void
    {
        $file = $this->folder . '/config/' . $name;
        file_put_contents($file, "<?php\nreturn " . var_export($values, true) . ";\n");
        chmod($file, 0o600);
    }

    /**
     * @param array<string, string> $extra environment variables that add to or replace the default GET /v1/test request
     * @return array{exit: int, output: string}
     */
    private function runWebEntry(array $extra = []): array
    {
        return PhpProcess::run([$this->folder . '/public/index.php'], array_merge([
            'REQUEST_METHOD' => 'GET',
            'REQUEST_URI' => '/v1/test',
            'HTTPS' => 'on',
        ], $extra), $this->folder . '/public');
    }

    public function testTheWebEntryStopsOnAnOutOfRangeTuningValue(): void
    {
        $this->writeConfig('tuning.php', ['CT_TIMEOUT_SECONDS' => 99]);

        $result = $this->runWebEntry();

        self::assertStringContainsString('misconfigured', $result['output']);
        self::assertStringContainsString('CT_TIMEOUT_SECONDS', $result['output']);
    }

    public function testTheWebEntryRunsWithoutATuningFile(): void
    {
        $result = $this->runWebEntry();

        self::assertStringContainsString('#missing-token', $result['output']);
        self::assertStringNotContainsString('misconfigured', $result['output']);
    }

    /** @return array<string, array{string}> */
    public static function malformedHosts(): array
    {
        return ['user info' => ['a@b'], 'space' => ['a b'], 'stray bracket' => ['x[y'], 'port out of range' => ['ct.invalid:99999']];
    }

    #[DataProvider('malformedHosts')]
    public function testAMalformedHostGetsTheUsualAnswer(string $host): void
    {
        $result = $this->runWebEntry(['HTTP_HOST' => $host]);

        self::assertStringContainsString('#missing-token', $result['output']);
        self::assertStringNotContainsString('Fatal', $result['output']);
    }

    public function testTheWebEntryLogsIntoTheLogsFolderOfTheCopy(): void
    {
        $result = $this->runWebEntry();

        self::assertStringContainsString('#missing-token', $result['output']);
        $logs = glob($this->folder . '/logs/app-*.log') ?: [];
        self::assertCount(1, $logs);
        self::assertStringContainsString('missing Authorization header', (string) file_get_contents($logs[0]));
        self::assertSame([], glob($this->folder . '/cache/*'));
    }

    public function testTheWebEntryWritesTheSecurityStoreIntoTheCacheFolderOfTheCopy(): void
    {
        // A login attempt is counted per client address in the security store before the body is read.
        $result = $this->runWebEntry(['REQUEST_METHOD' => 'POST', 'REQUEST_URI' => '/v1/auth/token', 'REMOTE_ADDR' => '203.0.113.7']);

        self::assertStringContainsString('#invalid-body', $result['output']);
        self::assertNotSame([], glob($this->folder . '/cache/*'));
        self::assertSame([], glob($this->folder . '/logs/*'));
    }

    public function testTheCleanupCommandStopsOnAnOutOfRangeTuningValue(): void
    {
        $this->writeConfig('tuning.php', ['CT_TIMEOUT_SECONDS' => 99]);

        $result = PhpProcess::run([$this->folder . '/bin/cleanup.php'], [], $this->folder);

        self::assertSame(2, $result['exit']);
        self::assertStringContainsString('Configuration error:', $result['output']);
        self::assertStringContainsString('CT_TIMEOUT_SECONDS', $result['output']);
    }

    public function testTheCleanupCommandReadsNoTuningFileWhenNoneExists(): void
    {
        $result = PhpProcess::run([$this->folder . '/bin/cleanup.php'], [], $this->folder);

        // The defaults reach the network step: ChurchTools is not reachable here, so nothing is deleted.
        self::assertSame(2, $result['exit']);
        self::assertStringNotContainsString('Configuration error:', $result['output']);
        self::assertStringContainsString('Aborted, nothing was deleted: GET permissions/global: ChurchTools is unreachable', $result['output']);
        self::assertFileExists($this->folder . '/cache/cleanup.lock');
        self::assertCount(1, glob($this->folder . '/logs/app-*.log') ?: []);
    }
}
