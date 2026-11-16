<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Sandbox;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * The contract sandbox (tests/Sandbox, CPS_SANDBOX_* variables) is test code: nothing under src/, public/, bin/ or config/
 * may reference its namespace or read its variables, so a host environment variable can never reach a real deployment.
 */
final class ProductionCodeStaysCleanTest extends TestCase
{
    /**
     * The namespace in any spelling: fully qualified, doubled backslashes (in a string), relative inside
     * `namespace CtPassStore;` or in a group use (`use CtPassStore\{Tests\Sandbox\...}`,
     * `use CtPassStore\Tests\{Sandbox\...}`), in any letter case. A path with slashes (`tests/Sandbox/router.php`,
     * as a comment may name it) doesn't match.
     */
    private const FORBIDDEN = '/Tests\\\\{1,2}(?:\\{[^}]*)?\\bSandbox|CPS_SANDBOX/i';

    /** @return array<string, array{string, bool}> */
    public static function samples(): array
    {
        return [
            'fully qualified' => ['CtPassStore\\Tests\\Sandbox\\X', true],
            'doubled backslashes in a string' => ['CtPassStore\\\\Tests\\\\Sandbox', true],
            'group use with the brace after the vendor namespace' => ['use CtPassStore\\{Tests\\Sandbox\\X};', true],
            'group use with the brace after Tests' => ['use CtPassStore\\Tests\\{Sandbox\\X};', true],
            'group use naming Sandbox among others' => ['use CtPassStore\\Tests\\{Unit\\Y, Sandbox\\X};', true],
            'relative inside the namespace' => ['Tests\\Sandbox\\X', true],
            'lower case variable' => ['cps_sandbox_x', true],
            'a path with slashes' => ['tests/Sandbox/router.php', false],
            'a path with a folder before it' => ['backend/tests/Sandbox', false],
            'another Tests group member only' => ['use CtPassStore\\Tests\\{Unit\\Y};', false],
        ];
    }

    #[DataProvider('samples')]
    public function testThePatternMatchesEverySpellingOfTheNamespaceAndNothingElse(string $sample, bool $matches): void
    {
        self::assertSame($matches ? 1 : 0, preg_match(self::FORBIDDEN, $sample), $sample);
    }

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
