<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Config;

use CtPassStore\Config\Tuning;
use PHPUnit\Framework\TestCase;

/**
 * `config/tuning-example.php` is what the operator copies to `tuning.php`: it must name every key and its range.
 */
final class TuningExampleTest extends TestCase
{
    private const EXAMPLE = __DIR__ . '/../../../config/tuning-example.php';

    public function testTheExampleReturnsAnEmptyArrayAndNamesEveryKey(): void
    {
        self::assertSame([], require self::EXAMPLE);

        $source = (string) file_get_contents(self::EXAMPLE);
        foreach (Tuning::RANGES as $key => ['default' => $default, 'min' => $min, 'max' => $max]) {
            self::assertStringContainsString($key, $source);
            self::assertStringContainsString("// '{$key}' => {$default},", $source);
            self::assertStringContainsString("default {$default}, allowed {$min}–{$max}", $source, $key);
        }
    }

    public function testTheExampleIsShippedAndTheRealFileIgnored(): void
    {
        $backend = dirname(__DIR__, 3);

        self::assertStringContainsString('tuning-example.php', (string) file_get_contents($backend . '/setup/setup.sh'));
        self::assertContains('/config/tuning.php', file($backend . '/.gitignore', FILE_IGNORE_NEW_LINES));
    }
}
