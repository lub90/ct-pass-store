<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Infrastructure\Setup;

use CtPassStore\Application\Exception\AlreadyConfiguredException;
use CtPassStore\Application\Exception\ConfigurationException;
use CtPassStore\Config\BackendConfig;
use CtPassStore\Infrastructure\Setup\CredentialsWriter;
use CtPassStore\Tests\Support\PhpProcess;
use CtPassStore\Tests\Support\TempDir;
use PHPUnit\Framework\TestCase;

/**
 * Catalog SU-10 (content and mode), SU-11 (existing file, parallel writes), SU-12 (failures, folders): the
 * credentials writer of spec 4.10 rule 7.
 */
final class CredentialsWriterTest extends TestCase
{
    private string $root;
    private string $config;

    protected function setUp(): void
    {
        $this->root = sys_get_temp_dir() . '/ctps-writer-' . bin2hex(random_bytes(6));
        $this->config = $this->root . '/config';
        mkdir($this->root, 0o700);
        mkdir($this->config, 0o700);
    }

    protected function tearDown(): void
    {
        @chmod($this->config, 0o700);
        TempDir::remove($this->root);
        self::assertDirectoryDoesNotExist($this->root);
    }

    /**
     * @return array<string, string>
     */
    private static function values(string $secret = 'client-secret'): array
    {
        return [
            'CT_API_URL' => 'https://example.church.tools/api',
            'CT_API_TOKEN' => 'service-token',
            'OAUTH_CLIENT_ID' => 'client-id',
            'OAUTH_CLIENT_SECRET' => $secret,
            'JWT_SECRET' => str_repeat('j', 64),
            'CLEANUP_TOKEN' => str_repeat('c', 64),
        ];
    }

