<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Support;

use CtPassStore\Tests\Support\ForkRequirement;
use PHPUnit\Framework\AssertionFailedError;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\SkippedWithMessageException;
use PHPUnit\Framework\TestCase;

/**
 * Tests that need pcntl and posix (CC-15, CC-22, CC-23) skip on a developer's machine without them, but fail in CI.
 */
final class ForkRequirementTest extends TestCase
{
    /**
     * @return iterable<string, array{bool, string|false, string}>
     */
    public static function decisions(): iterable
    {
        yield 'available, outside CI' => [true, false, ForkRequirement::RUN];
        yield 'available, in CI' => [true, 'true', ForkRequirement::RUN];
        yield 'missing, CI unset' => [false, false, ForkRequirement::SKIP];
        yield 'missing, CI empty' => [false, '', ForkRequirement::SKIP];
        yield 'missing, CI=false' => [false, 'false', ForkRequirement::SKIP];
        yield 'missing, CI=0' => [false, '0', ForkRequirement::SKIP];
        yield 'missing, CI=true (GitHub Actions)' => [false, 'true', ForkRequirement::FAIL];
        yield 'missing, CI=1' => [false, '1', ForkRequirement::FAIL];
    }

    #[DataProvider('decisions')]
    public function testDecision(bool $available, string|false $ci, string $expected): void
    {
        self::assertSame($expected, ForkRequirement::decide($available, $ci));
    }

    public function testRequireFailsInCiWhenMissing(): void
    {
        try {
            ForkRequirement::require('the local server', available: false, ci: 'true');
            self::fail('Expected a failure.');
        } catch (SkippedWithMessageException $e) {
            self::fail('Must not skip in CI: ' . $e->getMessage());
        } catch (AssertionFailedError $e) {
            self::assertStringContainsString('pcntl and posix are needed for the local server', $e->getMessage());
            self::assertStringContainsString('CI', $e->getMessage());
        }
    }

    public function testRequireSkipsOutsideCiWhenMissing(): void
    {
        try {
            ForkRequirement::require('the local server', available: false, ci: false);
            self::fail('Expected a skip.');
        } catch (SkippedWithMessageException $e) {
            self::assertSame('pcntl and posix are needed for the local server.', $e->getMessage());
        }
    }

    public function testRequireLetsTheTestRunWhenAvailable(): void
    {
        ForkRequirement::require('the local server', available: true, ci: 'true');
        $this->addToAssertionCount(1);
    }

}
