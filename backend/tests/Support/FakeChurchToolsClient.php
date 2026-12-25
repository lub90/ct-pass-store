<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support;

use CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\Credential;
use CtPassStore\Infrastructure\ChurchTools\Exception\InvalidResponseException;
use CtPassStore\Infrastructure\ChurchTools\Exception\NotAuthenticatedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\NotFoundException;
use CtPassStore\Infrastructure\ChurchTools\Exception\OAuthClientRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\OAuthCodeRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\ServiceCredentialRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\ServiceLoginRejectedException;
use CtPassStore\Infrastructure\ChurchTools\FetchedToken;
use CtPassStore\Infrastructure\ChurchTools\LoginResult;
use CtPassStore\Infrastructure\ChurchTools\Permissions;
use CtPassStore\Infrastructure\ChurchTools\PersonStatus;
use CtPassStore\Infrastructure\ChurchTools\ServiceTokenFetcher;
use CtPassStore\Infrastructure\ChurchTools\ServiceUserPersonsRight;
use CtPassStore\Infrastructure\ChurchTools\WhoAmI;

/**
 * In-memory ChurchTools for unit and API tests (spec 6.6).
 *
 * It behaves like the real ChurchTools as far as the backend relies on it. The contract cases (catalog CT-06a)
 * keep it honest. Every call is recorded, and single calls can be made to fail.
 */
final class FakeChurchToolsClient implements ChurchToolsClient, ServiceTokenFetcher
{
    /** @var array<string, array<string, mixed>> person data per Authorization header */
    private array $people = [];

    /** @var array<string, array<string, mixed>> global permissions per Authorization header */
    private array $permissions = [];

    /** @var array<string, array{password: string, personId: int, status: string}> */
    private array $logins = [];

    /** @var array<int, string> login token per person ID, for fetch() */
    private array $loginTokens = [];

    /** @var array<string, array<string, mixed>> modules by key */
    private array $modules = [];

    /** @var array<int, list<array<string, mixed>>> categories by module ID */
    private array $categories = [];

    /** @var array<int, array<int, array<string, mixed>>> values by category ID, then value ID */
    private array $values = [];

    private int $nextId = 1;

    /** @var list<array{method: string, args: list<mixed>}> */
    private array $calls = [];

    /** @var array<string, list<\Throwable>> */
    private array $failures = [];

    private bool $idsAsStrings = false;

    /** @var array<int, list<\Throwable>> failures of getValues() per category */
    private array $readFailures = [];

    /** @var array<int, \Throwable> category ID => failure for the first read after the next createValue() there */
    private array $readFailuresAfterCreate = [];

    /** @var array{id: string, secret: string}|null */
    private ?array $oauthClient = null;

    /** @var array<string, array{verifier: string, redirectUri: string, token: string, client: string|null}> */
    private array $codes = [];

    /** @var array<string, list<\Closure(): void>> */
    private array $hooks = [];

    /** @var array<string, mixed> */
    private array $servicePermissions = [];

    /** @var array<int, bool> whether a person is archived, by person ID */
    private array $persons = [];

    /** @var array<int, true> persons for whom something in front of ChurchTools answers 404 */
    private array $foreign404 = [];

    /** @var list<int> */
    private array $personDepartments = [1];

    /** @var array<int, list<array{groupId: int, status: string}>> group memberships by person ID */
    private array $memberships = [];

    // ---------------------------------------------------------------- setup helpers

    /**
     * @param array<string, mixed> $permissions the user's `permissions/global` data
     */
    public function addUser(Credential $credential, int $personId, string $username, array $permissions): void
    {
        $this->people[$credential->authorizationHeader()] = ['id' => $personId, 'cmsUserId' => $username];
        $this->permissions[$credential->authorizationHeader()] = $permissions;
    }

    /**
     * The person may not see their own login name: `whoami` answers `cmsUserId: null` (measured, right `security level
     * view own data` missing).
     */
    public function hideUsername(Credential $credential): void
    {
        $this->people[$credential->authorizationHeader()]['cmsUserId'] = null;
    }

