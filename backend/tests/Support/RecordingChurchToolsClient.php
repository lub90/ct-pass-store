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
 * A minimal ChurchTools client that records every call as a short string, `name:argument:argument...` with every
 * argument (a secret, a credential or a stored value as hash(), the first eight hex digits of its SHA-256, so a test
 * can tell values apart without the recording ever holding one), and answers with fixed values. For tests of
 * wrappers that only forward (the contract sandbox's), where the in-memory FakeChurchToolsClient would say too much.
 */
final class RecordingChurchToolsClient implements ChurchToolsClient
{
    /** @var list<string> */
    public array $calls = [];

    /** @var array<int, list<array<string, mixed>>> values by category ID */
    public array $values = [];

    /** How a secret, a credential or a stored value appears in a recorded call. */
    public static function hash(string $value): string
    {
        return substr(hash('sha256', $value), 0, 8);
    }

    public function exchangeAuthorizationCode(string $clientId, #[\SensitiveParameter] string $clientSecret, #[\SensitiveParameter] string $code, string $redirectUri, #[\SensitiveParameter] string $codeVerifier): string
    {
        $this->calls[] = 'exchange:' . implode(':', [$clientId, self::hash($clientSecret), self::hash($code), $redirectUri, self::hash($codeVerifier)]);

        return 'ct-token';
    }

    public function whoami(Credential $user): WhoAmI
    {
        $this->calls[] = 'whoami:' . self::hash($user->authorizationHeader());

        return new WhoAmI(4, 'user4');
    }

    public function globalPermissions(Credential $user): Permissions
    {
        $this->calls[] = 'permissions:' . self::hash($user->authorizationHeader());

        return new Permissions(['ctpassstore' => ['view' => true]]);
    }

    public function activeGroupIds(Credential $user, int $personId): array
    {
        $this->calls[] = 'groups:' . self::hash($user->authorizationHeader()) . ":$personId";

        return [7];
    }

    public function serviceUserGlobalPermissions(): Permissions
    {
        $this->calls[] = 'service-permissions';

        return new Permissions(['ctpassstore' => ['view' => false]]);
    }

    public function verifyLogin(string $username, #[\SensitiveParameter] string $password): ?LoginResult
    {
        $this->calls[] = "verify:$username:" . self::hash($password);

        return null;
    }

    public function personStatus(int $personId): PersonStatus
    {
        $this->calls[] = "status:$personId";

        return PersonStatus::Archived;
    }

    public function activePersonIds(array $personIds): array
    {
        $this->calls[] = 'active:' . json_encode($personIds, JSON_THROW_ON_ERROR);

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
        $this->calls[] = "create:$moduleId:$categoryId:" . self::hash($value);

        return 99;
    }

    public function updateValue(int $moduleId, int $categoryId, int $valueId, string $value): void
    {
        $this->calls[] = "update:$moduleId:$categoryId:$valueId:" . self::hash($value);
    }

    public function deleteValue(int $moduleId, int $categoryId, int $valueId): void
    {
        $this->calls[] = "delete:$moduleId:$categoryId:$valueId";
    }
}
