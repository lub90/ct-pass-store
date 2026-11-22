<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\ChurchTools;

use CtPassStore\Application\Port\Clock;
use CtPassStore\Application\Port\PersonDirectory;
use CtPassStore\Domain\PersonId;
use CtPassStore\Infrastructure\Store\SignedFileCache;

/**
 * Positive-only cache in front of {@see PersonDirectory::exists()} (cleanup design 3.2, C8).
 *
 * "Exists" is remembered for `$ttlSeconds` (at most {@see self::MAX_TTL_SECONDS}); "gone" is never cached, so a deleted
 * person is locked out within that time. One record `persons-active` maps person ID to its expiry time; expired IDs are dropped on every write.
 * A broken record is a miss. Concurrent writers may lose an update, which only costs one more lookup.
 */
final class CachedPersonDirectory implements PersonDirectory
{
    /** The longest "exists" is remembered: a gone person is locked out within this many seconds. A higher TTL is refused. */
    public const MAX_TTL_SECONDS = 600;

    /** The cache record's name; public for the load test's sandbox. */
    public const RECORD = 'persons-active';

    public function __construct(
        private readonly PersonDirectory $inner,
        private readonly SignedFileCache $cache,
        private readonly Clock $clock,
        private readonly int $ttlSeconds = self::MAX_TTL_SECONDS,
    ) {
        if ($ttlSeconds < 1 || $ttlSeconds > self::MAX_TTL_SECONDS) {
            throw new \InvalidArgumentException('The person cache time must be between 1 and ' . self::MAX_TTL_SECONDS . ' seconds.');
        }
    }

    public function exists(PersonId $person): bool
    {
        $now = $this->clock->now()->getTimestamp();
        $known = $this->liveEntries($now);
        if (isset($known[$person->value])) {
            return true;
        }

        if (!$this->inner->exists($person)) {
            return false;
        }

        $known[$person->value] = $now + $this->ttlSeconds;
        // JSON object keys: PHP turns the numeric ones into ints, SignedFileCache only cares that it is an array.
        /** @var array<string, mixed> $record */
        $record = $known;
        $this->cache->put(self::RECORD, $record, $this->ttlSeconds);

        return true;
    }

    public function confirmedActive(array $persons): array
    {
        return $this->inner->confirmedActive($persons);
    }

    public function assertReadable(): void
    {
        $this->inner->assertReadable();
    }

    /**
     * Only an expiry within the next TTL is trusted: a record claiming more (a bug, a changed TTL) can't keep a gone
     * person alive longer than promised.
     *
     * @return array<int, int> person ID => expiry time, only entries still valid at $now
     */
    private function liveEntries(int $now): array
    {
        $live = [];
        foreach ($this->cache->get(self::RECORD) ?? [] as $id => $expires) {
            if (is_int($expires) && $expires > $now && $expires <= $now + $this->ttlSeconds) {
                $live[(int) $id] = $expires;
            }
        }

        return $live;
    }
}
