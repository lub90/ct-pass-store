<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Application\Cleanup;

use CtPassStore\Application\Cleanup\CleanupCooldown;
use CtPassStore\Application\Exception\CleanupTooSoonException;
use CtPassStore\Application\Port\CooldownStore;
use PHPUnit\Framework\TestCase;

final class RecordingCooldownStore implements CooldownStore
{
    /** @var list<array{string, int}> */
    public array $calls = [];

    public function __construct(private readonly ?int $left = null) {}

    public function startIfDue(string $name, int $seconds): ?int
    {
        $this->calls[] = [$name, $seconds];

        return $this->left;
    }
}

final class CleanupCooldownTest extends TestCase
{
    public function testTheDefaultIsTheMinimum(): void
    {
        $store = new RecordingCooldownStore();

        (new CleanupCooldown($store))->start();

        self::assertSame([[CleanupCooldown::NAME, 600]], $store->calls);
        self::assertSame(600, CleanupCooldown::MIN_SECONDS);
    }

    public function testAConfiguredCooldownIsPassedToTheStore(): void
    {
        $store = new RecordingCooldownStore();

        (new CleanupCooldown($store, 900))->start();

        self::assertSame([[CleanupCooldown::NAME, 900]], $store->calls);
    }

    public function testTheMessageNamesTheConfiguredCooldown(): void
    {
        try {
            (new CleanupCooldown(new RecordingCooldownStore(120), 900))->start();
            self::fail('Expected a CleanupTooSoonException.');
        } catch (CleanupTooSoonException $e) {
            self::assertSame('A cleanup started less than 900 seconds ago. Try again in 120 seconds.', $e->getMessage());
        }
    }

    /** What a stolen cleanup token can trigger: a cooldown below the promise is refused at construction. */
    public function testCooldownBelowTheSpecPromiseIsRejected(): void
    {
        foreach ([599, 0, -1] as $seconds) {
            try {
                new CleanupCooldown(new RecordingCooldownStore(), $seconds);
                self::fail("Expected an InvalidArgumentException for $seconds.");
            } catch (\InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
    }
}
