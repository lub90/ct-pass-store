<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Guards;

use FilesystemIterator;
use PHPUnit\Framework\TestCase;
use RecursiveDirectoryIterator;
use RecursiveIteratorIterator;

/**
 * Comments and test titles cite the specs (backend spec sections, D1-D9, Q-numbers, test-catalog IDs, threat-model
 * rows), never review IDs that no tracked document defines.
 */
final class ProcessIdsTest extends TestCase
{
    private const PATTERN = '/Review Focus \d|\bI[0-9]\b:|Security M\d|security review M\d|test review M\d|controller ruling|Point-B|merged-review fix/i';

    public function testNoCommentOrTestTitleCitesAReviewId(): void
    {
        self::assertSame([], $this->hits(self::PATTERN, ['src', 'tests']));
    }

    public function testThePatternFindsEachForm(): void
    {
        foreach ([
            ' * so it never gets this answer from PHP (Review Focus 4).',
            '/** I2: a missing address is remembered. */',
            ' * Security M3: the OPcache check.',
            ' * only on opt-in (security review M6).',
            ' * the router script (test review M13).',
            '/** so a fix shows at once (controller ruling). */',
            ' * Point-B audit trail: a rate-limited summary.',
            ' * spec 4.8, merged-review fix M2',
        ] as $line) {
            self::assertSame(1, preg_match(self::PATTERN, $line), $line);
        }
    }

    public function testThePatternSkipsDefinedIds(): void
    {
        foreach (['CA-08', 'HT-05', 'D7', 'Q20', 'spec 4.8', 'TS-13', 'RX-06, spec 6.3'] as $line) {
            self::assertSame(0, preg_match(self::PATTERN, $line), $line);
        }
    }

    /**
     * @param list<string> $dirs relative to backend/
     * @return list<string> "<file>:<line>: <text>"
     */
    private function hits(string $pattern, array $dirs): array
    {
        $root = dirname(__DIR__, 3);
        $hits = [];
        foreach ($dirs as $dir) {
            $iterator = new RecursiveIteratorIterator(
                new RecursiveDirectoryIterator($root . '/' . $dir, FilesystemIterator::SKIP_DOTS),
            );
            foreach ($iterator as $file) {
                $path = $file->getPathname();
                if ($file->getExtension() !== 'php' || $path === __FILE__) {
                    continue;
                }
                foreach (file($path, FILE_IGNORE_NEW_LINES) ?: [] as $i => $line) {
                    if (preg_match($pattern, $line) === 1) {
                        $hits[] = substr($path, strlen($root) + 1) . ':' . ($i + 1) . ': ' . trim($line);
                    }
                }
            }
        }
        sort($hits);

        return $hits;
    }
}
