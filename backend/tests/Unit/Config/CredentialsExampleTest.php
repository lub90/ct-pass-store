<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Config;

use CtPassStore\Config\BackendConfig;
use PHPUnit\Framework\TestCase;

/**
 * `config/credentials-example.php` is what the admin copies to credentials.php: it must list every key BackendConfig reads.
 */
final class CredentialsExampleTest extends TestCase
{
    private const EXAMPLE = __DIR__ . '/../../../config/credentials-example.php';

    public function testTheExampleWithPlaceholdersReplacedIsAValidConfiguration(): void
    {
        $example = require self::EXAMPLE;
        self::assertIsArray($example);
        self::assertArrayNotHasKey('CORS', $example);
        self::assertStringNotContainsString('CORS', (string) file_get_contents(self::EXAMPLE));
        foreach (['CT_API_URL', 'CT_API_TOKEN', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET', 'JWT_SECRET'] as $key) {
            self::assertArrayHasKey($key, $example);
        }
        self::assertArrayNotHasKey('LOG_LEVEL', $example, 'LOG_LEVEL is optional and only a comment.');
        self::assertStringContainsString('random_bytes(32)', (string) file_get_contents(self::EXAMPLE));
        self::assertStringContainsString('LOG_LEVEL', (string) file_get_contents(self::EXAMPLE));

        $example['CT_API_URL'] = 'https://example.church.tools/api';
        $example['JWT_SECRET'] = bin2hex(random_bytes(32));
        $config = BackendConfig::fromArray($example, '/x/config/credentials.php', sys_get_temp_dir());

        self::assertInstanceOf(BackendConfig::class, $config);
    }
}
