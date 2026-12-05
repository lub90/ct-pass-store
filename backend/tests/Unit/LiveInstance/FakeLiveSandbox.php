<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\LiveInstance;

use CtPassStore\Application\Cleanup\CleanupCooldown;
use CtPassStore\Infrastructure\Kv\KvSettingsRepository;
use CtPassStore\Infrastructure\Store\FileCooldownStore;
use CtPassStore\Infrastructure\Store\RecordSigner;
use CtPassStore\Infrastructure\Store\SignedFileCache;
use CtPassStore\Infrastructure\Time\SystemClock;
use CtPassStore\Tests\Support\LiveInstance\LiveSandbox;
use Psr\Log\NullLogger;

/**
 * A {@see LiveSandbox} for {@see LiveRunTest} whose backend and `bin/cleanup.php` are scripted: nothing is started or
 * sent, every request and script run is recorded. The folder, its cache records and its removal are real.
 */
final class FakeLiveSandbox extends LiveSandbox
{
    /** @var list<array{method: string, path: string, bearer: string|null}> */
    public array $requests = [];

    /** @var list<array<mixed>> the bodies the next `POST /v1/cleanup` calls answer with, in order */
    public array $webAnswers = [];

    /** @var list<int> the status of each of those answers, in order; 200 once the list is used up */
    public array $statuses = [];

    /** @var list<array{settingsPlanted: bool, cooldownRecordPresent: bool}> what the folder held when each request came */
    public array $folderAtRequest = [];

    /** @var list<list<string>> the arguments of every script run */
    public array $scriptRuns = [];

    /** @var list<array{exit: int, output: string}> what the next script runs end with, in order */
    public array $cliAnswers = [];

    public bool $started = false;

    /** @var bool whether {@see stopAndRemove()} leaves the folder where it is (the test removes it itself) */
    public bool $keepFolder = false;

    /**
     * @param array<string, mixed> $credentials the sandbox's credentials, kept for the assertions
     */
    public function __construct(
        #[\SensitiveParameter]
        public readonly array $credentials,
        #[\SensitiveParameter]
        private readonly string $secret,
    ) {
        parent::__construct($credentials, $secret);
    }

    public function start(): void
    {
        $this->started = true;
    }

    public function request(string $method, string $path, #[\SensitiveParameter] ?string $bearer, ?array $json): array
    {
        $this->requests[] = ['method' => $method, 'path' => $path, 'bearer' => $bearer];
        $cache = new SignedFileCache($this->folder . '/cache', new RecordSigner($this->secret, SignedFileCache::PURPOSE), new SystemClock(), new NullLogger());
        $this->folderAtRequest[] = [
            'settingsPlanted' => $cache->get(KvSettingsRepository::CACHE_SETTINGS) !== null,
            'cooldownRecordPresent' => is_file($this->cooldownRecordPath()),
        ];
        $cache->forget(KvSettingsRepository::CACHE_SETTINGS); // as if its short lifetime ran out before the next call
        $body = array_shift($this->webAnswers) ?? throw new \LogicException("Unexpected request $method $path.");

        return ['status' => array_shift($this->statuses) ?? 200, 'raw' => json_encode($body, JSON_THROW_ON_ERROR), 'retryAfter' => '', 'ms' => 1.0];
    }

    public function runCleanupScript(array $arguments): array
    {
        $this->scriptRuns[] = $arguments;
        $run = array_shift($this->cliAnswers) ?? throw new \LogicException('Unexpected script run.');

        return $run + ['ms' => 1.0];
    }

    /** Leaves a cooldown record of the web cron in the folder, as an earlier call of the backend would have. */
    public function plantCooldownRecord(): void
    {
        file_put_contents($this->cooldownRecordPath(), '{}');
    }

    public function stopAndRemove(): void
    {
        if (!$this->keepFolder) {
            parent::stopAndRemove();
        }
    }

    /**
     * @return list<string> "METHOD path" of every request, in order
     */
    public function paths(): array
    {
        return array_map(static fn(array $request): string => $request['method'] . ' ' . $request['path'], $this->requests);
    }

    private function cooldownRecordPath(): string
    {
        return $this->folder . '/cache/sec-' . hash('sha256', FileCooldownStore::RECORD_PREFIX . CleanupCooldown::NAME) . '.json';
    }
}
