<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Config;

use CtPassStore\Application\Cleanup\CleanupCooldown;
use CtPassStore\Application\Exception\ConfigurationException;
use CtPassStore\Config\Tuning;
use CtPassStore\Http\Controller\CleanupController;
use CtPassStore\Infrastructure\ChurchTools\CachedPersonDirectory;
use CtPassStore\Infrastructure\Kv\KvSettingsRepository;
use CtPassStore\Tests\Support\PhpProcess;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class TuningTest extends TestCase
{
    private const PROPERTIES = [
        'CT_TIMEOUT_SECONDS' => 'ctTimeoutSeconds',
        'SETTINGS_CACHE_SECONDS' => 'settingsCacheSeconds',
        'KV_IDS_CACHE_SECONDS' => 'kvIdsCacheSeconds',
        'PERSON_CACHE_SECONDS' => 'personCacheSeconds',
        'CLEANUP_DEADLINE_SECONDS' => 'cleanupDeadlineSeconds',
        'CLEANUP_COOLDOWN_SECONDS' => 'cleanupCooldownSeconds',
    ];

    /** @var list<string> */
    private array $tempFiles = [];

    protected function tearDown(): void
    {
        foreach ($this->tempFiles as $file) {
            @chmod($file, 0o600);
            @unlink($file);
        }
    }

    public function testDefaultsMatchTheTable(): void
    {
        $tuning = Tuning::defaults();

        self::assertSame(5, $tuning->ctTimeoutSeconds);
        self::assertSame(300, $tuning->settingsCacheSeconds);
        self::assertSame(3600, $tuning->kvIdsCacheSeconds);
        self::assertSame(600, $tuning->personCacheSeconds);
        self::assertSame(20, $tuning->cleanupDeadlineSeconds);
        self::assertSame(600, $tuning->cleanupCooldownSeconds);
        self::assertSame([], $tuning->overrides());
    }

    public function testRangesMatchTheTable(): void
    {
        self::assertSame([
            'CT_TIMEOUT_SECONDS' => ['default' => 5, 'min' => 2, 'max' => 15],
            'SETTINGS_CACHE_SECONDS' => ['default' => 300, 'min' => 30, 'max' => 300],
            'KV_IDS_CACHE_SECONDS' => ['default' => 3600, 'min' => 300, 'max' => 86400],
            'PERSON_CACHE_SECONDS' => ['default' => 600, 'min' => 60, 'max' => 600],
            'CLEANUP_DEADLINE_SECONDS' => ['default' => 20, 'min' => 5, 'max' => 20],
            'CLEANUP_COOLDOWN_SECONDS' => ['default' => 600, 'min' => 600, 'max' => 3600],
        ], Tuning::RANGES);
    }

    public function testRangesMatchTheGuardsOfTheClasses(): void
    {
        self::assertSame(KvSettingsRepository::MAX_CACHE_SECONDS, Tuning::RANGES['SETTINGS_CACHE_SECONDS']['max']);
        self::assertSame(KvSettingsRepository::MAX_CACHE_SECONDS, Tuning::RANGES['SETTINGS_CACHE_SECONDS']['default']);
        self::assertSame(CachedPersonDirectory::MAX_TTL_SECONDS, Tuning::RANGES['PERSON_CACHE_SECONDS']['max']);
        self::assertSame(CachedPersonDirectory::MAX_TTL_SECONDS, Tuning::RANGES['PERSON_CACHE_SECONDS']['default']);
        self::assertSame(CleanupCooldown::MIN_SECONDS, Tuning::RANGES['CLEANUP_COOLDOWN_SECONDS']['min']);
        self::assertSame(CleanupCooldown::MIN_SECONDS, Tuning::RANGES['CLEANUP_COOLDOWN_SECONDS']['default']);
        self::assertSame(CleanupController::MAX_DEADLINE_SECONDS, Tuning::RANGES['CLEANUP_DEADLINE_SECONDS']['max']);
        self::assertSame(CleanupController::MAX_DEADLINE_SECONDS, Tuning::RANGES['CLEANUP_DEADLINE_SECONDS']['default']);
    }

    public function testEmptyArrayGivesDefaults(): void
    {
        self::assertEquals(Tuning::defaults(), Tuning::fromArray([]));
    }

    /**
     * @return iterable<string, array{string, int}>
     */
    public static function bounds(): iterable
    {
        foreach (Tuning::RANGES as $key => $range) {
            yield "$key min" => [$key, $range['min']];
            yield "$key max" => [$key, $range['max']];
        }
    }

    #[DataProvider('bounds')]
    public function testBoundsAreAccepted(string $key, int $bound): void
    {
        $tuning = Tuning::fromArray([$key => $bound]);

        $property = self::PROPERTIES[$key];
        self::assertSame($bound, $tuning->$property);
        foreach (self::PROPERTIES as $otherKey => $otherProperty) {
            if ($otherKey !== $key) {
                self::assertSame(Tuning::RANGES[$otherKey]['default'], $tuning->$otherProperty);
            }
        }
    }

    /**
     * @return iterable<string, array{string, int}>
     */
    public static function outOfRange(): iterable
    {
        foreach (Tuning::RANGES as $key => $range) {
            yield "$key below" => [$key, $range['min'] - 1];
            yield "$key above" => [$key, $range['max'] + 1];
        }
    }

    #[DataProvider('outOfRange')]
    public function testOutOfRangeIsRejected(string $key, int $value): void
    {
        ['default' => $default, 'min' => $min, 'max' => $max] = Tuning::RANGES[$key];

        $this->expectException(ConfigurationException::class);
        $this->expectExceptionMessage("$key in config/tuning.php must be between $min and $max (default $default).");
        Tuning::fromArray([$key => $value]);
    }

    /**
     * @return iterable<string, array{mixed}>
     */
    public static function nonIntegers(): iterable
    {
        yield 'numeric string' => ['300'];
        yield 'float' => [300.0];
        yield 'bool' => [true];
        yield 'null' => [null];
        yield 'array' => [[]];
    }

    #[DataProvider('nonIntegers')]
    public function testNonIntegersAreRejected(mixed $value): void
    {
        try {
            Tuning::fromArray(['SETTINGS_CACHE_SECONDS' => $value]);
            self::fail('Expected a ConfigurationException.');
        } catch (ConfigurationException $e) {
            self::assertSame('SETTINGS_CACHE_SECONDS in config/tuning.php must be a whole number of seconds.', $e->getMessage());
        }
    }

    /**
     * @return iterable<string, array{mixed}>
     */
    public static function nonArrays(): iterable
    {
        yield 'int' => [1];
        yield 'string' => ['x'];
        yield 'null' => [null];
    }

    #[DataProvider('nonArrays')]
    public function testNonArrayIsRejected(mixed $value): void
    {
        $this->expectException(ConfigurationException::class);
        $this->expectExceptionMessage('config/tuning.php must return an array.');
        Tuning::fromArray($value);
    }

    /**
     * @return iterable<string, array{array<mixed>, string}>
     */
    public static function unknownKeys(): iterable
    {
        $hidden = "Unknown key in config/tuning.php (not shown: it isn't an upper-case name).";
        yield 'upper-case name is shown' => [['FOO' => 1], 'Unknown key FOO in config/tuning.php.'];
        yield 'lower case' => [['ct_timeout_seconds' => 5], $hidden];
        yield 'trailing space' => [['CT_TIMEOUT_SECONDS ' => 5], $hidden];
        yield 'control character' => [["A\nB" => 5], $hidden];
        yield 'list entry' => [[5], $hidden];
        yield 'too long' => [[str_repeat('A', 65) => 5], $hidden];
        yield 'trailing newline' => [["FOO\n" => 1], $hidden];
        yield 'known name with trailing newline' => [["CT_TIMEOUT_SECONDS\n" => 5], $hidden];
        yield 'empty' => [['' => 1], $hidden];
    }

    /**
     * @param array<mixed> $values
     */
    #[DataProvider('unknownKeys')]
    public function testUnknownKeysAreRejected(array $values, string $message): void
    {
        try {
            Tuning::fromArray($values);
            self::fail('Expected a ConfigurationException.');
        } catch (ConfigurationException $e) {
            self::assertSame($message, $e->getMessage());
            if (str_starts_with($message, 'Unknown key in')) {
                self::assertStringNotContainsString("\n", $e->getMessage());
            }
        }
    }

    public function testTheFirstProblemWins(): void
    {
        $this->expectException(ConfigurationException::class);
        $this->expectExceptionMessage('Unknown key FOO in config/tuning.php.');
        Tuning::fromArray(['FOO' => 1, 'CT_TIMEOUT_SECONDS' => 99]);
    }

    public function testOverridesListsChangedValues(): void
    {
        $tuning = Tuning::fromArray(['PERSON_CACHE_SECONDS' => 300, 'CT_TIMEOUT_SECONDS' => 5]);

        self::assertSame(['PERSON_CACHE_SECONDS' => ['value' => 300, 'default' => 600]], $tuning->overrides());
    }

    public function testOverridesKeepTheOrderOfTheTable(): void
    {
        $tuning = Tuning::fromArray(['CLEANUP_COOLDOWN_SECONDS' => 900, 'CT_TIMEOUT_SECONDS' => 3]);

        self::assertSame(['CT_TIMEOUT_SECONDS', 'CLEANUP_COOLDOWN_SECONDS'], array_keys($tuning->overrides()));
    }

    public function testMissingFileGivesDefaults(): void
    {
        self::assertEquals(Tuning::defaults(), Tuning::load('/nonexistent/tuning.php'));
    }

    public function testAValidFileIsLoaded(): void
    {
        $path = $this->tempFile("<?php return ['CT_TIMEOUT_SECONDS' => 9];");

        self::assertSame(9, Tuning::load($path)->ctTimeoutSeconds);
    }

    public function testUnreadableFileIsRejected(): void
    {
        if (!function_exists('posix_geteuid') || posix_geteuid() === 0) {
            self::markTestSkipped('Needs a non-root user with ext-posix to make a file unreadable.');
        }
        $path = $this->tempFile('<?php return [];');
        chmod($path, 0o000);

        $this->expectException(ConfigurationException::class);
        $this->expectExceptionMessage('config/tuning.php is not readable by PHP.');
        Tuning::load($path);
    }

    /**
     * @return iterable<string, array{string}>
     */
    public static function brokenFiles(): iterable
    {
        yield 'syntax error' => ['<?php return ['];
        yield 'exception' => ["<?php throw new RuntimeException('secret-value');"];
    }

    #[DataProvider('brokenFiles')]
    public function testAFileThatFailsToLoadIsAConfigurationError(string $code): void
    {
        $path = $this->tempFile($code);
        $level = ob_get_level();

        try {
            Tuning::load($path);
            self::fail('Expected a ConfigurationException.');
        } catch (ConfigurationException $e) {
            self::assertSame("config/tuning.php can't be loaded (a syntax or runtime error in the file).", $e->getMessage());
            self::assertStringNotContainsString('secret-value', $e->getMessage());
            self::assertSame($level, ob_get_level());
        }
    }

    public function testOutputOfTheFileIsDiscarded(): void
    {
        $path = $this->tempFile("\xEF\xBB\xBF\n<?php echo 'noise'; return [];");
        $this->expectOutputString('');
        $level = ob_get_level();

        $tuning = Tuning::load($path);

        self::assertEquals(Tuning::defaults(), $tuning);
        self::assertSame($level, ob_get_level());
    }

    public function testTheFileCannotSeeTheLoadersScope(): void
    {
        $path = $this->tempFile("<?php return isset(\$path) || isset(\$this) ? ['CT_TIMEOUT_SECONDS' => 3] : ['CT_TIMEOUT_SECONDS' => 7];");

        self::assertSame(7, Tuning::load($path)->ctTimeoutSeconds);
    }

    public function testOutputIsDiscardedWhenTheFileOpensABuffer(): void
    {
        $path = $this->tempFile("<?php echo 'a'; ob_start(); echo 'b'; return [];");
        $this->expectOutputString('');
        $level = ob_get_level();

        self::assertEquals(Tuning::defaults(), Tuning::load($path));
        self::assertSame($level, ob_get_level());
    }

    public function testClosingTheLoadersBufferDoesNotCloseTheCallers(): void
    {
        $path = $this->tempFile("<?php ob_end_clean(); echo 'c'; return [];");
        // The operator is trusted: once the file removed the loader's buffer nothing can capture its output, so it
        // reaches the caller's buffer. Only the level and the absence of an error matter here.
        $this->expectOutputString('c');
        $level = ob_get_level();

        Tuning::load($path);

        self::assertSame($level, ob_get_level());
    }

    public function testAnUnremovableBufferInTheFileDoesNotHangTheLoader(): void
    {
        // Runs in a process of its own: a buffer nobody can remove would stay in PHPUnit's process and hang it, and
        // a loader that loops on it would hang the suite, so the child gets an execution time limit.
        $path = $this->tempFile('<?php ob_start(null, 0, 0); return [];');
        $script = $this->tempFile(
            '<?php require ' . var_export(dirname(__DIR__, 3) . '/vendor/autoload.php', true) . ';'
            . ' $level = ob_get_level();'
            . ' $tuning = \\CtPassStore\\Config\\Tuning::load($argv[1]);'
            . ' fwrite(STDERR, "loaded " . $tuning->ctTimeoutSeconds . " " . (ob_get_level() - $level));',
        );

        // max_execution_time stops a looping loader with a fatal error (exit 255) instead of hanging the suite.
        $result = PhpProcess::run(['-d', 'max_execution_time=5', '-d', 'display_errors=0', $script, $path], [], sys_get_temp_dir());

        // The loader returns (the file's buffer and the loader's own below it stay: two levels above the caller's).
        self::assertSame(0, $result['exit'], substr($result['output'], 0, 500));
        self::assertSame('loaded 5 2', $result['output']);
    }

    /**
     * @return iterable<string, array{string, int, string}> the file, then the exit code and the whole output
     */
    public static function filesWhoseOutputWouldBeFlushed(): iterable
    {
        yield 'exit' => ["noise\n<?php exit(7);", 7, ''];
        yield 'flushed buffer' => ["noise\n<?php ob_flush(); return [];", 0, 'later'];
        yield 'ended buffer' => ["noise\n<?php ob_end_flush(); return [];", 0, 'later'];
    }

    #[DataProvider('filesWhoseOutputWouldBeFlushed')]
    public function testOutputIsDiscardedEvenWhenPhpFlushesTheBuffer(string $code, int $exit, string $output): void
    {
        self::assertSame(['exit' => $exit, 'output' => $output], $this->loadInAProcess($code));
    }

    public function testOutputAfterLoadingSurvivesAnUnremovableBuffer(): void
    {
        // The loader's own buffer stays open below the file's; it must not swallow the response.
        self::assertSame('later', $this->loadInAProcess('<?php ob_start(null, 0, 0); return [];')['output']);
    }

    /**
     * Loads the file in a PHP of its own, which then prints "later".
     *
     * @return array{exit: int, output: string}
     */
    private function loadInAProcess(string $code): array
    {
        $script = $this->tempFile(
            '<?php require ' . var_export(dirname(__DIR__, 3) . '/vendor/autoload.php', true) . ';'
            . ' \\CtPassStore\\Config\\Tuning::load($argv[1]); echo "later";',
        );

        return PhpProcess::run(['-d', 'max_execution_time=5', '-d', 'display_errors=0', $script, $this->tempFile($code)], [], sys_get_temp_dir());
    }

    public function testADirectoryAtThePathIsAConfigurationError(): void
    {
        $directory = sys_get_temp_dir() . '/ctps-tuning-dir-' . bin2hex(random_bytes(6));
        mkdir($directory);
        $warnings = [];
        set_error_handler(static function (int $number, string $message) use (&$warnings): bool {
            $warnings[] = $message;

            return true;
        });
        try {
            Tuning::load($directory);
            self::fail('Expected a ConfigurationException.');
        } catch (ConfigurationException $e) {
            self::assertSame('config/tuning.php is not a regular file.', $e->getMessage());
        } finally {
            restore_error_handler();
            rmdir($directory);
        }
        self::assertSame([], $warnings);
    }

    public function testAFileWithoutReturnIsRejected(): void
    {
        $path = $this->tempFile('<?php $x = 1;');

        $this->expectException(ConfigurationException::class);
        $this->expectExceptionMessage('config/tuning.php must return an array.');
        Tuning::load($path);
    }

    public function testTheConstructorIsPrivate(): void
    {
        self::assertTrue((new \ReflectionMethod(Tuning::class, '__construct'))->isPrivate());
    }

    private function tempFile(string $contents): string
    {
        $path = sys_get_temp_dir() . '/ctps-tuning-' . bin2hex(random_bytes(6)) . '.php';
        file_put_contents($path, $contents);
        $this->tempFiles[] = $path;

        return $path;
    }
}
