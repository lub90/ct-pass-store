<?php

// Copy this file to credentials.php and fill in the values. Never commit credentials.php.
return [
    'CT_API_URL' => 'https://your.church.tools/api',
    'CT_API_TOKEN' => 'LOGIN_TOKEN_OF_THE_SERVICE_USER',

    // CORS must include at least the ChurchTools instance you put in CT_API_URL.
    // Otherwise, the ChurchTools extension will fail to access your PHP backend.
    'CORS' => [
        'https://your.church.tools',
    ],

    // From the OAuth application in ChurchTools (docs/configuration.md, "Create the OAuth application and the login right").
    'OAUTH_CLIENT_ID' => 'CLIENT_ID_OF_THE_OAUTH_APPLICATION',
    'OAUTH_CLIENT_SECRET' => 'CLIENT_SECRET_OF_THE_OAUTH_APPLICATION',

    // At least 32 bytes. Generate one with: php -r 'echo bin2hex(random_bytes(32)), PHP_EOL;'
    'JWT_SECRET' => 'RANDOM_SECRET_OF_AT_LEAST_32_BYTES',

    // Optional: turns on the web-cron endpoint for the cleanup job (docs/operations.md, "Clean up entries of gone persons"). At least 43 characters.
    // Generate one with: php -r 'echo bin2hex(random_bytes(32)), "\n";'
    // 'CLEANUP_TOKEN' => 'RANDOM_TOKEN_OF_AT_LEAST_43_CHARACTERS',

    // Optional: debug, info (default), notice, warning or error.
    // 'LOG_LEVEL' => 'info',
];
