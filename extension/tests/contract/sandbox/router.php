<?php

declare(strict_types=1);

// Test-only entry point of the backend sandbox (extension contract tests, tests/contract/backend-sandbox.ts).
// PHP's built-in server speaks plain HTTP on 127.0.0.1; in production a TLS terminator (Apache with .htaccess, a
// proxy) sets HTTPS=on. This router plays that part, so the backend's own HTTPS check passes; the extension's client
// still talks to an https:// address, mapped to this server by the test transport.
//
// It wires the backend as Kernel::bootstrap() does, except that the ChurchTools client is wrapped in
// SandboxChurchTools: the settings variant, admin group and machine clients of this sandbox (from the environment)
// replace the instance's values in what the backend reads, never in ChurchTools.
//
// Interface: router.php, credentials.php and the variables they read are used by ct-radius's contract tests:
// CPS_SANDBOX_BACKEND_DIR, CPS_SANDBOX_CACHE_DIR, CPS_SANDBOX_CT_API_URL, CPS_SANDBOX_CT_API_TOKEN,
// CPS_SANDBOX_CORS_ORIGIN, CPS_SANDBOX_OAUTH_CLIENT_ID, CPS_SANDBOX_OAUTH_CLIENT_SECRET, CPS_SANDBOX_JWT_SECRET,
// CPS_SANDBOX_SETTINGS, CPS_SANDBOX_SETTINGS_CATEGORY_ID, CPS_SANDBOX_ADMIN_GROUP_ID, CPS_SANDBOX_MACHINE_CLIENTS.
// "ct-radius's contract tests start this sandbox; renaming or removing any of these breaks them. Mention such a
// change in the CHANGELOG."
// That CHANGELOG is extension/CHANGELOG.md (the repo also has backend/CHANGELOG.md).
// CPS_SANDBOX_SETUP_MODE and CPS_SANDBOX_CONFIG_DIR are extension-only and not part of it.
// Only ever point CPS_SANDBOX_CT_API_URL and CPS_SANDBOX_CT_API_TOKEN at a dedicated ChurchTools TEST instance, never
// at a production instance: through the sandbox, a listed machine client reads every passwordStore entry there.
// Caller duties for CPS_SANDBOX_MACHINE_CLIENTS: generate the key pair fresh for every run and keep it in memory only
// (never a fixed or committed key), and list only the permission entries:read. Whoever holds a listed private key
// and reaches the sandbox's loopback port can call GET /v1/entries/{id}, and the sandbox reads passwordStore with
// the service user's CT_API_TOKEN, so that covers every stored entry of the shared test instance.
// Also use a fresh CPS_SANDBOX_CACHE_DIR and CPS_SANDBOX_JWT_SECRET per run: the backend caches the access value for
// 300 s in the cache dir (signed with the JWT secret), and logs go to dirname(CACHE_DIR)/logs; a reused pair would show the previous
// run's machine-client list for up to 5 minutes.
$_SERVER['HTTPS'] = 'on';
ini_set('display_errors', '0');

$backend = getenv('CPS_SANDBOX_BACKEND_DIR');
$cache = getenv('CPS_SANDBOX_CACHE_DIR');
if (!is_string($backend) || $backend === '' || !is_string($cache) || $cache === '') {
    http_response_code(500);
    exit;
}

require $backend . '/vendor/autoload.php';

// Setup mode (backend spec 4.10.1): the backend as public/index.php starts it, with a config/ folder of the sandbox's
// own that has no credentials.php. No configuration, no secret and no ChurchTools override.
if (getenv('CPS_SANDBOX_SETUP_MODE') === '1') {
    $configDir = getenv('CPS_SANDBOX_CONFIG_DIR');
    if (!is_string($configDir) || $configDir === '') {
        http_response_code(500);
        exit;
    }
    CtPassStore\Kernel::bootstrap($configDir . '/credentials.php', $cache, dirname($cache) . '/logs/app.log')->run();
    exit;
}

require_once __DIR__ . '/SandboxChurchTools.php';

$credentials = __DIR__ . '/credentials.php';
try {
    $config = CtPassStore\Config\BackendConfig::fromArray(require $credentials, $credentials, $cache);
} catch (CtPassStore\Application\Exception\ConfigurationException $e) {
    CtPassStore\Kernel::misconfigured($e->getMessage())->run();
    exit;
}
try {
    $churchTools = CtPassStore\ContractSandbox\SandboxChurchTools::wrap(
        new CtPassStore\Infrastructure\ChurchTools\GuzzleChurchToolsClient($config->apiUrl, CtPassStore\Infrastructure\ChurchTools\Credential::loginToken($config->apiToken)),
        getenv(),
    );
} catch (InvalidArgumentException $e) {
    // A malformed override: the sandbox doesn't start (the readiness check wants a 404). The message names the
    // variable at fault, never its value.
    error_log($e->getMessage());
    http_response_code(500);
    exit;
}
$logger = CtPassStore\Kernel::logger(dirname($cache) . '/logs/app.log', $config->logLevel, CtPassStore\Infrastructure\Version::current($backend));
CtPassStore\Kernel::create($config, $churchTools, $logger)->run();
