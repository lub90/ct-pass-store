<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\LiveInstance;

use CtPassStore\Application\Cleanup\CleanupCooldown;
use CtPassStore\Application\Exception\CleanupTooSoonException;
use CtPassStore\Infrastructure\ChurchTools\CachedPersonDirectory;
use CtPassStore\Infrastructure\Kv\KvSettingsRepository;
use CtPassStore\Infrastructure\Store\FileCooldownStore;
use CtPassStore\Infrastructure\Store\RecordSigner;
use CtPassStore\Infrastructure\Store\SignedFileCache;
use CtPassStore\Infrastructure\Store\SignedFileStore;
use CtPassStore\Tests\Support\FrozenClock;
use CtPassStore\Tests\Support\LiveInstance\LiveSandbox;
use PHPUnit\Framework\TestCase;
use Psr\Log\NullLogger;

/**
 * The live-instance sandbox writes and removes the records the backend itself uses, under the names from `src` (test
 * review M14), and keeps its folder and credentials private. Only the local sandbox folder is touched; nothing is
 * started or sent.
 */
final class LiveSandboxTest extends TestCase
{
    private const SECRET = 'jwt-secret-for-the-live-sandbox-test-0123456789';

    private LiveSandbox $sandbox;

    private FrozenClock $clock;

    protected function setUp(): void
    {
        $this->clock = new FrozenClock();
        $this->sandbox = new LiveSandbox(['JWT_SECRET' => self::SECRET], self::SECRET, $this->clock);
    }

    protected function tearDown(): void
    {
        $this->sandbox->stopAndRemove();
    }

    private function cache(): SignedFileCache
    {
        return new SignedFileCache($this->sandbox->folder . '/cache', new RecordSigner(self::SECRET, SignedFileCache::PURPOSE), $this->clock, new NullLogger());
    }

    private function cooldown(): CleanupCooldown
    {
        return new CleanupCooldown(new FileCooldownStore(new SignedFileStore($this->sandbox->folder . '/cache', self::SECRET, new NullLogger()), new FrozenClock()));
    }

    public function testPlantedSettingsAreTheBackendsSettingsCacheRecord(): void
    {
        $this->sandbox->plantSettings(['backendUrl' => 'https://backend.example.org']);

        self::assertSame(['backendUrl' => 'https://backend.example.org'], $this->cache()->get(KvSettingsRepository::CACHE_SETTINGS));
    }

    /** Planted like the backend's own settings cache: valid for 300 s. */
    public function testPlantedSettingsLastThreeHundredSeconds(): void
    {
        $this->sandbox->plantSettings(['backendUrl' => 'https://backend.example.org']);

        $this->clock->advance(299);
        self::assertNotNull($this->cache()->get(KvSettingsRepository::CACHE_SETTINGS), 'Still valid after 299 s.');
        $this->clock->advance(1);
        self::assertNull($this->cache()->get(KvSettingsRepository::CACHE_SETTINGS), 'Gone after 300 s.');
    }

    public function testClearPersonsCacheRemovesTheBackendsPersonsRecord(): void
    {
        $this->cache()->put(CachedPersonDirectory::RECORD, ['seeded' => true], 600);

        $this->sandbox->clearPersonsCache();

        self::assertNull($this->cache()->get(CachedPersonDirectory::RECORD));
    }

    public function testClearCleanupCooldownRemovesTheWebCronsCooldown(): void
    {
        self::assertFalse($this->sandbox->clearCleanupCooldown(), 'No record yet.');
        $this->cooldown()->start();
        try {
            $this->cooldown()->start();
            self::fail('The cooldown should be running.');
        } catch (CleanupTooSoonException) {
        }

        self::assertTrue($this->sandbox->clearCleanupCooldown());

        $this->cooldown()->start();
        self::assertTrue($this->sandbox->clearCleanupCooldown());
    }

    public function testTheFolderIsPrivateAndNamedAsALiveInstanceSandbox(): void
    {
        self::assertMatchesRegularExpression('/^ctps-live-[0-9a-f]{12}$/', basename($this->sandbox->folder));
        self::assertSame(sys_get_temp_dir(), dirname($this->sandbox->folder));
        self::assertSame(0o700, fileperms($this->sandbox->folder) & 0o777);
        self::assertSame(0o700, fileperms($this->sandbox->folder . '/config') & 0o777);
        self::assertSame(0o700, fileperms($this->sandbox->folder . '/cache') & 0o777);
    }

    public function testTheCredentialsFileIsOwnerOnlyAndReturnsTheGivenCredentials(): void
    {
        $file = $this->sandbox->folder . '/config/credentials.php';

        self::assertSame(0o600, fileperms($file) & 0o777);
        self::assertSame(['JWT_SECRET' => self::SECRET], require $file);
    }

    /** The copied entry scripts are the real ones, so they read the sandbox's own `config/` (tuning included). */
    public function testTheEntryScriptsAreCopiesOfTheRealOnes(): void
    {
        foreach (['public/index.php', 'bin/cleanup.php', 'VERSION'] as $file) {
            self::assertFileEquals(__DIR__ . '/../../../' . $file, $this->sandbox->folder . '/' . $file);
            self::assertFalse(is_link($this->sandbox->folder . '/' . $file), "$file is a copy, not a link.");
        }
    }

    public function testStopAndRemoveDeletesTheFolder(): void
    {
        $this->sandbox->plantSettings(['backendUrl' => 'https://backend.example.org']);

        $this->sandbox->stopAndRemove();

        self::assertDirectoryDoesNotExist($this->sandbox->folder);
        self::assertDirectoryExists(__DIR__ . '/../../../vendor', 'The vendor symlink is removed, not its target.');
    }
}
