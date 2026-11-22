<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Build;

use PHPUnit\Framework\TestCase;

/**
 * bin/build.sh (spec 6.5): builds the upload-ready folder from the tracked, committed files of HEAD. Runs the script
 * on a throwaway git repository that holds a copy of the tracked backend/ files, plus uncommitted extras that must
 * not ship. Needs git and Composer (network or Composer cache), so it is its own suite (`composer test:build`).
 */
final class BuildScriptTest extends TestCase
{
    private static string $root;
    private static string $backend;
    private static string $version;
    private static string $sha;
    private static int $exit;
    private static string $output;
    private static string $target;

    public static function setUpBeforeClass(): void
    {
        self::$root = sys_get_temp_dir() . '/ctps-build-' . bin2hex(random_bytes(6));
        try {
            self::$backend = self::$root . '/repo/backend';
            mkdir(self::$root . '/home', 0o700, true);
            mkdir(self::$backend, 0o700, true);
            self::copyTrackedFiles(dirname(__DIR__, 2), self::$backend);
            self::git(['init', '-q']);
            // Never act on another repository (a git hook or shell may export GIT_DIR and friends; the environment is explicit anyway).
            self::assertSame(realpath(self::$root . '/repo'), realpath(self::git(['rev-parse', '--show-toplevel'])));
            self::git(['add', '-A']);
            self::git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'x']);
            self::$sha = self::git(['rev-parse', '--short=7', 'HEAD']);
            self::$version = trim((string) file_get_contents(self::$backend . '/VERSION'));

            // Uncommitted extras: none of them may ship.
            file_put_contents(self::$backend . '/public/probe.php', "<?php\n");
            file_put_contents(self::$backend . '/config/credentials.php', "<?php\nreturn [];\n");
            file_put_contents(self::$backend . '/src/Kernel.php', "\n// UNCOMMITTED-MARKER\n", FILE_APPEND);

