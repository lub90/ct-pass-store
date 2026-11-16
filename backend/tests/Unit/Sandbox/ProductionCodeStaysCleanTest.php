<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Sandbox;

use PHPUnit\Framework\TestCase;

/**
 * The contract sandbox (tests/Sandbox, CPS_SANDBOX_* variables) is test code: nothing under src/ or public/ may
 * reference its namespace or read its variables, so a host environment variable can never reach a real deployment.
 */
final class ProductionCodeStaysCleanTest extends TestCase
{
    private const FORBIDDEN = ['CtPassStore\\Tests\\', 'CtPassStore\\\\Tests\\\\', 'CPS_SANDBOX_'];

    public function testNoProductionFileNamesTheSandboxNamespaceOrItsVariables(): void
    {
        $root = dirname(__DIR__, 3);
        $files = 0;
        $hits = [];
        foreach (['src', 'public'] as $dir) {
            $iterator = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($root . '/' . $dir, \FilesystemIterator::SKIP_DOTS));
            foreach ($iterator as $file) {
                if (!$file instanceof \SplFileInfo || !$file->isFile()) {
                    continue;
                }
                ++$files;
                $content = (string) file_get_contents($file->getPathname());
                foreach (self::FORBIDDEN as $needle) {
                    if (str_contains($content, $needle)) {
                        $hits[] = substr($file->getPathname(), strlen($root) + 1) . ' contains ' . $needle;
                    }
                }
            }
        }

        self::assertGreaterThan(50, $files, 'the scan found (almost) no files: wrong root?');
        self::assertSame([], $hits);
    }
}
