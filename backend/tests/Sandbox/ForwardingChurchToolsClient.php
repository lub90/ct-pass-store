<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Sandbox;

use CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\Credential;
use CtPassStore\Infrastructure\ChurchTools\LoginResult;
use CtPassStore\Infrastructure\ChurchTools\Permissions;
use CtPassStore\Infrastructure\ChurchTools\PersonStatus;
use CtPassStore\Infrastructure\ChurchTools\WhoAmI;

/**
 * Test-only: a ChurchToolsClient that hands every call on to an inner client unchanged. A sandbox wrapper extends it
 * and overrides only what it changes. (ForwardingChurchToolsClientTest checks that every interface method is here.)
 */
abstract class ForwardingChurchToolsClient implements ChurchToolsClient
{
    protected function __construct(protected readonly ChurchToolsClient $inner) {}

    public function exchangeAuthorizationCode(string $clientId, #[\SensitiveParameter] string $clientSecret, #[\SensitiveParameter] string $code, string $redirectUri, #[\SensitiveParameter] string $codeVerifier): string
    {
        return $this->inner->exchangeAuthorizationCode($clientId, $clientSecret, $code, $redirectUri, $codeVerifier);
    }

    public function whoami(Credential $user): WhoAmI
    {
        return $this->inner->whoami($user);
    }

    public function globalPermissions(Credential $user): Permissions
    {
        return $this->inner->globalPermissions($user);
    }

    public function activeGroupIds(Credential $user, int $personId): array
    {
        return $this->inner->activeGroupIds($user, $personId);
    }

    public function serviceUserGlobalPermissions(): Permissions
    {
        return $this->inner->serviceUserGlobalPermissions();
    }

    public function verifyLogin(string $username, #[\SensitiveParameter] string $password): ?LoginResult
    {
        return $this->inner->verifyLogin($username, $password);
    }

    public function personStatus(int $personId): PersonStatus
    {
        return $this->inner->personStatus($personId);
    }

    public function activePersonIds(array $personIds): array
    {
        return $this->inner->activePersonIds($personIds);
    }

    public function personDepartmentIds(): array
    {
        return $this->inner->personDepartmentIds();
    }

    public function getModuleByKey(string $key): array
    {
        return $this->inner->getModuleByKey($key);
    }

    public function getCategories(int $moduleId): array
    {
        return $this->inner->getCategories($moduleId);
    }

    public function getValues(int $moduleId, int $categoryId): array
    {
        return $this->inner->getValues($moduleId, $categoryId);
    }

    public function createValue(int $moduleId, int $categoryId, string $value): int
    {
        return $this->inner->createValue($moduleId, $categoryId, $value);
    }

    public function updateValue(int $moduleId, int $categoryId, int $valueId, string $value): void
    {
        $this->inner->updateValue($moduleId, $categoryId, $valueId, $value);
    }

    public function deleteValue(int $moduleId, int $categoryId, int $valueId): void
    {
        $this->inner->deleteValue($moduleId, $categoryId, $valueId);
    }
}