            self::$target = self::$root . '/out dir/b';
            [self::$exit, self::$output] = self::build(self::$target);
        } catch (\Throwable $e) {
            self::remove(self::$root);

            throw $e;
        }
    }

    public static function tearDownAfterClass(): void
    {
        self::remove(self::$root);
    }

    public function testTheBuildSucceeds(): void
    {
        self::assertSame(0, self::$exit, self::$output);
    }

    public function testTheTargetHasExactlyTheShippedLayout(): void
    {
        self::assertSame(['.htaccess', 'bin', 'cache', 'config', 'logs', 'public', 'src', 'vendor', 'version.txt'], self::entries(self::$target));
        self::assertSame(['cleanup.php'], self::entries(self::$target . '/bin'));
        self::assertSame(['credentials-example.php', 'php.ini-example', 'tuning-example.php'], self::entries(self::$target . '/config'));
        self::assertSame(['.htaccess', 'index.php'], self::entries(self::$target . '/public'));
        self::assertSame([], self::entries(self::$target . '/cache'));
        self::assertSame([], self::entries(self::$target . '/logs'));
    }

    public function testUntrackedIgnoredAndUncommittedChangesDoNotShip(): void
    {
        self::assertFileDoesNotExist(self::$target . '/public/probe.php');
        self::assertFileDoesNotExist(self::$target . '/config/credentials.php');
        self::assertStringNotContainsString('UNCOMMITTED-MARKER', (string) file_get_contents(self::$target . '/src/Kernel.php'));
        self::assertStringContainsString('uncommitted', self::$output);
        self::assertStringContainsString(self::$sha, self::$output);
    }

    public function testVendorHasNoDevTools(): void
    {
        self::assertFileExists(self::$target . '/vendor/autoload.php');
        foreach (['phpunit', 'phpstan', 'friendsofphp'] as $dev) {
            self::assertDirectoryDoesNotExist(self::$target . '/vendor/' . $dev);
        }
    }

    public function testUntaggedVersionHasTheSha(): void
    {
        self::assertSame(self::$version . '+' . self::$sha . "\n", file_get_contents(self::$target . '/version.txt'));
    }

    public function testPermissions(): void
    {
        $iterator = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator(self::$target, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::SELF_FIRST);
        $checked = 0;
        foreach ($iterator as $path) {
            $mode = (int) $path->getPerms() & 0o777;
            if ($path->isDir()) {
                $private = in_array($path->getPathname(), [self::$target . '/config', self::$target . '/cache', self::$target . '/logs'], true);
                self::assertSame($private ? 0o700 : 0o750, $mode, $path->getPathname());
            } else {
                self::assertSame(0o640, $mode, $path->getPathname());
            }
            ++$checked;
        }
        self::assertGreaterThan(50, $checked);
    }

    public function testTaggedCommitGivesTheBareVersion(): void
    {
        self::git(['tag', 'backend-v' . self::$version]);

        try {
            $target = self::$root . '/out-tagged';
            [$exit, $output] = self::build($target);
            self::assertSame(0, $exit, $output);
            self::assertSame(self::$version . "\n", file_get_contents($target . '/version.txt'));
        } finally {
            self::git(['tag', '-d', 'backend-v' . self::$version]);
        }
    }

    public function testAnExtensionTagDoesNotCount(): void
    {
        self::git(['tag', 'extension-v' . self::$version]);

        try {
            $target = self::$root . '/out-extension';
            [$exit, $output] = self::build($target);
            self::assertSame(0, $exit, $output);
            self::assertSame(self::$version . '+' . self::$sha . "\n", file_get_contents($target . '/version.txt'));
        } finally {
            self::git(['tag', '-d', 'extension-v' . self::$version]);
        }
    }

    public function testAnUncommittedVersionEditDoesNotDecideTheVersion(): void
    {
        $file = self::$backend . '/VERSION';
        $committed = (string) file_get_contents($file);
        file_put_contents($file, "9.9.9\n");
        self::git(['tag', 'backend-v9.9.9']);

        try {
            $target = self::$root . '/out-version-edit';
            [$exit, $output] = self::build($target);
            self::assertSame(0, $exit, $output);
            self::assertSame(self::$version . '+' . self::$sha . "\n", file_get_contents($target . '/version.txt'));
        } finally {
            self::git(['tag', '-d', 'backend-v9.9.9']);
            file_put_contents($file, $committed);
        }
    }

    public function testANonEmptyTargetIsRefused(): void
    {
        $target = self::$root . '/out-full';
        mkdir($target);
        file_put_contents($target . '/keep.txt', 'x');

        [$exit] = self::build($target);

        self::assertNotSame(0, $exit);
        self::assertSame(['keep.txt'], self::entries($target));
    }

    public function testAMissingTargetArgumentIsRefused(): void
    {
        [$exit, $output] = self::build(null);

        self::assertNotSame(0, $exit);
        self::assertStringContainsString('bin/build.sh <target>', $output);
    }

    /**
     * @return array{0: int, 1: string} exit code, standard output and standard error
     */
    private static function build(?string $target): array
    {
        $errors = (string) tempnam(sys_get_temp_dir(), 'ctps-stderr-');
        $command = ['bash', self::$backend . '/bin/build.sh'];
        if ($target !== null) {
            $command[] = $target;
        }
        $process = proc_open($command, [1 => ['pipe', 'w'], 2 => ['file', $errors, 'w']], $pipes, self::$root . '/repo', self::environment());
        self::assertIsResource($process);
        $output = (string) stream_get_contents($pipes[1]);
        fclose($pipes[1]);
        $exit = proc_close($process);
        $output .= (string) file_get_contents($errors);
        unlink($errors);

        return [$exit, $output];
    }

    /**
     * The complete environment for git and the script: no GIT_* repository variables, a HOME without user config.
     *
     * @return array<string, string>
     */
    private static function environment(): array
    {
        $environment = [
            'PATH' => (string) getenv('PATH'),
            'HOME' => self::$root . '/home',
            'GIT_CONFIG_NOSYSTEM' => '1',
            'GIT_AUTHOR_NAME' => 't',
            'GIT_AUTHOR_EMAIL' => 't@example.com',
            'GIT_COMMITTER_NAME' => 't',
            'GIT_COMMITTER_EMAIL' => 't@example.com',
        ];
        foreach (['COMPOSER_HOME', 'COMPOSER_CACHE_DIR'] as $name) {
            $value = getenv($name);
            if (is_string($value) && $value !== '') {
                $environment[$name] = $value;
            }
        }

        return $environment;
    }

    /**
     * @param list<string> $arguments
     * @return string trimmed standard output
     */
    private static function git(array $arguments): string
    {
        $process = proc_open(['git', ...$arguments], [1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes, self::$root . '/repo', self::environment());
        self::assertIsResource($process);
        $output = (string) stream_get_contents($pipes[1]);
        fclose($pipes[1]);
        self::assertSame(0, proc_close($process));

        return trim($output);
    }

    /**
     * Copies what git lists in the real backend/ (working-tree content) that still exists, plus the new build script.
     */
    private static function copyTrackedFiles(string $from, string $to): void
    {
        $process = proc_open(['git', 'ls-files', '-z'], [1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes, $from);
        self::assertIsResource($process);
        $listed = (string) stream_get_contents($pipes[1]);
        fclose($pipes[1]);
        self::assertSame(0, proc_close($process));

        $files = array_unique([...explode("\0", rtrim($listed, "\0")), 'bin/build.sh']);
        foreach ($files as $file) {
            if (!is_file($from . '/' . $file)) {
                continue;
            }
            if (!is_dir(dirname($to . '/' . $file))) {
                mkdir(dirname($to . '/' . $file), 0o700, true);
            }
            copy($from . '/' . $file, $to . '/' . $file);
        }
    }

    /**
     * @return list<string> sorted names in a folder
     */
    private static function entries(string $path): array
    {
        $entries = array_values(array_diff(scandir($path) ?: [], ['.', '..']));
        sort($entries);

        return $entries;
    }

    private static function remove(string $path): void
    {
        if (is_dir($path) && !is_link($path)) {
            @chmod($path, 0o700);
            foreach (scandir($path) ?: [] as $entry) {
                if ($entry !== '.' && $entry !== '..') {
                    self::remove($path . '/' . $entry);
                }
            }
            rmdir($path);
        } elseif (file_exists($path) || is_link($path)) {
            unlink($path);
        }
    }
}
