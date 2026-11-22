<?php

declare(strict_types=1);

namespace CtPassStore\Application\Cleanup;

use CtPassStore\Application\Exception\CleanupTooSoonException;
use CtPassStore\Application\Port\CooldownStore;

/**
 * The web cron starts a cleanup at most once per `$seconds` (at least MIN_SECONDS; cleanup design 5.2), so a stolen `CLEANUP_TOKEN` can't hammer
 * ChurchTools or the backend. The period counts from the start of a run, also one that later fails or finds the lock
 * held. The CLI ignores it (design 6.3).
 */
final class CleanupCooldown
{
    /** The shortest cooldown: a shorter one is refused, so a stolen token can't start cleanups more often. */
    public const MIN_SECONDS = 600;

    /** The cooldown's name in the store; public for the load test's sandbox. */
    public const NAME = 'cleanup:web-cron';

    public function __construct(
        private readonly CooldownStore $store,
        private readonly int $seconds = self::MIN_SECONDS,
    ) {
        if ($seconds < self::MIN_SECONDS) {
            throw new \InvalidArgumentException('The cleanup cooldown must be at least ' . self::MIN_SECONDS . ' seconds.');
        }
    }

    /**
     * @throws CleanupTooSoonException if the last start is less than the cooldown ago
     */
    public function start(): void
    {
        $left = $this->store->startIfDue(self::NAME, $this->seconds);
        if ($left !== null) {
            throw new CleanupTooSoonException('A cleanup started less than ' . $this->seconds . " seconds ago. Try again in {$left} seconds.", $left);
        }
    }
}
