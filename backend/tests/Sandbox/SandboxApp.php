<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Sandbox;

use CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\Credential;
use CtPassStore\Infrastructure\ChurchTools\GuzzleChurchToolsClient;
use CtPassStore\Kernel;
use CtPassStore\KernelSeams;
use Slim\App;

/**
 * Test-only (the contract sandbox, backend/tests/Sandbox; never part of the release): the normal-mode app that
 * router.php runs. It starts the backend through Kernel::bootstrap(), the way public/index.php does, with one
 * difference: the ChurchTools client it passes in is wrapped in SandboxChurchTools, so the overrides of this sandbox
 * (from `$env`) replace the instance's values in what the backend reads, never in ChurchTools.
 */
final class SandboxApp
{
    /**
     * @param string $sandboxDir the folder holding the sandbox's credentials.php
     * @param array<string, string|false> $env the variables, as `getenv()` gives them: the overrides and
     *                                         `CPS_SANDBOX_CACHE_DIR`, which must be set (the logs go to `logs/app*.log` beside it)
     * @param ChurchToolsClient|null $inner the client to wrap; by default the one the kernel builds in normal mode,
     *                                      from the same credentials.php values (which the kernel validates)
     * @return App<null>
     * @throws \InvalidArgumentException for a missing cache folder, a malformed override or an unusable token; the message names the variable
     *                                   or the rule at fault, never a value
     */
    public static function create(string $sandboxDir, array $env, ?ChurchToolsClient $inner = null): App
    {
        $credentialsPath = $sandboxDir . '/credentials.php';
        $cache = $env['CPS_SANDBOX_CACHE_DIR'] ?? '';
        if (!is_string($cache) || $cache === '') {
            throw new \InvalidArgumentException('CPS_SANDBOX_CACHE_DIR must be set.');
        }
        if ($inner === null) {
            // Loaded in a scope of its own: credentials.php sets variables (its `$env`) that would replace ours.
            /** @var array{CT_API_URL: string, CT_API_TOKEN: string} $credentials */
            $credentials = (static fn(string $path): mixed => require $path)($credentialsPath);
            $inner = new GuzzleChurchToolsClient($credentials['CT_API_URL'], Credential::loginToken($credentials['CT_API_TOKEN']));
        }

        return Kernel::bootstrap($credentialsPath, $cache, dirname($cache) . '/logs/app.log', $credentialsPath . '.no-tuning', new KernelSeams(SandboxChurchTools::wrap($inner, $env)));
    }
}
