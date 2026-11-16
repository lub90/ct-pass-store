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
    /**
     * The namespace in any spelling: fully qualified, doubled backslashes (in a string), relative inside
     * `namespace CtPassStore;` or in a group use (`use CtPassStore\{Tests\Sandbox\...}`), in any letter case. A path
     * with slashes (`tests/Sandbox/router.php`, as a comment may name it) doesn't match.
     */
    private const FORBIDDEN = '/Tests\\\\{1,2}Sandbox|CPS_SANDBOX/i';

    public function testNoProductionFileNamesTheSandboxNamespaceOrItsVariables(): void
    {
        $root = dirname(__DIR__, 3);
        $files = 0;
        $hits = [];
        foreach (['src', 'public', 'bin', 'config'] as $dir) {
            $iterator = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($root . '/' . $dir, \FilesystemIterator::SKIP_DOTS));
            foreach ($iterator as $file) {
                if (!$file instanceof \SplFileInfo || !$file->isFile()) {
                    continue;
                }
                ++$files;
                $content = (string) file_get_contents($file->getPathname());
                if (preg_match(self::FORBIDDEN, $content, $match) === 1) {
                    $hits[] = substr($file->getPathname(), strlen($root) + 1) . ' contains ' . $match[0];
                }
            }
        }

        self::assertGreaterThan(50, $files, 'the scan found (almost) no files: wrong root?');
        self::assertSame([], $hits);
    }
}
