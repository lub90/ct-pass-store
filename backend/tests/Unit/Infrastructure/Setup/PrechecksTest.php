<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Infrastructure\Setup;

use CtPassStore\Infrastructure\Setup\LockingCheck;
use CtPassStore\Infrastructure\Setup\PhpRuntimeCheck;
use CtPassStore\Infrastructure\Setup\WritableFolderCheck;
use PHPUnit\Framework\TestCase;

/**
 * Catalog SU-09: the local pre-checks of `GET /v1/setup` (spec 4.10).
 */
final class PrechecksTest extends TestCase
{
    private string $root;

    protected function setUp(): void
    {
        $this->root = sys_get_temp_dir() . '/ctps-pre-' . bin2hex(random_bytes(6));
        mkdir($this->root, 0o700);
    }

    protected function tearDown(): void
    {
        foreach (glob($this->root . '/*') ?: [] as $dir) {
            @chmod($dir, 0o700);
            foreach (glob($dir . '/*') ?: [] as $file) {
                @unlink($file);
            }
            @rmdir($dir);
        }
        @chmod($this->root, 0o700);
        @rmdir($this->root);
    }

    private function skipAsRoot(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            self::markTestSkipped('Permissions are not enforced for root.');
        }
    }

    public function testPhpRuntimeIsOkWithAllExtensions(): void
    {
        $outcome = (new PhpRuntimeCheck())->run();

        self::assertSame('PHP version and extensions', (new PhpRuntimeCheck())->name());
        self::assertTrue($outcome->ok, $outcome->message);
    }

    public function testPhpRuntimeNamesTheMissingExtension(): void
    {
        $outcome = (new PhpRuntimeCheck(static fn(string $extension): bool => $extension !== 'sodium'))->run();

        self::assertFalse($outcome->ok);
        self::assertStringContainsString('sodium', $outcome->message);
        self::assertStringNotContainsString('mbstring', $outcome->message);
    }

    public function testPhpRuntimeFailsBelowPhp83(): void
    {
        $outcome = (new PhpRuntimeCheck(static fn(string $extension): bool => true, 80215))->run();

        self::assertFalse($outcome->ok);
        self::assertStringContainsString('8.3', $outcome->message);
        self::assertStringContainsString('8.2', $outcome->message);
    }

    public function testPhpRuntimeRequiresAllFiveExtensions(): void
    {
        $asked = [];
        (new PhpRuntimeCheck(static function (string $extension) use (&$asked): bool {
            $asked[] = $extension;

            return true;
        }))->run();

        sort($asked);
        self::assertSame(['curl', 'json', 'mbstring', 'openssl', 'sodium'], $asked);
    }

    public function testWritableFolderIsOk(): void
    {
        mkdir($this->root . '/config', 0o700);

        $check = new WritableFolderCheck('Config folder writable', $this->root . '/config', false);

        self::assertSame('Config folder writable', $check->name());
        self::assertTrue($check->run()->ok);
    }

    public function testReadOnlyFolderFailsWithoutAbsolutePath(): void
    {
        $this->skipAsRoot();
        mkdir($this->root . '/config', 0o500);

        $outcome = (new WritableFolderCheck('Config folder writable', $this->root . '/config', false))->run();

        self::assertFalse($outcome->ok);
        self::assertStringContainsString('config/', $outcome->message);
        self::assertStringNotContainsString($this->root, $outcome->message);
    }

    public function testMissingFolderIsOkWhenItMayBeCreatedAndTheParentIsWritable(): void
    {
        $outcome = (new WritableFolderCheck('Cache folder', $this->root . '/cache', true))->run();

        self::assertTrue($outcome->ok, $outcome->message);
        self::assertDirectoryDoesNotExist($this->root . '/cache');
    }

    public function testMissingFolderFailsWhenItMayNotBeCreated(): void
    {
        $outcome = (new WritableFolderCheck('Config folder writable', $this->root . '/config', false))->run();

        self::assertFalse($outcome->ok);
        self::assertStringContainsString('config/', $outcome->message);
    }

    public function testMissingFolderFailsWhenTheParentIsNotWritable(): void
    {
        $this->skipAsRoot();
        mkdir($this->root . '/parent', 0o500);

        $outcome = (new WritableFolderCheck('Log folder', $this->root . '/parent/logs', true))->run();

        self::assertFalse($outcome->ok);
        self::assertStringNotContainsString($this->root, $outcome->message);
    }

    public function testLockingWorksInAWritableFolder(): void
    {
        mkdir($this->root . '/config', 0o700);

        $check = new LockingCheck($this->root . '/config');

        self::assertSame('File locking', $check->name());
        self::assertTrue($check->run()->ok);
        self::assertSame([], glob($this->root . '/config/*'), 'the probe leaves no file behind');
    }

    public function testLockingProbesTheParentOfAMissingFolderAndSaysSo(): void
    {
        $outcome = (new LockingCheck($this->root . '/cache'))->run();

        self::assertTrue($outcome->ok, $outcome->message);
        self::assertStringContainsString('parent', $outcome->message);
        self::assertDirectoryDoesNotExist($this->root . '/cache');
    }

    public function testLockingFailsWhereNothingCanBeWritten(): void
    {
        $this->skipAsRoot();
        mkdir($this->root . '/config', 0o500);

        $outcome = (new LockingCheck($this->root . '/config'))->run();

        self::assertFalse($outcome->ok);
        self::assertStringNotContainsString($this->root, $outcome->message);
    }
}
