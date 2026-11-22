<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Infrastructure\ChurchTools;

use CtPassStore\Domain\PersonId;
use CtPassStore\Infrastructure\ChurchTools\CachedPersonDirectory;
use CtPassStore\Infrastructure\ChurchTools\ChurchToolsPersonDirectory;
use CtPassStore\Infrastructure\Store\RecordSigner;
use CtPassStore\Infrastructure\Store\SignedFileCache;
use CtPassStore\Tests\Support\FakeChurchToolsClient;
use CtPassStore\Tests\Support\FrozenClock;
use PHPUnit\Framework\TestCase;
use Psr\Log\NullLogger;

/**
 * Catalog GP-04, GP-25.
 */
final class CachedPersonDirectoryTest extends TestCase
{
    private string $dir;
    private FakeChurchToolsClient $fake;
    private FrozenClock $clock;
    private SignedFileCache $cache;
    private CachedPersonDirectory $directory;

    protected function setUp(): void
    {
        $this->dir = sys_get_temp_dir() . '/ctps-persons-' . bin2hex(random_bytes(6));
        $this->clock = new FrozenClock();
        $this->fake = new FakeChurchToolsClient();
        $this->fake->setServiceUserPermissions(['churchdb' => [
            'view' => true,
            'view alldata' => [1],
            'view archive' => true,
            'view hidden persons' => true,
        ]]);
        $this->cache = new SignedFileCache(
            $this->dir,
            new RecordSigner('cache-test-secret-with-at-least-32-bytes', SignedFileCache::PURPOSE),
            $this->clock,
            new NullLogger(),
        );
        $this->directory = new CachedPersonDirectory(new ChurchToolsPersonDirectory($this->fake), $this->cache, $this->clock);
    }

    protected function tearDown(): void
    {
        foreach (glob($this->dir . '/*') ?: [] as $file) {
            @unlink($file);
        }
        @rmdir($this->dir);
    }

    public function testExistingPersonIsCached(): void
    {
        $this->fake->addPerson(10);

        self::assertTrue($this->directory->exists(new PersonId(10)));
        self::assertTrue($this->directory->exists(new PersonId(10)));
        self::assertSame(1, $this->fake->countCalls(['personStatus']));
    }

    public function testCacheExpiresAfter600Seconds(): void
    {
        $this->fake->addPerson(10);
        self::assertTrue($this->directory->exists(new PersonId(10)));

        $this->clock->advance(599);
        self::assertTrue($this->directory->exists(new PersonId(10)));
        self::assertSame(1, $this->fake->countCalls(['personStatus']));

        $this->fake->removePerson(10);
        $this->clock->advance(1);
        self::assertFalse($this->directory->exists(new PersonId(10)));
        self::assertSame(2, $this->fake->countCalls(['personStatus']));
    }

    public function testGoneIsNeverCached(): void
    {
        self::assertFalse($this->directory->exists(new PersonId(56)));
        self::assertFalse($this->directory->exists(new PersonId(56)));
        self::assertSame(2, $this->fake->countCalls(['personStatus']));
    }

    public function testExpiredIdsAreDroppedOnWrite(): void
    {
        for ($id = 1; $id <= 10; ++$id) {
            $this->fake->addPerson($id);
            $this->directory->exists(new PersonId($id));
        }
        $this->clock->advance(601);
        $this->fake->addPerson(99);
        $this->directory->exists(new PersonId(99));

        $record = $this->cache->get('persons-active');
        self::assertNotNull($record);
        self::assertSame(['99'], array_map('strval', array_keys($record)));
    }

    /**
     * The record as a whole lives on (a later write renews its TTL), so each entry's own expiry must still end it:
     * person 10 cached at t0 is no longer trusted at t0+600, although person 11 (cached at t0+500) kept the record alive.
     */
    public function testAnEntryExpiresInsideARecordThatALaterWriteKeptAlive(): void
    {
        $this->fake->addPerson(10);
        $this->fake->addPerson(11);
        $this->fake->addPerson(12);
        self::assertTrue($this->directory->exists(new PersonId(10)));
        $this->clock->advance(500);
        self::assertTrue($this->directory->exists(new PersonId(11)));

        $this->fake->removePerson(10);
        $this->clock->advance(100);
        self::assertFalse($this->directory->exists(new PersonId(10)), 'person 10 expired at t0+600');
        self::assertSame(3, $this->fake->countCalls(['personStatus']));

        self::assertTrue($this->directory->exists(new PersonId(12)));
        $record = $this->cache->get('persons-active');
        self::assertNotNull($record);
        self::assertSame(['11', '12'], array_map('strval', array_keys($record)), 'the rewritten record dropped person 10');
    }

