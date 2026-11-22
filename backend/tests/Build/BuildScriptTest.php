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
            mkdir(self::$root . '/tmp', 0o700);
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
        self::assertMatchesRegularExpression('/^Warning: building HEAD \(' . self::$sha . '\); uncommitted or untracked changes are not included\.$/m', self::$output);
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
        $repo = self::privateFixture();
        file_put_contents($repo . '/backend/VERSION', "9.9.9\n");
        self::git(['tag', 'backend-v9.9.9'], $repo);
        $target = self::$root . '/out-version-edit';

        [$exit, $output] = self::build($target, [], $repo);

        self::assertSame(0, $exit, $output);
        self::assertSame(self::$version . '+' . self::$sha . "\n", file_get_contents($target . '/version.txt'));
    }

    public function testANonEmptyTargetIsRefused(): void
    {
        $target = self::$root . '/out-full';
        mkdir($target);
        file_put_contents($target . '/keep.txt', 'x');

        [$exit, $output] = self::build($target);

        self::assertNotSame(0, $exit);
        self::assertSame(['keep.txt'], self::entries($target));
        self::assertStringContainsString('not empty', $output);
    }

    public function testAMissingTargetArgumentIsRefused(): void
    {
        [$exit, $output] = self::build(null);

        self::assertNotSame(0, $exit);
        self::assertStringContainsString('bin/build.sh <target>', $output);
    }

    public function testATagOnAnOlderCommitDoesNotCount(): void
    {
        $old = self::git(['rev-parse', 'HEAD']);

        try {
            self::git(['tag', 'backend-v' . self::$version]);
            self::git(['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'y']);
            $new = self::git(['rev-parse', '--short=7', 'HEAD']);
            $target = self::$root . '/out-older-tag';
            [$exit, $output] = self::build($target);
            self::assertSame(0, $exit, $output);
            self::assertSame(self::$version . '+' . $new . "\n", file_get_contents($target . '/version.txt'));
        } finally {
            self::git(['reset', '-q', $old]);
            self::gitQuietly(['tag', '-d', 'backend-v' . self::$version]);
        }
    }

    public function testOnlyTheExactTagNameCounts(): void
    {
        try {
            self::git(['tag', 'backend-v' . self::$version . '-rc1']);
            $target = self::$root . '/out-rc';
            [$exit, $output] = self::build($target);
            self::assertSame(0, $exit, $output);
            self::assertSame(self::$version . '+' . self::$sha . "\n", file_get_contents($target . '/version.txt'));
        } finally {
            self::gitQuietly(['tag', '-d', 'backend-v' . self::$version . '-rc1']);
        }
    }

    public function testACleanTreePrintsNoWarning(): void
    {
        $repo = self::privateFixture();
        self::git(['stash', '-u', '-q'], $repo);
        self::assertSame('', self::git(['status', '--porcelain'], $repo));

        [$exit, $output] = self::build(self::$root . '/out-clean', self::stubEnvironment('mkdir -p vendor && touch vendor/autoload.php'), $repo);

        self::assertSame(0, $exit, $output);
        self::assertStringNotContainsString('Warning:', $output);
    }

    public function testAnExistingEmptyTargetIsAccepted(): void
    {
        $target = self::$root . '/out-empty';
        mkdir($target);

        [$exit, $output] = self::build($target, self::stubEnvironment('mkdir -p vendor && touch vendor/autoload.php'));

        self::assertSame(0, $exit, $output);
        self::assertFileExists($target . '/version.txt');
    }

    public function testATargetThatIsAFileIsRefused(): void
    {
        $target = self::$root . '/out-file';
        file_put_contents($target, 'keep');

        [$exit, $output] = self::build($target);

        self::assertNotSame(0, $exit);
        self::assertStringContainsString('is not a folder', $output);
        self::assertSame('keep', file_get_contents($target));
    }

    public function testTwoArgumentsAreRefused(): void
    {
        $first = self::$root . '/out-two-a';
        $second = self::$root . '/out-two-b';

        [$exit, $output] = self::runBuild([$first, $second], self::stubEnvironment('mkdir -p vendor && touch vendor/autoload.php'));

        self::assertNotSame(0, $exit);
        self::assertStringContainsString('Usage:', $output);
        self::assertFileDoesNotExist($first);
        self::assertFileDoesNotExist($second);
    }

    public function testAnEmptyArgumentIsRefused(): void
    {
        [$exit, $output] = self::runBuild([''], self::stubEnvironment('mkdir -p vendor && touch vendor/autoload.php'));

        self::assertNotSame(0, $exit);
        self::assertStringContainsString('Usage:', $output);
        self::assertSame([], self::entries(self::$root . '/tmp'));
    }

    public function testWithoutGitTheBuildFails(): void
    {
        $bin = self::$root . '/nogit-bin';
        mkdir($bin);
        // The tools the script needs apart from git (some only after its git check), so that the missing git is the one
        // thing that fails the build; a tool missing on this machine fails the test.
        foreach (['bash', 'php', 'composer', 'dirname', 'mktemp', 'rm', 'ls', 'mkdir', 'tr', 'tar', 'cp', 'find', 'chmod', 'sed'] as $tool) {
            $found = self::which($tool);
            self::assertNotNull($found, 'the test needs the tool "' . $tool . '" on the PATH');
            symlink($found, $bin . '/' . $tool);
        }
        $target = self::$root . '/out-nogit';

        [$exit, $output] = self::build($target, ['PATH' => $bin]);

        self::assertNotSame(0, $exit);
        self::assertStringContainsString('git not found', $output);
        self::assertFileDoesNotExist($target);
    }

    public function testTheBuildLeavesNoTraces(): void
    {
        self::assertDirectoryDoesNotExist(self::$backend . '/vendor');
        $before = self::entries(self::$root . '/tmp');

        // The stub composer notes the build's temporary folder (its working directory) outside of tmp/.
        $note = self::$root . '/build-folder-note';
        [$exit, $output] = self::build(
            self::$root . '/out-traces',
            self::stubEnvironment('printf %s "$PWD" > ' . escapeshellarg($note) . ' && mkdir -p vendor && touch vendor/autoload.php'),
        );

        self::assertSame(0, $exit, $output);
        self::assertDirectoryDoesNotExist(self::$backend . '/vendor');
        $buildFolder = (string) file_get_contents($note);
        self::assertStringStartsWith(self::$root . '/tmp/', $buildFolder, 'the build works inside the temporary folder');
        self::assertDirectoryDoesNotExist($buildFolder);
        $after = self::entries(self::$root . '/tmp');
        self::assertSame([], array_values(array_diff($after, $before)), 'the build adds no entry');
        self::assertSame($before, $after);
    }

    public function testASymlinkInAShippedPathFailsTheBuild(): void
    {
        $old = self::git(['rev-parse', 'HEAD']);
        $link = self::$backend . '/public/link.php';

        try {
            symlink('index.php', $link);
            self::git(['add', 'backend/public/link.php']);
            self::git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'link']);
            [$exit, $output] = self::build(self::$root . '/out-link', self::stubEnvironment('mkdir -p vendor && touch vendor/autoload.php'));
            self::assertNotSame(0, $exit);
            self::assertStringContainsString("symbolic links must not ship:\n  public/link.php\n", $output);
            self::assertStringNotContainsString(self::$root . '/tmp', $output);
        } finally {
            self::git(['reset', '-q', $old]);
            if (is_link($link)) {
                unlink($link);
            }
        }
    }

    public function testASymlinkedTopLevelFileFailsTheBuild(): void
    {
        $old = self::git(['rev-parse', 'HEAD']);
        $file = self::$backend . '/.htaccess';
        $committed = (string) file_get_contents($file);
        $target = self::$root . '/out-toplink';

        try {
            unlink($file);
            symlink('public/index.php', $file);
            self::git(['add', 'backend/.htaccess']);
            self::git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'htaccess link']);
            [$exit, $output] = self::build($target, self::stubEnvironment('mkdir -p vendor && touch vendor/autoload.php'));
            self::assertNotSame(0, $exit);
            self::assertStringContainsString("symbolic links must not ship:\n  .htaccess\n", $output);
            self::assertStringNotContainsString(self::$root . '/tmp', $output);
            self::assertFileDoesNotExist($target . '/.htaccess');
        } finally {
            self::git(['reset', '-q', $old]);
            if (is_link($file)) {
                unlink($file);
            }
            file_put_contents($file, $committed);
        }
    }

    public function testAnUntrackedFileAloneWarns(): void
    {
        $repo = self::privateFixture();
        self::git(['stash', '-q'], $repo);
        self::assertNotSame('', self::git(['stash', 'list'], $repo), 'git stash stashed nothing');
        self::assertTrue(str_contains(self::git(['status', '--porcelain'], $repo), '?? backend/public/probe.php'));

        [$exit, $output] = self::build(self::$root . '/out-untracked', self::stubEnvironment('mkdir -p vendor && touch vendor/autoload.php'), $repo);

        self::assertSame(0, $exit, $output);
        self::assertMatchesRegularExpression('/^Warning: building HEAD \(' . self::$sha . '\); uncommitted or untracked changes are not included\.$/m', $output);
    }

    /**
     * @return array<string, array{string, string}> stub composer body, path the output must name
     */
    public static function postBuildFailures(): array
    {
        return [
            'phpunit' => ['mkdir -p vendor/phpunit && touch vendor/autoload.php', 'vendor/phpunit'],
            'phpstan' => ['mkdir -p vendor/phpstan && touch vendor/autoload.php', 'vendor/phpstan'],
            'friendsofphp' => ['mkdir -p vendor/friendsofphp && touch vendor/autoload.php', 'vendor/friendsofphp'],
            'vendor link' => ['mkdir -p vendor && touch vendor/autoload.php && ln -s autoload.php vendor/link.php', 'vendor/link.php'],
            'no autoload' => ['mkdir -p vendor', 'vendor/autoload.php'],
        ];
    }

    #[\PHPUnit\Framework\Attributes\DataProvider('postBuildFailures')]
    public function testAPostBuildCheckFailureFailsTheBuild(string $composerBody, string $path): void
    {
        [$exit, $output] = self::build(self::$root . '/out-check-' . bin2hex(random_bytes(4)), self::stubEnvironment($composerBody));

        self::assertNotSame(0, $exit);
        self::assertStringContainsString($path, $output);
        self::assertStringContainsString('Do not upload', $output);
    }

    /**
     * @param array<string, string> $environment replaces entries of environment()
     * @param string|null $repo a privateFixture(); the shared fixture when null
     * @return array{0: int, 1: string} exit code, standard output and standard error
     */
    private static function build(?string $target, array $environment = [], ?string $repo = null): array
    {
        return self::runBuild($target === null ? [] : [$target], $environment, $repo);
    }

    /**
     * @param list<string> $arguments
     * @param array<string, string> $environment replaces entries of environment()
     * @param string|null $repo a privateFixture(); the shared fixture when null
     * @return array{0: int, 1: string} exit code, standard output and standard error
     */
    private static function runBuild(array $arguments, array $environment = [], ?string $repo = null): array
    {
        $repo ??= self::$root . '/repo';
        $errors = (string) tempnam(sys_get_temp_dir(), 'ctps-stderr-');
        $command = ['bash', $repo . '/backend/bin/build.sh', ...$arguments];
        $process = proc_open($command, [1 => ['pipe', 'w'], 2 => ['file', $errors, 'w']], $pipes, $repo, [...self::environment(), ...$environment]);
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
            'TMPDIR' => self::$root . '/tmp',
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
     * A PATH with a stub `composer` first: a bash script that runs in the build folder and does what the body says.
     *
     * @return array<string, string>
     */
    private static function stubEnvironment(string $composerBody): array
    {
        $folder = self::$root . '/stub-' . bin2hex(random_bytes(4));
        mkdir($folder);
        file_put_contents($folder . '/composer', "#!/bin/bash\nset -e\n" . $composerBody . "\n");
        chmod($folder . '/composer', 0o700);

        return ['PATH' => $folder . ':' . (string) getenv('PATH')];
    }

    /**
     * A copy of the fixture repository (with its uncommitted extras) for a test that changes the repository, so no
     * test depends on another one's clean-up. Removed with the whole root.
     *
     * @return string the repository folder (the backend is in its backend/ folder)
     */
    private static function privateFixture(): string
    {
        $copy = self::$root . '/private-' . bin2hex(random_bytes(4));
        self::copyTree(self::$root . '/repo', $copy);

        return $copy;
    }

    private static function copyTree(string $from, string $to): void
    {
        mkdir($to, 0o700);
        foreach (self::entries($from) as $entry) {
            $source = $from . '/' . $entry;
            if (is_link($source)) {
                symlink((string) readlink($source), $to . '/' . $entry);
            } elseif (is_dir($source)) {
                self::copyTree($source, $to . '/' . $entry);
            } else {
                copy($source, $to . '/' . $entry);
                chmod($to . '/' . $entry, fileperms($source) & 0o777);
            }
        }
    }

    private static function which(string $tool): ?string
    {
        foreach (explode(':', (string) getenv('PATH')) as $folder) {
            if ($folder !== '' && is_file($folder . '/' . $tool) && is_executable($folder . '/' . $tool)) {
                return $folder . '/' . $tool;
            }
        }

        return null;
    }

    /**
     * Like git(), but a failing command is fine (clean-up).
     *
     * @param list<string> $arguments
     */
    private static function gitQuietly(array $arguments): void
    {
        $process = proc_open(['git', ...$arguments], [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes, self::$root . '/repo', self::environment());
        if (is_resource($process)) {
            proc_close($process);
        }
    }

    /**
     * @param list<string> $arguments
     * @param string|null $repo a privateFixture(); the shared fixture when null
     * @return string trimmed standard output
     */
    private static function git(array $arguments, ?string $repo = null): string
    {
        $process = proc_open(['git', ...$arguments], [1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes, $repo ?? self::$root . '/repo', self::environment());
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
        $process = proc_open(['git', 'ls-files', '-z'], [1 => ['pipe', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes, $from, self::environment());
        self::assertIsResource($process);
        $listed = (string) stream_get_contents($pipes[1]);
        fclose($pipes[1]);
        self::assertSame(0, proc_close($process));

        $files = array_unique([...explode("\0", rtrim($listed, "\0")), 'bin/build.sh']);
        foreach ($files as $file) {
            if (!is_file($from . '/' . $file) && !is_link($from . '/' . $file)) {
                continue;
            }
            if (!is_dir(dirname($to . '/' . $file))) {
                mkdir(dirname($to . '/' . $file), 0o700, true);
            }
            if (is_link($from . '/' . $file)) {
                symlink((string) readlink($from . '/' . $file), $to . '/' . $file);

                continue;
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
