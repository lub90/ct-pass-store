<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Config;

use CtPassStore\Config\Tuning;
use PHPUnit\Framework\TestCase;

/**
 * `config/tuning-example.php` is what the operator copies to `tuning.php`: it must name every key with its default
 * and range. The test reads the numbers, not the wording of the comments.
 */
final class TuningExampleTest extends TestCase
{
    private const EXAMPLE = __DIR__ . '/../../../config/tuning-example.php';

    public function testTheExampleReturnsAnEmptyArray(): void
    {
        self::assertSame([], require self::EXAMPLE);
    }

    public function testEveryKeyAppearsOnceWithItsDefaultAndRange(): void
    {
        self::assertSame([], self::problems(self::EXAMPLE));
    }

    public function testAKeyThatTuningDoesNotKnowFails(): void
    {
        $path = (string) tempnam(sys_get_temp_dir(), 'ctps-tuning-example-');
        try {
            file_put_contents($path, (string) file_get_contents(self::EXAMPLE));
            file_put_contents($path, "    // 'EXTRA_SECONDS' => 5,\n", FILE_APPEND);

            self::assertSame(['EXTRA_SECONDS: not a key of Tuning::RANGES'], self::problems($path));
        } finally {
            unlink($path);
        }
    }

    public function testTheQuotedKeysAreExactlyTheKnownKeys(): void
    {
        $lines = file(self::EXAMPLE, FILE_IGNORE_NEW_LINES);
        self::assertIsArray($lines);

        self::assertSame(array_keys(Tuning::RANGES), self::quotedKeys($lines));
    }

    public function testTheRealTuningFileIsGitignored(): void
    {
        $ignored = file(dirname(__DIR__, 3) . '/.gitignore', FILE_IGNORE_NEW_LINES);

        self::assertIsArray($ignored);
        self::assertContains('/config/tuning.php', $ignored);
    }

    /**
     * @param list<string> $lines
     * @return list<string> the keys quoted in the commented-out `'KEY' => value` lines, in file order
     */
    private static function quotedKeys(array $lines): array
    {
        $keys = [];
        foreach ($lines as $line) {
            if (preg_match("/^\\s*\\/\\/ '([^']+)' =>/", $line, $m) === 1) {
                $keys[] = $m[1];
            }
        }

        return $keys;
    }

    /**
     * @return list<string> what in the example file differs from {@see Tuning::RANGES}
     */
    private static function problems(string $path): array
    {
        $lines = file($path, FILE_IGNORE_NEW_LINES);
        self::assertIsArray($lines);

        $problems = [];
        foreach (array_diff(self::quotedKeys($lines), array_keys(Tuning::RANGES)) as $extra) {
            $problems[] = "{$extra}: not a key of Tuning::RANGES";
        }
        foreach (Tuning::RANGES as $key => ['default' => $default, 'min' => $min, 'max' => $max]) {
            $mentions = array_keys(array_filter($lines, static fn(string $line): bool => str_contains($line, "'{$key}'")));
            $keyLines = array_keys(array_filter(
                $lines,
                static fn(string $line): bool => preg_match("/^\\s*\\/\\/ '{$key}' => (\\d+),\\s*\$/", $line, $m) === 1 && (int) $m[1] === $default,
            ));
            if (count($mentions) !== 1 || $keyLines !== $mentions) {
                $problems[] = "{$key}: expected exactly one line `// '{$key}' => {$default},`";

                continue;
            }

            $comment = '';
            for ($i = $mentions[0] - 1; $i >= 0 && str_starts_with(ltrim($lines[$i]), '//'); --$i) {
                $comment = $lines[$i] . ' ' . $comment;
            }
            if (preg_match('/default (\d+)/', $comment, $m) !== 1 || (int) $m[1] !== $default) {
                $problems[] = "{$key}: comment does not state default {$default}";
            }
            if (preg_match('/(\d+)\s*[–-]\s*(\d+)/u', $comment, $m) !== 1 || [(int) $m[1], (int) $m[2]] !== [$min, $max]) {
                $problems[] = "{$key}: comment does not state range {$min}-{$max}";
            }
        }

        return $problems;
    }
}