    public function testBrokenCacheIsAMiss(): void
    {
        $this->fake->addPerson(10);
        $this->directory->exists(new PersonId(10));
        foreach (glob($this->dir . '/cache-*.json') ?: [] as $file) {
            file_put_contents($file, '{broken');
        }

        self::assertTrue($this->directory->exists(new PersonId(10)));
        self::assertSame(2, $this->fake->countCalls(['personStatus']));
    }

    /** GP-25: a signed record that claims a far-future expiry (bug or older version) can't keep a gone person alive. */
    public function testAnExpiryBeyondTheTtlIsAMiss(): void
    {
        $now = $this->clock->timestamp();
        /** @var array<string, mixed> $record */
        $record = json_decode(sprintf('{"10": %d, "11": %d}', $now + 86_400, $now + CachedPersonDirectory::MAX_TTL_SECONDS), true, 4, JSON_THROW_ON_ERROR);
        $this->cache->put('persons-active', $record, CachedPersonDirectory::MAX_TTL_SECONDS);

        self::assertFalse($this->directory->exists(new PersonId(10)), 'person 10 is gone in ChurchTools');
        self::assertSame(1, $this->fake->countCalls(['personStatus']));

        $this->fake->addPerson(11);
        self::assertTrue($this->directory->exists(new PersonId(11)));
        self::assertSame(1, $this->fake->countCalls(['personStatus']), 'an expiry exactly TTL ahead is still trusted');
    }

    public function testTheDefaultTtlIsTenMinutes(): void
    {
        self::assertSame(600, CachedPersonDirectory::MAX_TTL_SECONDS);
    }

    public function testAConfiguredTtlIsUsed(): void
    {
        $directory = new CachedPersonDirectory(new ChurchToolsPersonDirectory($this->fake), $this->cache, $this->clock, 120);
        $this->fake->addPerson(10);

        self::assertTrue($directory->exists(new PersonId(10)));
        $this->clock->advance(119);
        self::assertTrue($directory->exists(new PersonId(10)));
        self::assertSame(1, $this->fake->countCalls(['personStatus']), 'Within the TTL the cache answers.');

        $this->clock->advance(2);
        self::assertTrue($directory->exists(new PersonId(10)));
        self::assertSame(2, $this->fake->countCalls(['personStatus']), 'After the TTL the inner directory is asked again.');
    }

    public function testARecordBeyondTheConfiguredTtlIsIgnored(): void
    {
        $directory = new CachedPersonDirectory(new ChurchToolsPersonDirectory($this->fake), $this->cache, $this->clock, 120);
        $now = $this->clock->timestamp();
        /** @var array<string, mixed> $record */
        $record = json_decode(sprintf('{"10": %d, "11": %d}', $now + 121, $now + 120), true, 4, JSON_THROW_ON_ERROR);
        $this->cache->put('persons-active', $record, 120);

        self::assertFalse($directory->exists(new PersonId(10)), 'An expiry beyond the configured TTL is not trusted.');
        self::assertSame(1, $this->fake->countCalls(['personStatus']));

        $this->fake->addPerson(11);
        self::assertTrue($directory->exists(new PersonId(11)));
        self::assertSame(1, $this->fake->countCalls(['personStatus']), 'An expiry exactly the TTL ahead is trusted.');
    }

    public function testTtlAboveTheSpecPromiseIsRejected(): void
    {
        foreach ([601, 0, -1] as $seconds) {
            try {
                new CachedPersonDirectory(new ChurchToolsPersonDirectory($this->fake), $this->cache, $this->clock, $seconds);
                self::fail("Expected an InvalidArgumentException for $seconds.");
            } catch (\InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function testConfirmedActiveAndAssertReadablePassThrough(): void
    {
        $this->fake->addPerson(10);

        self::assertEquals([new PersonId(10)], $this->directory->confirmedActive([new PersonId(10), new PersonId(11)]));
        $this->directory->assertReadable();

        self::assertSame(1, $this->fake->countCalls(['activePersonIds']));
        self::assertNull($this->cache->get('persons-active'));
        self::assertFalse($this->directory->exists(new PersonId(11)));
    }
}
