<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support\LiveInstance;

use PHPUnit\Framework\Assert;

/**
 * The check that `config/credentials.php` (the admin login token) and `phpunit.xml` (the service user's token) point
 * to the same ChurchTools test instance, so a run against a live instance never mixes two instances. Only a trailing
 * slash may differ. The reasons name no URL.
 */
final class SameInstance
{
    /**
     * @param string|false $phpunitUrl `CT_API_URL` from phpunit.xml, as getenv() returns it
     * @param array<string, mixed> $credentials the content of config/credentials.php
     * @return string|null why the run must stop, or null when both point to the same instance
     */
    public static function mismatch(string|false $phpunitUrl, array $credentials): ?string
    {
        $fromPhpunit = rtrim((string) $phpunitUrl, '/');
        if ($fromPhpunit === '') {
            return 'CT_API_URL is empty in phpunit.xml.';
        }
        $fromCredentials = is_string($credentials['CT_API_URL'] ?? null) ? rtrim($credentials['CT_API_URL'], '/') : '';
        if ($fromCredentials === '') {
            return 'CT_API_URL is missing in config/credentials.php.';
        }

        return $fromPhpunit === $fromCredentials ? null : 'config/credentials.php and phpunit.xml must point to the same test instance.';
    }

    /**
     * Fails the test unless both point to the same instance. Call it before anything is written.
     *
     * @param string|false $phpunitUrl `CT_API_URL` from phpunit.xml, as getenv() returns it
     * @param array<string, mixed> $credentials the content of config/credentials.php
     */
    public static function assert(string|false $phpunitUrl, #[\SensitiveParameter] array $credentials): void
    {
        $reason = self::mismatch($phpunitUrl, $credentials);
        if ($reason !== null) {
            Assert::fail($reason);
        }
    }
}
