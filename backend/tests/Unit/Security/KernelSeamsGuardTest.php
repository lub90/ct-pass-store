<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Security;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * Catalog DP-05: the test-only inputs of the kernel exist only as `KernelSeams`, and only code under `tests/`
 * constructs it (threat model "A test-only seam reaches production").
 */
final class KernelSeamsGuardTest extends TestCase
{
    private const BACKEND = __DIR__ . '/../../..';

    public function testNoFileOutsideTestsConstructsKernelSeams(): void
    {
        $backend = (string) realpath(self::BACKEND);
        $skipped = [$backend . '/tests/', $backend . '/vendor/', $backend . '/src/KernelSeams.php'];
        $hits = [];
        $files = 0;
        $iterator = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($backend, \FilesystemIterator::SKIP_DOTS));
        foreach ($iterator as $file) {
            if (!$file instanceof \SplFileInfo || $file->getExtension() !== 'php') {
                continue;
            }
            $path = $file->getPathname();
            foreach ($skipped as $prefix) {
                if ($path === $prefix || str_starts_with($path, $prefix)) {
                    continue 2;
                }
            }
            ++$files;
            foreach (self::seamUses((string) file_get_contents($path)) as $line) {
                $hits[] = substr($path, strlen($backend) + 1) . ':' . $line;
            }
        }

