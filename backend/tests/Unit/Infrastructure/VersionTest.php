<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Infrastructure;

use CtPassStore\Infrastructure\Version;
use PHPUnit\Framework\TestCase;

/**
 * The version string read from version.txt and VERSION: x.y.z or x.y.z+<sha> (spec 6.5, catalog DP-02).
 */
final class VersionTest extends TestCase
{
    private string $dir;

    protected function setUp(): void
    {
        $this->dir = sys_get_temp_dir() . '/ctps-version-' . bin2hex(random_bytes(6));
        mkdir($this->dir);
        file_put_contents($this->dir . '/VERSION', "0.1.0\n");
    }

    protected function tearDown(): void
    {
        foreach (glob($this->dir . '/*') ?: [] as $file) {
            unlink($file);
        }
        rmdir($this->dir);
    }

    public function testCurrentReadsVersionTxt(): void
    {
        file_put_contents($this->dir . '/version.txt', "0.1.0+abc1234-dirty\n");
        self::assertSame('0.1.0+abc1234-dirty', Version::current($this->dir));
        file_put_contents($this->dir . '/version.txt', '0.2.0');
        self::assertSame('0.2.0', Version::current($this->dir));
    }

    public function testCurrentIgnoresAnInvalidVersionTxt(): void
    {
        file_put_contents($this->dir . '/version.txt', '1.0.0; rm -rf /');
        self::assertSame('0.1.0+unknown', Version::current($this->dir));
    }

    public function testCurrentWithoutVersionTxtIsUnknown(): void
    {
        self::assertSame('0.1.0+unknown', Version::current($this->dir));
        self::assertSame('0.1.0', Version::base($this->dir));
    }
}
