<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support;

/**
 * The content of a valid `credentials.php`, for tests that run an entry script with it. No value is a real one.
 */
final class CredentialsFile
{
    public const SECRETS = [
        'CT_API_TOKEN' => 'marker-service-token',
        'OAUTH_CLIENT_SECRET' => 'marker-client-secret',
        'JWT_SECRET' => 'marker-jwt-secret-marker-jwt-secret-marker',
    ];

    public static function valid(): string
    {
        return "<?php\nreturn " . var_export([
            'CT_API_URL' => 'https://example.church.tools/api',
            'OAUTH_CLIENT_ID' => 'client',
            ...self::SECRETS,
        ], true) . ";\n";
    }
}
