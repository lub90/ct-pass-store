<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\LiveInstance;

use CtPassStore\Tests\Support\LiveInstance\SameInstance;
use PHPUnit\Framework\AssertionFailedError;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * A run against a live instance uses the admin token from `config/credentials.php` and the service token from
 * `phpunit.xml`; both must belong to the same test instance, or the run stops before anything is written.
 */
final class SameInstanceTest extends TestCase
{
    private const DIFFERENT = 'config/credentials.php and phpunit.xml must point to the same test instance.';

    /**
     * @return iterable<string, array{string, string}>
     */
    public static function sameInstance(): iterable
    {
        yield 'identical' => ['https://test.church.tools/api', 'https://test.church.tools/api'];
        yield 'slash in phpunit.xml' => ['https://test.church.tools/api/', 'https://test.church.tools/api'];
        yield 'slash in credentials.php' => ['https://test.church.tools/api', 'https://test.church.tools/api/'];
    }

    #[DataProvider('sameInstance')]
    public function testATrailingSlashOnEitherSideIsTheSameInstance(string $phpunitUrl, string $credentialsUrl): void
    {
        self::assertNull(SameInstance::mismatch($phpunitUrl, ['CT_API_URL' => $credentialsUrl]));
        SameInstance::assert($phpunitUrl, ['CT_API_URL' => $credentialsUrl]);
    }

    /**
     * @return iterable<string, array{string}>
     */
    public static function otherInstances(): iterable
    {
        yield 'other host' => ['https://prod.church.tools/api'];
        yield 'other scheme' => ['http://test.church.tools/api'];
        yield 'other port' => ['https://test.church.tools:8443/api'];
        yield 'other path' => ['https://test.church.tools/other/api'];
    }

    #[DataProvider('otherInstances')]
    public function testAnotherHostSchemePortOrPathIsNotTheSameInstance(string $credentialsUrl): void
    {
        self::assertSame(self::DIFFERENT, SameInstance::mismatch('https://test.church.tools/api', ['CT_API_URL' => $credentialsUrl]));
        self::assertSame(self::DIFFERENT, SameInstance::mismatch($credentialsUrl, ['CT_API_URL' => 'https://test.church.tools/api']));
    }

    /**
     * @return iterable<string, array{array<string, mixed>}>
     */
    public static function noCredentialsUrl(): iterable
    {
        yield 'missing' => [[]];
        yield 'empty' => [['CT_API_URL' => '']];
        yield 'only a slash' => [['CT_API_URL' => '/']];
        yield 'not a string' => [['CT_API_URL' => ['https://test.church.tools/api']]];
    }

    /**
     * @param array<string, mixed> $credentials
     */
    #[DataProvider('noCredentialsUrl')]
    public function testAMissingOrEmptyUrlInTheCredentialsIsRefused(array $credentials): void
    {
        self::assertSame('CT_API_URL is missing in config/credentials.php.', SameInstance::mismatch('https://test.church.tools/api', $credentials));
    }

    /**
     * @return iterable<string, array{string|false}>
     */
    public static function noPhpunitUrl(): iterable
    {
        yield 'unset' => [false];
        yield 'empty' => [''];
        yield 'only a slash' => ['/'];
    }

    #[DataProvider('noPhpunitUrl')]
    public function testAnEmptyUrlInPhpunitXmlIsRefused(string|false $phpunitUrl): void
    {
        self::assertSame('CT_API_URL is empty in phpunit.xml.', SameInstance::mismatch($phpunitUrl, ['CT_API_URL' => '/']));
        self::assertSame('CT_API_URL is empty in phpunit.xml.', SameInstance::mismatch($phpunitUrl, ['CT_API_URL' => 'https://test.church.tools/api']));
    }

    public function testAssertFailsWithTheReasonAndNamesNoUrl(): void
    {
        try {
            SameInstance::assert('https://test.church.tools/api', ['CT_API_URL' => 'https://prod.church.tools/api']);
        } catch (AssertionFailedError $e) {
            self::assertSame(self::DIFFERENT, $e->getMessage());

            return;
        }
        self::fail('Not refused.');
    }
}
