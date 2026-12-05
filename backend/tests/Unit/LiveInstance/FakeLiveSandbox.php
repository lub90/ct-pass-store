<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\LiveInstance;

use CtPassStore\Tests\Support\LiveInstance\LiveSandbox;

/**
 * A {@see LiveSandbox} for {@see LiveRunTest} whose backend and `bin/cleanup.php` are scripted: nothing is started or
 * sent, every request and script run is recorded. The folder, its cache records and its removal are real.
 */
final class FakeLiveSandbox extends LiveSandbox
{
    /** @var list<array{method: string, path: string, bearer: string|null}> */
    public array $requests = [];

    /** @var list<array<mixed>> the bodies the next `POST /v1/cleanup` calls answer with 200, in order */
    public array $webAnswers = [];

    /** @var list<list<string>> the arguments of every script run */
    public array $scriptRuns = [];

    /** @var list<array{exit: int, output: string}> what the next script runs end with, in order */
    public array $cliAnswers = [];

    public bool $started = false;

    /**
     * @param array<string, mixed> $credentials the sandbox's credentials, kept for the assertions
     */
    public function __construct(
        #[\SensitiveParameter]
        public readonly array $credentials,
        #[\SensitiveParameter]
        string $jwtSecret,
    ) {
        parent::__construct($credentials, $jwtSecret);
    }

    public function start(): void
    {
        $this->started = true;
    }

    public function request(string $method, string $path, #[\SensitiveParameter] ?string $bearer, ?array $json): array
    {
        $this->requests[] = ['method' => $method, 'path' => $path, 'bearer' => $bearer];
        $body = array_shift($this->webAnswers) ?? throw new \LogicException("Unexpected request $method $path.");

        return ['status' => 200, 'raw' => json_encode($body, JSON_THROW_ON_ERROR), 'retryAfter' => '', 'ms' => 1.0];
    }

    public function runCleanupScript(array $arguments): array
    {
        $this->scriptRuns[] = $arguments;
        $run = array_shift($this->cliAnswers) ?? throw new \LogicException('Unexpected script run.');

        return $run + ['ms' => 1.0];
    }

    /**
     * @return list<string> "METHOD path" of every request, in order
     */
    public function paths(): array
    {
        return array_map(static fn(array $request): string => $request['method'] . ' ' . $request['path'], $this->requests);
    }
}
