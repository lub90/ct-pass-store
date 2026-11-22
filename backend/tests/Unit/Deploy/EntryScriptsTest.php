<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Deploy;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * The entry scripts hand `config/tuning.php` to the kernel; without it the operator's values would silently not apply.
 */
final class EntryScriptsTest extends TestCase
{
    /**
     * @return iterable<string, array{string, string}>
     */
    public static function scripts(): iterable
    {
        yield 'web entry' => ['public/index.php', "~Kernel::bootstrap\\(\\s*__DIR__ \\. '/../config/credentials\\.php',\\s*__DIR__ \\. '/../cache',\\s*__DIR__ \\. '/../logs/app\\.log',\\s*null,\\s*__DIR__ \\. '/../config/tuning\\.php',\\s*\\)~"];
        yield 'cleanup command' => ['bin/cleanup.php', "~Kernel::runCleanup\\(\\s*__DIR__ \\. '/../config/credentials\\.php',\\s*__DIR__ \\. '/../cache',\\s*__DIR__ \\. '/../logs/app\\.log',\\s*array_slice\\(\\\$argv, 1\\),\\s*null,\\s*null,\\s*null,\\s*__DIR__ \\. '/../config/tuning\\.php',\\s*\\)~"];
    }

    #[DataProvider('scripts')]
    public function testTheScriptPassesTheTuningFile(string $script, string $call): void
    {
        $source = (string) file_get_contents(__DIR__ . '/../../../' . $script);

        self::assertMatchesRegularExpression($call, $source, 'The call must pass config/tuning.php as the tuning path.');
    }
}
