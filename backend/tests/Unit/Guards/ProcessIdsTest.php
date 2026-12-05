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
    /** Whitespace between the words of an ID, also across a line break and its comment lead (`* ` or `// `). */
    private const GAP = '(?:\s+(?:(?:\*|\/\/)\s+)?)';

    private const PATTERN = '/Review' . self::GAP . 'Focus\s+\d|\bI[0-9]\b(?::|\s*\/\s*I[0-9]\b|\s+and\s+I[0-9]\b)|Security\s+M\d|security' . self::GAP . 'review' . self::GAP . 'M\d|test' . self::GAP . 'review' . self::GAP . 'M\d|controller' . self::GAP . 'ruling|Point-B|merged-review' . self::GAP . 'fix/i';

    public function testNoCommentOrTestTitleCitesAReviewId(): void
    {
        self::assertSame([], $this->hits(self::PATTERN, ['src', 'tests']));
    }

    public function testThePatternFindsEachForm(): void
    {
        foreach ([
            ' * so it never gets this answer from PHP (Review Focus 4).',
            '/** I2: a missing address is remembered. */',
            ' * as in I2/I3 of the review.',
            ' * see I2 and I3.',
            ' * Security M3: the OPcache check.',
            ' * only on opt-in (security review M6).',
            ' * the router script (test review M13).',
            '/** so a fix shows at once (controller ruling). */',
            ' * Point-B audit trail: a rate-limited summary.',
            ' * spec 4.8, merged-review fix M2',
            "* (test\n * review M14)",
            "* (security\n    // review M7)",
            "* the Review\n * Focus 4 rule",
            "* the controller\n * ruling",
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
                $text = (string) file_get_contents($path);
                if (preg_match_all($pattern, $text, $matches, PREG_OFFSET_CAPTURE) === false) {
                    continue;
                }
                $lines = explode("\n", $text);
                foreach ($matches[0] as [, $offset]) {
                    $number = substr_count($text, "\n", 0, $offset) + 1;
                    $hits[] = substr($path, strlen($root) + 1) . ':' . $number . ': ' . trim($lines[$number - 1]);
                }
            }
        }
        sort($hits);

        return $hits;
    }
}
