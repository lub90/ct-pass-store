<?php

declare(strict_types=1);

// Test-only entry point of the backend sandbox (extension contract tests, extension/tests/contract/backend-sandbox.ts;
// ct-radius's contract tests). PHP's built-in server speaks plain HTTP on 127.0.0.1; in production a TLS terminator
// (Apache with .htaccess, a proxy) sets HTTPS=on. This router plays that part, so the backend's own HTTPS check
// passes; the extension's client still talks to an https:// address, mapped to this server by the test transport.
//
// It starts the backend through Kernel::bootstrap(), the way public/index.php does, with one difference: the
// ChurchTools client it passes in is wrapped in SandboxChurchTools. The settings variant, admin group and machine
// clients of this sandbox (from the environment) replace the instance's values in what the backend reads, never in
// ChurchTools. Everything else (credentials.php, a broken configuration, setup mode) is the kernel's own behaviour.
//
// The interface (variables, caller duties, test-instance-only rule) is in backend/docs/testing.md.
$_SERVER['HTTPS'] = 'on';
ini_set('display_errors', '0');

$backend = dirname(__DIR__, 2);
$cache = getenv('CPS_SANDBOX_CACHE_DIR');
if (!is_string($cache) || $cache === '') {
    http_response_code(500);
    exit;
}

require $backend . '/vendor/autoload.php';

$logFile = dirname($cache) . '/logs/app.log';

// Setup mode (backend spec 4.10.1): the backend as public/index.php starts it, with a config/ folder of the sandbox's
// own that has no credentials.php. No configuration, no secret and no ChurchTools override.
if (getenv('CPS_SANDBOX_SETUP_MODE') === '1') {
    $configDir = getenv('CPS_SANDBOX_CONFIG_DIR');
    if (!is_string($configDir) || $configDir === '') {
        http_response_code(500);
        exit;
    }
    CtPassStore\Kernel::bootstrap($configDir . '/credentials.php', $cache, $logFile)->run();
    exit;
}

try {
    // The client the kernel builds in normal mode, from the same values (the ones credentials.php returns, which the
    // kernel validates), wrapped. A broken configuration (e.g. an empty URL) is still answered by the kernel's misconfigured app.
    $credentials = require __DIR__ . '/credentials.php';
    $churchTools = CtPassStore\Tests\Sandbox\SandboxChurchTools::wrap(
        new CtPassStore\Infrastructure\ChurchTools\GuzzleChurchToolsClient(
            $credentials['CT_API_URL'],
            CtPassStore\Infrastructure\ChurchTools\Credential::loginToken($credentials['CT_API_TOKEN']),
        ),
        getenv(),
    );
} catch (InvalidArgumentException $e) {
    // A malformed override or an unusable token: the sandbox doesn't start (the readiness check wants a 404). The
    // message names the variable or the rule at fault, never a value.
    error_log($e->getMessage());
    http_response_code(500);
    exit;
}
CtPassStore\Kernel::bootstrap(__DIR__ . '/credentials.php', $cache, $logFile, $churchTools)->run();
