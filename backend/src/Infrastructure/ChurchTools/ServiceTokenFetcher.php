<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\ChurchTools;

/**
 * Logs in as the service user with login and password and fetches that user's persistent login token (spec 4.10.5.3).
 */
interface ServiceTokenFetcher
{
    /**
     * @throws Exception\ServiceLoginRejectedException wrong login or password, or a second factor is required
     * @throws Exception\ChurchToolsException for every other failure
     */
    public function fetch(string $login, #[\SensitiveParameter] string $password): FetchedToken;
}