        self::assertGreaterThan(0, $files, 'No PHP files found to scan.');
        self::assertSame([], $hits, 'Only code under tests/ may construct KernelSeams.');
    }

    /**
     * @return iterable<string, array{string, int}>
     */
    public static function spellings(): iterable
    {
        yield 'plain' => ['<?php $s = new KernelSeams();', 1];
        yield 'leading backslash' => ['<?php $s = new \KernelSeams();', 1];
        yield 'fully qualified' => ['<?php $s = new \CtPassStore\KernelSeams(httpHandler: null);', 1];
        yield 'qualified' => ['<?php $s = new CtPassStore\KernelSeams();', 1];
        yield 'spacing and newlines' => ["<?php \$s = new\n\t \\CtPassStore\\KernelSeams\n(\n);", 1];
        yield 'alias' => ['<?php use CtPassStore\KernelSeams as Seams; $s = new Seams();', 1];
        yield 'alias in a group use' => ['<?php use CtPassStore\{Kernel, KernelSeams as Seams}; $s = new Seams();', 1];
        yield 'relative name' => ['<?php namespace CtPassStore; $s = new namespace\KernelSeams();', 1];
        yield 'lower case' => ['<?php $s = new kernelseams();', 1];
        yield 'upper case, fully qualified' => ['<?php $s = new \CtPassStore\KERNELSEAMS();', 1];
        yield 'alias used in another case' => ['<?php use CtPassStore\KernelSeams as S; $s = new s();', 1];
        yield 'alias declared in another case' => ['<?php use CtPassStore\KERNELSEAMS as Seams; $s = new SEAMS();', 1];
        yield 'static call' => ['<?php $s = \CtPassStore\KernelSeams::fromEnv();', 1];
        yield 'aliased static call' => ['<?php use CtPassStore\KernelSeams as Seams; $s = Seams::fromEnv();', 1];
        yield 'import alone is no construction' => ['<?php use CtPassStore\KernelSeams; function f(?KernelSeams $s): void {}', 0];
        yield 'comment' => ['<?php // new KernelSeams(' . "\n" . '/* new \CtPassStore\KernelSeams() */', 0];
        yield 'string' => ["<?php \$s = 'new KernelSeams';", 0];
        yield 'other class with the suffix' => ['<?php $s = new MyKernelSeams(); $t = new KernelSeamsFactory();', 0];
    }

    #[DataProvider('spellings')]
    public function testTheDetectorFindsEverySpelling(string $source, int $expected): void
    {
        self::assertCount($expected, self::seamUses($source), $source);
    }

    /**
     * @return array<string, array{string, string, int}>
     */
    public static function entryScripts(): array
    {
        return [
            'public/index.php' => ['public/index.php', 'bootstrap', 4],
            'bin/cleanup.php' => ['bin/cleanup.php', 'runCleanup', 5],
        ];
    }

    #[DataProvider('entryScripts')]
    public function testTheEntryScriptsPassNoSeams(string $script, string $method, int $arguments): void
    {
        $tokens = token_get_all((string) file_get_contents(self::BACKEND . '/' . $script));
        $calls = 0;
        foreach ($tokens as $i => $token) {
            if (!is_array($token) || $token[0] !== T_DOUBLE_COLON) {
                continue;
            }
            $name = self::nextSignificant($tokens, $i);
            if ($name === null || !is_array($tokens[$name]) || $tokens[$name][1] !== $method) {
                continue;
            }
            $open = self::nextSignificant($tokens, $name);
            self::assertTrue($open !== null && $tokens[$open] === '(', "$script calls $method without an argument list.");
            ++$calls;
            self::assertSame($arguments, self::countArguments($tokens, $open), "$script passes the production inputs and nothing else.");
        }
        self::assertSame(1, $calls, "$script calls Kernel::$method once.");
    }

    /**
     * The kernel's other test-only parameters (the installer's resolvers, the clock of `create`, `selfCheck` and
     * `cleanupServices`) stay plain parameters; production code passes none of them.
     */
    public function testProductionPassesNoOtherTestOnlyParameters(): void
    {
        $tokens = token_get_all((string) file_get_contents(self::BACKEND . '/src/Kernel.php'));
        $seen = array_fill_keys(['installer', 'create', 'cleanupServices', 'selfCheck'], 0);
        // The clock (fourth argument): absent, null, the kernel's own `$clock` (a parameter or its default) or the clock of the seams.
        $clockAllowed = ['null', '$clock', '$seams?->clock'];
        foreach ($tokens as $i => $token) {
            if (!is_array($token) || $token[0] !== T_DOUBLE_COLON) {
                continue;
            }
            $self = self::previousSignificant($tokens, $i);
            $name = self::nextSignificant($tokens, $i);
            if ($self === null || $name === null || !is_array($tokens[$self]) || !is_array($tokens[$name]) || $tokens[$self][1] !== 'self' || !isset($seen[$tokens[$name][1]])) {
                continue;
            }
            $method = $tokens[$name][1];
            $open = self::nextSignificant($tokens, $name);
            self::assertTrue($open !== null && $tokens[$open] === '(', "Kernel.php uses self::$method without a call.");
            ++$seen[$method];
            $arguments = self::splitArguments($tokens, $open);
            if ($method === 'installer') {
                self::assertCount(4, $arguments, 'Kernel.php passes no resolver of the installer.');
            } else {
                self::assertContains($arguments[3] ?? 'null', $clockAllowed, "Kernel.php passes a clock to self::$method that is neither its own nor from the seams: " . ($arguments[3] ?? ''));
            }
        }
        foreach ($seen as $method => $calls) {
            self::assertGreaterThan(0, $calls, "No call of self::$method found in Kernel.php; the guard checks nothing.");
        }
    }

    public function testKernelNeverAssignsItsOwnClockVariable(): void
    {
        $source = (string) file_get_contents(self::BACKEND . '/src/Kernel.php');

        self::assertSame([], self::clockAssignments($source), 'Kernel.php may default $clock with ??=, but never assigns it a clock of its own.');
    }

    public function testTheClockAssignmentDetectorFindsTheRejectedForm(): void
    {
        self::assertCount(1, self::clockAssignments('<?php $clock = new FixedClock(); self::create($a, $b, $c, $clock);'));
        self::assertCount(1, self::clockAssignments("<?php \$clock\n =\n new FixedClock();"));
        self::assertCount(0, self::clockAssignments('<?php $clock ??= new SystemClock(); $x = $clock; $y = $seams?->clock;'));
        self::assertCount(0, self::clockAssignments('<?php function f(?Clock $clock = null) { return g($clock); }'));
    }

    public function testNoFileOutsideTestsCallsTheKernelsTestOnlyEntryPoints(): void
    {
        $backend = (string) realpath(self::BACKEND);
        $hits = [];
        $files = 0;
        $iterator = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($backend, \FilesystemIterator::SKIP_DOTS));
        foreach ($iterator as $file) {
            if (!$file instanceof \SplFileInfo || $file->getExtension() !== 'php') {
                continue;
            }
            $path = $file->getPathname();
            if (str_starts_with($path, $backend . '/tests/') || str_starts_with($path, $backend . '/vendor/') || $path === $backend . '/src/Kernel.php') {
                continue;
            }
            ++$files;
            foreach (self::kernelCalls((string) file_get_contents($path), ['installer', 'create', 'cleanupServices', 'selfCheck']) as $call) {
                $hits[] = substr($path, strlen($backend) + 1) . ':' . $call;
            }
        }

        self::assertGreaterThan(0, $files, 'No PHP files found to scan.');
        self::assertSame([], $hits, 'Only Kernel.php and the tests call these.');
    }

    public function testTheKernelCallDetectorFindsEverySpelling(): void
    {
        self::assertCount(1, self::kernelCalls('<?php \CtPassStore\Kernel::create($a);', ['create']));
        self::assertCount(1, self::kernelCalls('<?php Kernel::installer($a);', ['installer']));
        self::assertCount(1, self::kernelCalls('<?php CtPassStore\KERNEL::SelfCheck($a);', ['selfCheck']));
        self::assertCount(0, self::kernelCalls('<?php // Kernel::create($a)' . "\n" . '$x = "Kernel::create(";', ['create']));
        self::assertCount(0, self::kernelCalls('<?php Kernel::bootstrap($a); Other::create($a);', ['create']));
    }

    /**
     * @return list<int> the lines at which the source assigns to a variable `$clock` with a plain `=`
     */
    private static function clockAssignments(string $source): array
    {
        $tokens = token_get_all($source);
        $lines = [];
        foreach ($tokens as $i => $token) {
            if (!is_array($token) || $token[0] !== T_VARIABLE || $token[1] !== '$clock') {
                continue;
            }
            // A statement of its own (not a parameter default): it follows `;`, `{`, `}` or the opening tag.
            $previous = self::previousSignificant($tokens, $i);
            $statement = $previous === null || $tokens[$previous] === ';' || $tokens[$previous] === '{' || $tokens[$previous] === '}' || (is_array($tokens[$previous]) && $tokens[$previous][0] === T_OPEN_TAG);
            $next = self::nextSignificant($tokens, $i);
            if ($next !== null && $tokens[$next] === '=' && $statement) {
                $lines[] = $token[2];
            }
        }

        return $lines;
    }

    /**
     * @param list<string> $methods
     * @return list<string> the `Kernel::method` calls with their line
     */
    private static function kernelCalls(string $source, array $methods): array
    {
        $tokens = token_get_all($source);
        $methods = array_map('strtolower', $methods);
        $calls = [];
        foreach ($tokens as $i => $token) {
            if (!is_array($token) || $token[0] !== T_DOUBLE_COLON) {
                continue;
            }
            $class = self::previousSignificant($tokens, $i);
            $name = self::nextSignificant($tokens, $i);
            if ($class === null || $name === null || !is_array($tokens[$class]) || !is_array($tokens[$name])) {
                continue;
            }
            if (preg_match('/(?:^|\\\\)Kernel$/i', $tokens[$class][1]) === 1 && in_array(strtolower($tokens[$name][1]), $methods, true)) {
                $calls[] = $tokens[$name][1] . '@' . $token[2];
            }
        }

        return $calls;
    }

    /**
     * The source text of each argument of the call whose `(` is at `$open`, without whitespace and comments.
     *
     * @param list<mixed> $tokens
     * @return list<string>
     */
    private static function splitArguments(array $tokens, int $open): array
    {
        $depth = 0;
        $arguments = [];
        $current = '';
        for ($i = $open; $i < count($tokens); ++$i) {
            $t = $tokens[$i];
            if ($t === '(' || $t === '[' || $t === '{') {
                ++$depth;
                if ($depth === 1) {
                    continue;
                }
            } elseif ($t === ')' || $t === ']' || $t === '}') {
                --$depth;
                if ($depth === 0) {
                    if ($current !== '') {
                        $arguments[] = $current;
                    }

                    return $arguments;
                }
            } elseif ($depth === 1 && $t === ',') {
                $arguments[] = $current;
                $current = '';
                continue;
            }
            if (is_array($t)) {
                if (in_array($t[0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
                    continue;
                }
                $current .= $t[1];
            } else {
                $current .= $t;
            }
        }

        return $arguments;
    }

    /**
     * The lines at which the source constructs `KernelSeams` (`new`, or a static call), however the name is spelled.
     *
     * @return list<int>
     */
    private static function seamUses(string $source): array
    {
        $tokens = token_get_all($source);
        $names = [];
        // Aliases: `use ...\KernelSeams as X;`, also inside a group use.
        foreach ($tokens as $i => $token) {
            if (!is_array($token) || $token[0] !== T_USE) {
                continue;
            }
            $seen = false;
            for ($j = $i + 1; $j < count($tokens) && $tokens[$j] !== ';'; ++$j) {
                $t = $tokens[$j];
                if (!is_array($t) || in_array($t[0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
                    continue;
                }
                if (self::isSeamsName($t)) {
                    $seen = true;
                } elseif ($t[0] === T_AS && $seen) {
                    $alias = self::nextSignificant($tokens, $j);
                    if ($alias !== null && is_array($tokens[$alias])) {
                        $names[strtolower($tokens[$alias][1])] = true;
                    }
                    $seen = false;
                } else {
                    $seen = false;
                }
            }
        }

        $lines = [];
        foreach ($tokens as $i => $token) {
            if (!is_array($token)) {
                continue;
            }
            if ($token[0] === T_NEW) {
                $name = self::nextSignificant($tokens, $i);
                if ($name !== null && is_array($tokens[$name]) && self::resolvesToSeams($tokens[$name], $names)) {
                    $lines[] = $token[2];
                }
            } elseif ($token[0] === T_DOUBLE_COLON) {
                $name = self::previousSignificant($tokens, $i);
                if ($name !== null && is_array($tokens[$name]) && self::resolvesToSeams($tokens[$name], $names)) {
                    $lines[] = $token[2];
                }
            }
        }

        return $lines;
    }

    /**
     * @param array{int, string, int} $token
     */
    private static function isSeamsName(array $token): bool
    {
        return in_array($token[0], [T_STRING, T_NAME_QUALIFIED, T_NAME_FULLY_QUALIFIED, T_NAME_RELATIVE], true)
            && preg_match('/(?:^|\\\\)KernelSeams$/i', $token[1]) === 1;
    }

    /**
     * @param array{int, string, int} $token
     * @param array<string, true> $names
     */
    private static function resolvesToSeams(array $token, array $names): bool
    {
        if (!in_array($token[0], [T_STRING, T_NAME_QUALIFIED, T_NAME_FULLY_QUALIFIED, T_NAME_RELATIVE], true)) {
            return false;
        }

        return self::isSeamsName($token) || isset($names[strtolower($token[1])]);
    }

    /**
     * @param list<mixed> $tokens
     */
    private static function nextSignificant(array $tokens, int $from): ?int
    {
        for ($i = $from + 1; $i < count($tokens); ++$i) {
            if (!is_array($tokens[$i]) || !in_array($tokens[$i][0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
                return $i;
            }
        }

        return null;
    }

    /**
     * @param list<mixed> $tokens
     */
    private static function previousSignificant(array $tokens, int $from): ?int
    {
        for ($i = $from - 1; $i >= 0; --$i) {
            if (!is_array($tokens[$i]) || !in_array($tokens[$i][0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
                return $i;
            }
        }

        return null;
    }

    /**
     * The arguments of the call whose `(` is at `$open`: commas at depth 1, a trailing comma not counted.
     *
     * @param list<mixed> $tokens
     */
    private static function countArguments(array $tokens, int $open): int
    {
        $depth = 0;
        $count = 0;
        $pending = false;
        for ($i = $open; $i < count($tokens); ++$i) {
            $t = $tokens[$i];
            if ($t === '(' || $t === '[' || $t === '{') {
                ++$depth;
                if ($depth > 1) {
                    $pending = true;
                }
                continue;
            }
            if ($t === ')' || $t === ']' || $t === '}') {
                --$depth;
                if ($depth === 0) {
                    return $count + ($pending ? 1 : 0);
                }
                continue;
            }
            if ($depth === 1 && $t === ',') {
                ++$count;
                $pending = false;
                continue;
            }
            if (is_array($t) && in_array($t[0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
                continue;
            }
            $pending = true;
        }

        return -1;
    }
}
