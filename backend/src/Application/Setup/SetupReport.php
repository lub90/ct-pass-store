<?php

declare(strict_types=1);

namespace CtPassStore\Application\Setup;

/**
 * The outcome of the setup checks and, after a successful installation, what the wizard needs to continue.
 */
final readonly class SetupReport
{
    /**
     * @param list<array{name: string, status: 'ok'|'fail', message: string}> $tests
     * @param string|null $cleanupToken shown once to the admin (wizard spec 11.1); never logged
     */
    public function __construct(
        public string $version,
        public array $tests,
        public ?string $instanceUrl = null,
        public ?string $oauthClientId = null,
        #[\SensitiveParameter]
        public ?string $cleanupToken = null,
    ) {}

    public function passed(): bool
    {
        foreach ($this->tests as $test) {
            if ($test['status'] !== 'ok') {
                return false;
            }
        }

        return true;
    }

    /**
     * @return array<string, mixed>
     */
    public function __debugInfo(): array
    {
        return [
            'version' => $this->version,
            'tests' => $this->tests,
            'instanceUrl' => $this->instanceUrl,
            'oauthClientId' => $this->oauthClientId,
            'cleanupToken' => $this->cleanupToken === null ? null : '[redacted]',
        ];
    }
}
