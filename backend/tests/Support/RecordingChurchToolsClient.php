<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support;

use CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\Credential;
use CtPassStore\Infrastructure\ChurchTools\LoginResult;
use CtPassStore\Infrastructure\ChurchTools\Permissions;
use CtPassStore\Infrastructure\ChurchTools\PersonStatus;
use CtPassStore\Infrastructure\ChurchTools\WhoAmI;

/**
 * A minimal ChurchTools client that records every call as a short string and answers with fixed values. For tests of
 * wrappers that only forward (the contract sandbox's), where the in-memory FakeChurchToolsClient would say too much.
 */
final class RecordingChurchToolsClient implements ChurchToolsClient
{
    /** @var list<string> */
    public array $calls = [];

    /** @var array<int, list<array<string, mixed>>> values by category ID */
    public array $values = [];

    public function exchangeAuthorizationCode(string $clientId, #[\SensitiveParameter] string $clientSecret, #[\SensitiveParameter] string $code, string $redirectUri, #[\SensitiveParameter] string $codeVerifier): string
    {
        $this->calls[] = 'exchange';

        return 'ct-token';
    }

    public function whoami(Credential $user): WhoAmI
    {
        $this->calls[] = 'whoami';

        return new WhoAmI(4, 'user4');
    }

    public function globalPermissions(Credential $user): Permissions
    {
        $this->calls[] = 'permissions';

        return new Permissions(['ctpassstore' => ['view' => true]]);
    }

    public function activeGroupIds(Credential $user, int $personId): array
    {
        $this->calls[] = "groups:$personId";

        return [7];
    }

    public function serviceUserGlobalPermissions(): Permissions
    {
        $this->calls[] = 'service-permissions';

        return new Permissions(['ctpassstore' => ['view' => false]]);
    }

    public function verifyLogin(string $username, #[\SensitiveParameter] string $password): ?LoginResult
    {
        $this->calls[] = "verify:$username";

        return null;
    }

    public function personStatus(int $personId): PersonStatus
    {
        $this->calls[] = "status:$personId";

        return PersonStatus::Archived;
    }

    public function activePersonIds(array $personIds): array
    {
        $this->calls[] = 'active';

        return $personIds;
    }

    public function personDepartmentIds(): array
    {
        $this->calls[] = 'departments';

        return [1];
    }

    public function getModuleByKey(string $key): array
    {
        $this->calls[] = "module:$key";

        return ['id' => 5];
    }

    public function getCategories(int $moduleId): array
    {
        $this->calls[] = "categories:$moduleId";

        return [['id' => 10, 'name' => 'settings'], ['id' => 11, 'name' => 'access'], ['id' => 12, 'name' => 'passwordStore']];
    }

    public function getValues(int $moduleId, int $categoryId): array
    {
        $this->calls[] = "values:$moduleId:$categoryId";

        return $this->values[$categoryId] ?? [];
    }

    public function createValue(int $moduleId, int $categoryId, string $value): int
    {
        $this->calls[] = "create:$categoryId";

        return 99;
    }

    public function updateValue(int $moduleId, int $categoryId, int $valueId, string $value): void
    {
        $this->calls[] = "update:$categoryId:$valueId";
    }

    public function deleteValue(int $moduleId, int $categoryId, int $valueId): void
    {
        $this->calls[] = "delete:$categoryId:$valueId";
    }
}
