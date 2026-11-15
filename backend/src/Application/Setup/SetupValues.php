<?php

declare(strict_types=1);

namespace CtPassStore\Application\Setup;

/**
 * What the admin types into the setup wizard (spec 4.10.2). The two secrets are redacted in dumps.
 */
final readonly class SetupValues
{
    public function __construct(
        public string $serviceLogin,
        #[\SensitiveParameter]
        public string $servicePassword,
        public string $oauthClientId,
        #[\SensitiveParameter]
        public string $oauthClientSecret,
    ) {}

    /**
     * @return array<string, string>
     */
    public function __debugInfo(): array
    {
        return [
            'serviceLogin' => $this->serviceLogin,
            'servicePassword' => '[redacted]',
            'oauthClientId' => $this->oauthClientId,
            'oauthClientSecret' => '[redacted]',
        ];
    }
}
