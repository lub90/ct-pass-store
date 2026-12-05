<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Deploy;

use CtPassStore\Tests\Support\PhpProcess;
use PHPUnit\Framework\TestCase;

/**
 * Catalog DP-04: the real entry scripts, run from a deploy-like copy, read `config/tuning.php`.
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
            'CORS' => ['https://example.church.tools'],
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
     * @return array{exit: int, output: string}
     */
    private function runWebEntry(): array
    {
        return PhpProcess::run([$this->folder . '/public/index.php'], [
            'REQUEST_METHOD' => 'GET',
            'REQUEST_URI' => '/v1/test',
            'HTTPS' => 'on',
        ], $this->folder . '/public');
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

        self::assertStringNotContainsString('Configuration error:', $result['output']);
    }
}