    private function skipAsRoot(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            self::markTestSkipped('Permissions are not enforced for root.');
        }
    }

    /**
     * @return list<string> names in config/ without . and ..
     */
    private function names(): array
    {
        return array_values(array_diff(scandir($this->config) ?: [], ['.', '..']));
    }

    public function testWrittenFileLoadsThroughBackendConfig(): void
    {
        $values = self::values();

        (new CredentialsWriter($this->config))->write($values);

        $loaded = require $this->config . '/credentials.php';
        self::assertSame($values, $loaded);
        $config = BackendConfig::fromArray($loaded, $this->config . '/credentials.php', $this->root . '/cache');
        self::assertSame('https://example.church.tools/api', $config->apiUrl);
    }

    public function testSpecialCharactersRoundTrip(): void
    {
        $secret = "a'b\\c?><?php echo 1; \$x\n\u{00e4}\u{1F511}";

        (new CredentialsWriter($this->config))->write(self::values($secret));

        $loaded = require $this->config . '/credentials.php';
        self::assertSame($secret, $loaded['OAUTH_CLIENT_SECRET']);
        $tokens = token_get_all((string) file_get_contents($this->config . '/credentials.php'));
        foreach ($tokens as $token) {
            self::assertFalse(is_array($token) && $token[0] === T_ECHO, 'echo outside a string');
        }
    }

    public function testFileModeIs600(): void
    {
        (new CredentialsWriter($this->config))->write(self::values());

        clearstatcache();
        self::assertSame('0600', substr(sprintf('%o', fileperms($this->config . '/credentials.php')), -4));
    }

    public function testLeavesOnlyTheCredentialsAndTheLockFile(): void
    {
        (new CredentialsWriter($this->config))->write(self::values());

        $names = $this->names();
        sort($names);
        self::assertSame(['.setup.lock', 'credentials.php'], $names);
    }

    public function testExistingFileThrowsAlreadyConfigured(): void
    {
        file_put_contents($this->config . '/credentials.php', "<?php return ['kept' => true];\n");

        try {
            (new CredentialsWriter($this->config))->write(self::values());
            self::fail('AlreadyConfiguredException expected');
        } catch (AlreadyConfiguredException $e) {
            self::assertStringContainsString('delete config/credentials.php over SFTP (or FTPS)', $e->getMessage());
        }

        self::assertSame("<?php return ['kept' => true];\n", file_get_contents($this->config . '/credentials.php'));
        $names = $this->names();
        sort($names);
        self::assertSame(['.setup.lock', 'credentials.php'], $names, 'no temp file is left');
    }

    public function testParallelWritesHaveOneWinner(): void
    {
        if (!function_exists('pcntl_fork')) {
            self::markTestSkipped('pcntl is needed to start two writers at the same moment.');
        }
        $launcher = $this->root . '/launcher.php';
        file_put_contents($launcher, sprintf(
            '<?php require %s; $dir = %s; $start = microtime(true) + 0.3; $pids = [];'
            . ' foreach ([1, 2] as $i) { $pid = pcntl_fork(); if ($pid === 0) {'
            . '   while (microtime(true) < $start) {}'
            . '   try { (new CtPassStore\Infrastructure\Setup\CredentialsWriter($dir))->write(["JWT_SECRET" => "w$i"]); $r = "ok"; }'
            . '   catch (CtPassStore\Application\Exception\AlreadyConfiguredException) { $r = "already"; }'
            . '   catch (Throwable $e) { $r = "error " . $e->getMessage(); }'
            . '   echo $r, "\n"; exit(0); } $pids[] = $pid; }'
            . ' foreach ($pids as $pid) { pcntl_waitpid($pid, $status); }',
            var_export(dirname(__DIR__, 4) . '/vendor/autoload.php', true),
            var_export($this->config, true),
        ));

        $result = PhpProcess::run([$launcher], ['PATH' => (string) getenv('PATH')], $this->root);

        $lines = array_filter(explode("\n", trim($result['output'])));
        sort($lines);
        self::assertSame(['already', 'ok'], $lines, $result['output']);
        self::assertFileExists($this->config . '/credentials.php');
        unlink($launcher);
    }

    public function testExistingFileThatLooksAbsentIsNotOverwritten(): void
    {
        // A dangling symlink: file_exists() says false, but the name is taken. A plain rename would replace it.
        symlink($this->root . '/nowhere', $this->config . '/credentials.php');

        try {
            (new CredentialsWriter($this->config))->write(self::values());
            self::fail('AlreadyConfiguredException expected');
        } catch (AlreadyConfiguredException) {
        }

        self::assertTrue(is_link($this->config . '/credentials.php'));
        $names = $this->names();
        sort($names);
        self::assertSame(['.setup.lock', 'credentials.php'], $names, 'no temp file is left');
    }

    public function testFailedWriteLeavesNoTempFile(): void
    {
        $this->skipAsRoot();
        touch($this->config . '/.setup.lock');
        chmod($this->config, 0o500);

        try {
            (new CredentialsWriter($this->config))->write(self::values());
            self::fail('ConfigurationException expected');
        } catch (ConfigurationException $e) {
            self::assertStringContainsString('config/', $e->getMessage());
            self::assertStringNotContainsString($this->root, $e->getMessage());
        }

        chmod($this->config, 0o700);
        self::assertSame(['.setup.lock'], $this->names());
    }

    public function testNothingIsWrittenToTheSystemTempFolderWhenConfigIsNotWritable(): void
    {
        // tempnam() falls back to the system temp folder when config/ is read-only. A child process with its own temp
        // folder and unlink() disabled keeps whatever the writer leaves there, so content that was written shows.
        $this->skipAsRoot();
        touch($this->config . '/.setup.lock');
        chmod($this->config, 0o500);
        mkdir($this->root . '/tmp', 0o700);
        $script = $this->root . '/child.php';
        file_put_contents($script, sprintf(
            '<?php require %s; try { (new CtPassStore\Infrastructure\Setup\CredentialsWriter(%s))->write(["JWT_SECRET" => "child-secret"]); }'
            . ' catch (Throwable) {}',
            var_export(dirname(__DIR__, 4) . '/vendor/autoload.php', true),
            var_export($this->config, true),
        ));

        PhpProcess::run(['-d', 'disable_functions=unlink', $script], ['PATH' => (string) getenv('PATH'), 'TMPDIR' => $this->root . '/tmp'], $this->root);

        chmod($this->config, 0o700);
        $leftovers = glob($this->root . '/tmp/.credentials-*') ?: [];
        self::assertNotSame([], $leftovers, 'the child must have reached the fallback or the test proves nothing');
        foreach ($leftovers as $file) {
            self::assertSame('', (string) file_get_contents($file), 'no secret may reach the system temp folder');
            unlink($file);
        }
        rmdir($this->root . '/tmp');
        unlink($script);
        self::assertSame(['.setup.lock'], $this->names());
    }

    public function testUntraversableConfigFolderFailsWithoutWriting(): void
    {
        $this->skipAsRoot();
        chmod($this->config, 0o600);

        try {
            (new CredentialsWriter($this->config))->write(self::values());
            self::fail('ConfigurationException expected');
        } catch (ConfigurationException $e) {
            self::assertStringContainsString('config/', $e->getMessage());
        }

        chmod($this->config, 0o700);
        self::assertSame([], $this->names(), 'nothing was written, not even the lock file');
    }

    public function testFolderWithoutReadRightStillWritesOnceAndRefusesTheSecondTime(): void
    {
        // Mode 300 can be entered and written to but not listed; PHP sees the file by name, so nothing is overwritten.
        $this->skipAsRoot();
        $writer = new CredentialsWriter($this->config);
        chmod($this->config, 0o300);

        try {
            $writer->write(self::values());
            $this->expectException(AlreadyConfiguredException::class);
            $writer->write(self::values('other'));
        } finally {
            chmod($this->config, 0o700);
            self::assertSame(self::values(), require $this->config . '/credentials.php');
        }
    }

    public function testEnsureFolderUses700(): void
    {
        $previous = umask(0);
        try {
            (new CredentialsWriter($this->config))->ensureFolder($this->root . '/cache');
        } finally {
            umask($previous);
        }

        clearstatcache();
        self::assertSame('0700', substr(sprintf('%o', fileperms($this->root . '/cache')), -4));
    }

    public function testEnsureFolderThatCantBeCreatedSaysHowToCreateIt(): void
    {
        $this->skipAsRoot();
        mkdir($this->root . '/parent', 0o500);

        try {
            (new CredentialsWriter($this->config))->ensureFolder($this->root . '/parent/cache');
            self::fail('ConfigurationException expected');
        } catch (ConfigurationException $e) {
            self::assertSame("cache/ can't be created. Create it over SFTP (or FTPS), writable for the PHP user.", $e->getMessage());
        } finally {
            chmod($this->root . '/parent', 0o700);
        }
    }

    public function testEnsureFolderKeepsAnExistingFolderAsIs(): void
    {
        mkdir($this->root . '/logs', 0o750);

        (new CredentialsWriter($this->config))->ensureFolder($this->root . '/logs');

        clearstatcache();
        self::assertSame('0750', substr(sprintf('%o', fileperms($this->root . '/logs')), -4));
    }
}