    /**
     * The OAuth client the fake accepts in exchangeAuthorizationCode().
     */
    public function setOAuthClient(string $clientId, string $clientSecret): void
    {
        $this->oauthClient = ['id' => $clientId, 'secret' => $clientSecret];
    }

    /**
     * An authorization code that can be exchanged once for `$accessToken`, with this verifier and redirect URI, by the
     * client it was issued to (by default the configured OAuth client).
     */
    public function addAuthorizationCode(string $code, string $codeVerifier, string $redirectUri, string $accessToken, ?string $issuedTo = null): void
    {
        $this->codes[$code] = ['verifier' => $codeVerifier, 'redirectUri' => $redirectUri, 'token' => $accessToken, 'client' => $issuedTo];
    }

    /**
     * Replaces what `whoami` returns for the credential, e.g. with malformed data.
     *
     * @param array<string, mixed> $whoami
     */
    public function setWhoami(Credential $credential, array $whoami): void
    {
        $this->people[$credential->authorizationHeader()] = $whoami;
    }

    public function addLogin(string $username, string $password, int $personId, string $status = LoginResult::STATUS_SUCCESS): void
    {
        $this->logins[$username] = ['password' => $password, 'personId' => $personId, 'status' => $status];
    }

    public function setLoginToken(int $personId, #[\SensitiveParameter] string $token): void
    {
        $this->loginTokens[$personId] = $token;
    }

    /**
     * @param array<string, mixed> $permissions
     */
    public function setServiceUserPermissions(array $permissions): void
    {
        $this->servicePermissions = $permissions;
    }

    /**
     * A group membership of a person, as `GET /persons/{id}/groups` lists it; `$status` is ChurchTools' status
     * (`active`, `waiting`, `requested`, `to_delete`).
     */
    public function addGroupMembership(int $personId, int $groupId, string $status = 'active'): void
    {
        $this->memberships[$personId][] = ['groupId' => $groupId, 'status' => $status];
    }

    /**
     * A person that exists in ChurchTools. Every other ID is unknown (deleted or never used).
     */
    public function addPerson(int $personId, bool $archived = false): void
    {
        $this->persons[$personId] = $archived;
    }

    /**
     * The person is deleted in ChurchTools from now on.
     */
    public function removePerson(int $personId): void
    {
        unset($this->persons[$personId]);
    }

    /**
     * Something in front of ChurchTools (proxy, firewall, maintenance page) answers the person's lookup with a 404
     * that isn't ChurchTools' error for the person. The real client then throws instead of answering `Gone`.
     */
    public function answerForeign404For(int $personId): void
    {
        $this->foreign404[$personId] = true;
    }

    /**
     * The departments of the instance (`person/masterdata`); `[1]` by default.
     *
     * @param list<int> $ids
     */
    public function setPersonDepartments(array $ids): void
    {
        $this->personDepartments = $ids;
    }

    /**
     * @param list<string> $categoryNames
     * @return array<string, int> category IDs by name
     */
    public function addModule(string $key, array $categoryNames): array
    {
        $moduleId = $this->nextId++;
        $this->modules[$key] = ['id' => $moduleId, 'shorty' => $key, 'name' => $key];
        $ids = [];
        foreach ($categoryNames as $name) {
            $categoryId = $this->nextId++;
            $this->categories[$moduleId][] = ['id' => $categoryId, 'customModuleId' => $moduleId, 'name' => $name, 'shorty' => $name];
            $this->values[$categoryId] = [];
            $ids[$name] = $categoryId;
        }

        return $ids;
    }

    /**
     * Removes a module with its categories and values, as uninstalling the extension does (test setup). Adding it
     * again gives new IDs, so IDs cached before are stale: ChurchTools answers 404 for them (spec 5.3.10).
     */
    public function removeModule(string $key): void
    {
        $moduleId = $this->modules[$key]['id'] ?? null;
        if (!is_int($moduleId)) {
            return;
        }
        foreach ($this->categories[$moduleId] ?? [] as $category) {
            unset($this->values[$category['id']]);
        }
        unset($this->modules[$key], $this->categories[$moduleId]);
    }

    /**
     * Puts a raw value into a category, bypassing the recorded calls (test setup).
     */
    public function seedValue(int $categoryId, string $value): int
    {
        $id = $this->nextId++;
        $this->values[$categoryId][$id] = ['id' => $id, 'dataCategoryId' => $categoryId, 'value' => $value];

        return $id;
    }

    /**
     * Removes all values of a category, bypassing the recorded calls (test setup).
     */
    public function clearValues(int $categoryId): void
    {
        $this->values[$categoryId] = [];
    }

    /**
     * The values of a category, as stored (test assertions).
     *
     * @return list<array<string, mixed>>
     */
    public function storedValues(int $categoryId): array
    {
        return array_values($this->values[$categoryId] ?? []);
    }

    /**
     * Lets the next call of `$method` throw `$exception`.
     */
    public function failNext(string $method, \Throwable $exception): void
    {
        $this->failures[$method][] = $exception;
    }

    /**
     * Lets getValues() return value IDs as strings, to check that they're still compared as integers.
     */
    public function returnValueIdsAsStrings(): void
    {
        $this->idsAsStrings = true;
    }

    /**
     * Lets the next getValues() **of this category** throw. Unlike failNext('getValues'), this can't hit another
     * read first, e.g. the settings that a PUT loads before the password store.
     */
    public function failNextRead(int $categoryId, \Throwable $exception): void
    {
        $this->readFailures[$categoryId][] = $exception;
    }

    /**
     * Lets the first getValues() of this category **after the next createValue() there** throw; earlier reads succeed.
     * Used to fail a read-back (catalog TS-06).
     */
    public function failReadAfterNextCreate(int $categoryId, \Throwable $exception): void
    {
        $this->readFailuresAfterCreate[$categoryId] = $exception;
    }

    /**
     * Runs `$hook` once, right before the next call of `$method` takes effect. Used to interleave a second request
     * with a first one, e.g. between its read and its write (catalog TR-02).
     *
     * @param \Closure(): void $hook
     */
    public function beforeNext(string $method, \Closure $hook): void
    {
        $this->hooks[$method][] = $hook;
    }

    /**
     * @return list<array{method: string, args: list<mixed>}>
     */
    public function calls(): array
    {
        return $this->calls;
    }

    /**
     * @param list<string> $methods
     */
    public function countCalls(array $methods): int
    {
        return count(array_filter($this->calls, static fn(array $call): bool => in_array($call['method'], $methods, true)));
    }

    public function writeCount(): int
    {
        return $this->countCalls(['createValue', 'updateValue', 'deleteValue']);
    }

    // ---------------------------------------------------------------- ChurchToolsClient

    public function exchangeAuthorizationCode(
        string $clientId,
        #[\SensitiveParameter]
        string $clientSecret,
        #[\SensitiveParameter]
        string $code,
        string $redirectUri,
        #[\SensitiveParameter]
        string $codeVerifier,
    ): string {
        $this->record(__FUNCTION__, [$clientId, $redirectUri]);

        if ($this->oauthClient === null || $this->oauthClient['id'] !== $clientId || !hash_equals($this->oauthClient['secret'], $clientSecret)) {
            throw new OAuthClientRejectedException('POST oauth/access_token: ChurchTools answered 401 (invalid_client).');
        }
        $grant = $this->codes[$code] ?? null;
        // A code is used up by the first attempt, even a failed one, as with ChurchTools' OAuth server.
        unset($this->codes[$code]);
        if ($grant === null || $grant['redirectUri'] !== $redirectUri || !hash_equals($grant['verifier'], $codeVerifier)
            || ($grant['client'] !== null && $grant['client'] !== $clientId)) {
            throw new OAuthCodeRejectedException('POST oauth/access_token: ChurchTools answered 400 (invalid_grant).');
        }

        return $grant['token'];
    }

    public function whoami(Credential $user): WhoAmI
    {
        $this->record(__FUNCTION__, [$user->scheme()]);

        // The same shape check as the real client, so malformed data fails the same way.
        return WhoAmI::fromData($this->people[$user->authorizationHeader()] ?? throw new NotAuthenticatedException('GET whoami: ChurchTools answered 401.'));
    }

    public function globalPermissions(Credential $user): Permissions
    {
        $this->record(__FUNCTION__, [$user->scheme()]);

        return new Permissions($this->permissions[$user->authorizationHeader()] ?? throw new NotAuthenticatedException('GET permissions/global: ChurchTools answered 401.'));
    }

    public function activeGroupIds(Credential $user, int $personId): array
    {
        $this->record(__FUNCTION__, [$user->scheme(), $personId]);
        if ($personId < 1) {
            throw new \InvalidArgumentException('IDs must be positive.');
        }
        if (!isset($this->people[$user->authorizationHeader()])) {
            throw new NotAuthenticatedException('GET persons/{id}/groups: ChurchTools answered 401.');
        }

        $ids = [];
        foreach ($this->memberships[$personId] ?? [] as $membership) {
            if ($membership['status'] === 'active') {
                $ids[] = $membership['groupId'];
            }
        }

        return array_values(array_unique($ids));
    }

    public function serviceUserGlobalPermissions(): Permissions
    {
        $this->record(__FUNCTION__, []);

        return new Permissions($this->servicePermissions);
    }

    public function verifyLogin(string $username, #[\SensitiveParameter] string $password): ?LoginResult
    {
        $this->record(__FUNCTION__, [$username]);

        $login = $this->logins[$username] ?? null;
        if ($login === null || !hash_equals($login['password'], $password)) {
            return null;
        }

        return new LoginResult($login['personId'], $login['status']);
    }

    public function fetch(string $login, #[\SensitiveParameter] string $password): FetchedToken
    {
        $this->record(__FUNCTION__, [$login]);

        $entry = $this->logins[$login] ?? null;
        if ($entry === null || !hash_equals($entry['password'], $password)) {
            throw new ServiceLoginRejectedException('ChurchTools rejected the service user\'s login name or password.');
        }
        if ($entry['status'] !== LoginResult::STATUS_SUCCESS) {
            throw new ServiceLoginRejectedException('ChurchTools asks the service user for a second factor. Turn off two-factor login for this person.');
        }
        $token = $this->loginTokens[$entry['personId']] ?? null;
        if ($token === null) {
            throw new InvalidResponseException('GET persons/{id}/logintoken: data is missing or not a usable token.');
        }

        return new FetchedToken($entry['personId'], $token);
    }

    public function personStatus(int $personId): PersonStatus
    {
        $this->record(__FUNCTION__, [$personId]);

        if (isset($this->foreign404[$personId])) {
            throw new InvalidResponseException('GET persons/{id}: ChurchTools answered 404, but not with its error for this person.');
        }
        if (!isset($this->persons[$personId])) {
            return PersonStatus::Gone;
        }
        $this->assertPersonsRight('GET persons/' . $personId);

        return $this->persons[$personId] ? PersonStatus::Archived : PersonStatus::Active;
    }

    public function activePersonIds(array $personIds): array
    {
        $this->record(__FUNCTION__, [$personIds]);
        if (count($personIds) > self::MAX_BATCH) {
            throw new \InvalidArgumentException('At most ' . self::MAX_BATCH . ' person IDs per call.');
        }

        // Without the right, ChurchTools leaves out every person the service user can't see.
        if (!$this->hasPersonsRight()) {
            return [];
        }

        return array_values(array_filter($personIds, fn(int $id): bool => isset($this->persons[$id]) && $this->persons[$id] === false));
    }

    public function personDepartmentIds(): array
    {
        $this->record(__FUNCTION__, []);

        return $this->personDepartments;
    }

    public function getModuleByKey(string $key): array
    {
        $this->record(__FUNCTION__, [$key]);

        return $this->modules[$key] ?? throw new NotFoundException("GET custommodules/$key: ChurchTools answered 404.");
    }

    public function getCategories(int $moduleId): array
    {
        $this->record(__FUNCTION__, [$moduleId]);

        return $this->categories[$moduleId] ?? throw new NotFoundException("GET custommodules/$moduleId/customdatacategories: ChurchTools answered 404.");
    }

    public function getValues(int $moduleId, int $categoryId): array
    {
        $this->record(__FUNCTION__, [$moduleId, $categoryId]);
        $this->assertCategory($moduleId, $categoryId);
        if (($this->readFailures[$categoryId] ?? []) !== []) {
            throw array_shift($this->readFailures[$categoryId]);
        }

        $values = array_values($this->values[$categoryId]);

        return $this->idsAsStrings
            ? array_map(static fn(array $v): array => ['id' => (string) $v['id']] + $v, $values)
            : $values;
    }

    public function createValue(int $moduleId, int $categoryId, string $value): int
    {
        $this->record(__FUNCTION__, [$moduleId, $categoryId, $value]);
        $this->assertCategory($moduleId, $categoryId);

        $id = $this->nextId++;
        $this->values[$categoryId][$id] = ['id' => $id, 'dataCategoryId' => $categoryId, 'value' => $value];
        if (isset($this->readFailuresAfterCreate[$categoryId])) {
            $this->readFailures[$categoryId][] = $this->readFailuresAfterCreate[$categoryId];
            unset($this->readFailuresAfterCreate[$categoryId]);
        }

        return $id;
    }

    public function updateValue(int $moduleId, int $categoryId, int $valueId, string $value): void
    {
        $this->record(__FUNCTION__, [$moduleId, $categoryId, $valueId, $value]);
        $this->assertCategory($moduleId, $categoryId);
        if (!isset($this->values[$categoryId][$valueId])) {
            throw new NotFoundException('PUT customdatavalues: ChurchTools answered 404.');
        }

        $this->values[$categoryId][$valueId]['value'] = $value;
    }

    public function deleteValue(int $moduleId, int $categoryId, int $valueId): void
    {
        $this->record(__FUNCTION__, [$moduleId, $categoryId, $valueId]);
        $this->assertCategory($moduleId, $categoryId);
        if (!isset($this->values[$categoryId][$valueId])) {
            throw new NotFoundException('DELETE customdatavalues: ChurchTools answered 404.');
        }

        unset($this->values[$categoryId][$valueId]);
    }

    // ---------------------------------------------------------------- internals

    /**
     * @param list<mixed> $args
     */
    private function record(string $method, array $args): void
    {
        $this->calls[] = ['method' => $method, 'args' => $args];

        if (($this->hooks[$method] ?? []) !== []) {
            // Removed before it runs, so calls made by the hook itself aren't intercepted again.
            $hook = array_shift($this->hooks[$method]);
            $hook();
        }

        if (($this->failures[$method] ?? []) !== []) {
            throw array_shift($this->failures[$method]);
        }
    }

    private function hasPersonsRight(): bool
    {
        return ServiceUserPersonsRight::missingIn(new Permissions($this->servicePermissions), $this->personDepartments) === [];
    }

    private function assertPersonsRight(string $what): void
    {
        if (!$this->hasPersonsRight()) {
            throw new ServiceCredentialRejectedException($what . ': ChurchTools answered 403.');
        }
    }

    private function assertCategory(int $moduleId, int $categoryId): void
    {
        foreach ($this->categories[$moduleId] ?? [] as $category) {
            if ($category['id'] === $categoryId) {
                return;
            }
        }
        throw new NotFoundException('customdatacategories: ChurchTools answered 404.');
    }
}
