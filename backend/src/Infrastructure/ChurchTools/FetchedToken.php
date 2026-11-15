<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\ChurchTools;

/**
 * The service user's person ID and persistent login token, as fetched during setup. The token never shows up in
 * var_dump(), print_r() or logs.
 */
final readonly class FetchedToken
{
    public function __construct(
        public int $personId,
        #[\SensitiveParameter]
        public string $token,
    ) {}

    /**
     * @return array<string, mixed>
     */
    public function __debugInfo(): array
    {
        return ['personId' => $this->personId, 'token' => '[redacted]'];
    }
}
