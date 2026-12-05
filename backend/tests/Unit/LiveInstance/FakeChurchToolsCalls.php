<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\LiveInstance;

use CtPassStore\Tests\Support\LiveInstance\ChurchToolsCalls;

/**
 * The module lookup, the settings, the persons endpoints and one category's values of a ChurchTools instance, in memory, for {@see TestPersonsTest},
 * {@see RunEntriesTest} and {@see LiveRunTest}. Records every call and sends nothing. Like ChurchTools, it refuses to delete an archived
 * person until it is brought back.
 */
final class FakeChurchToolsCalls extends ChurchToolsCalls
{
    /** @var list<array{method: string, path: string, token: string, json: array<string, mixed>|null}> */
    public array $calls = [];

    /** @var array<int, bool> person ID => archived; person 7 existed before the run */
    public array $people = [7 => false];

    /** The n-th `POST persons` (counting from 1) answers 500. */
    public ?int $createFailsAt = null;

    /** `POST persons` without the privacy fields answers 400 naming them. */
    public bool $needsPrivacy = false;

    /** Calls to this "METHOD path" throw, like ChurchToolsCalls after its last attempt. */
    public ?string $throwsOn = null;

    /** This person can't be deleted (403). */
    public ?int $undeletable = null;

    public int $masterdataStatus = 200;

    public const VALUES = 'custommodules/1/customdatacategories/2/customdatavalues';

    /** @var array<int, string> value ID => raw value of the category at {@see VALUES} */
    public array $values = [];

    public int $valuesStatus = 200;

    /** The status `POST` of a value answers. */
    public int $valueCreateStatus = 201;

    /** The ID a successful `POST` of a value answers instead of a new one; nothing is stored then. */
    public ?int $valueCreateId = null;

    /** A successful `POST persons` answers 201 without an ID. */
    public bool $createWithoutId = false;

    /** The settings category of the module at {@see MODULE}, holding one raw settings object. */
    public const SETTINGS = 'custommodules/1/customdatacategories/5/customdatavalues';

    /** @var array<string, mixed> the raw settings object at {@see SETTINGS} */
    public array $settings = ['requirePasswordForPasswordChange' => true];

    /** @var array<int, int> value ID => the status its DELETE answers instead */
    public array $valueDeleteStatus = [];

    private int $nextId = 500;

    private int $creates = 0;

    public function __construct()
    {
        parent::__construct('https://fake.church.tools.invalid/api');
    }

    public function call(string $method, string $path, #[\SensitiveParameter] string $loginToken, ?array $json = null): array
    {
        $this->calls[] = ['method' => $method, 'path' => $path, 'token' => $loginToken, 'json' => $json];
        if ($this->throwsOn === "$method $path") {
            throw new \RuntimeException("$method $path: ChurchTools didn't answer after 5 attempts.");
        }

        return match (true) {
            $method === 'GET' && $path === 'custommodules/ctpassstore' => self::answer(200, ['data' => ['id' => 1]]),
            $method === 'GET' && $path === 'custommodules/1/customdatacategories' => self::answer(200, ['data' => [
                ['id' => 5, 'name' => 'settings'],
                ['id' => 2, 'name' => 'passwordStore'],
            ]]),
            $method === 'GET' && $path === self::SETTINGS => self::answer(200, ['data' => [['id' => 1, 'value' => json_encode($this->settings, JSON_THROW_ON_ERROR)]]]),
            $method === 'GET' && $path === 'person/masterdata' => self::answer($this->masterdataStatus, ['data' => [
                'departments' => [['id' => 11], ['id' => 12]],
                'campuses' => [['id' => 21]],
                'statuses' => [['id' => 31], ['id' => 32]],
            ]]),
            $method === 'POST' && $path === 'persons' => $this->create($json ?? []),
            (bool) preg_match('#^persons/(\d+)/(archive|unarchive)$#', $path, $m) && $method === 'POST' => $this->archive((int) $m[1], $m[2] === 'archive'),
            (bool) preg_match('#^persons/(\d+)$#', $path, $m) && $method === 'DELETE' => $this->delete((int) $m[1]),
            (bool) preg_match('#^persons/(\d+)$#', $path, $m) && $method === 'GET' => self::answer(isset($this->people[(int) $m[1]]) ? 200 : 404, null),
            $method === 'GET' && $path === self::VALUES => $this->listValues(),
            $method === 'POST' && $path === self::VALUES => $this->createValue($json ?? []),
            $method === 'DELETE' && str_starts_with($path, self::VALUES . '/') => $this->deleteValue((int) substr($path, strlen(self::VALUES) + 1)),
            default => throw new \LogicException("Unexpected call $method $path."),
        };
    }

    /**
     * @return list<string> "METHOD path" of every call, in order
     */
    public function requests(): array
    {
        return array_map(static fn(array $call): string => $call['method'] . ' ' . $call['path'], $this->calls);
    }

    /**
     * @return array{status: int, body: array<mixed>|null, bytes: int, ms: float}
     */
    private function listValues(): array
    {
        if ($this->valuesStatus !== 200) {
            return self::answer($this->valuesStatus, null);
        }
        $data = [];
        foreach ($this->values as $id => $value) {
            $data[] = ['id' => $id, 'dataCategoryId' => 2, 'value' => $value];
        }

        return self::answer(200, ['data' => $data]);
    }

    /**
     * @param array<string, mixed> $body
     * @return array{status: int, body: array<mixed>|null, bytes: int, ms: float}
     */
    private function createValue(array $body): array
    {
        if ($this->valueCreateStatus !== 201) {
            return self::answer($this->valueCreateStatus, null);
        }
        if ($this->valueCreateId !== null) {
            return self::answer(201, ['data' => ['id' => $this->valueCreateId]]);
        }
        $id = $this->nextId++;
        $this->values[$id] = (string) ($body['value'] ?? '');

        return self::answer(201, ['data' => ['id' => $id]]);
    }

    /**
     * @return array{status: int, body: array<mixed>|null, bytes: int, ms: float}
     */
    private function deleteValue(int $id): array
    {
        if (isset($this->valueDeleteStatus[$id])) {
            return self::answer($this->valueDeleteStatus[$id], null);
        }
        if (!isset($this->values[$id])) {
            return self::answer(404, null);
        }
        unset($this->values[$id]);

        return self::answer(204, null);
    }

    /**
     * @param array<string, mixed> $body
     * @return array{status: int, body: array<mixed>|null, bytes: int, ms: float}
     */
    private function create(array $body): array
    {
        if ($this->needsPrivacy && !isset($body['privacyPolicyAgreementTypeId'])) {
            return self::answer(400, ['errors' => [
                ['fieldId' => 'privacyPolicyAgreementTypeId', 'args' => ['validOptions' => '3,4']],
                ['fieldId' => 'privacyPolicyAgreementWhoId', 'args' => ['validOptions' => [5, 6]]],
                ['fieldId' => 'lastName', 'args' => ['validOptions' => null]],
            ]]);
        }
        $this->creates++;
        if ($this->creates === $this->createFailsAt) {
            return self::answer(500, null);
        }
        if ($this->createWithoutId) {
            return self::answer(201, ['data' => []]);
        }
        $id = $this->nextId++;
        $this->people[$id] = false;

        return self::answer(201, ['data' => ['id' => $id]]);
    }

    /**
     * @return array{status: int, body: array<mixed>|null, bytes: int, ms: float}
     */
    private function archive(int $id, bool $archived): array
    {
        if (!isset($this->people[$id])) {
            return self::answer(404, null);
        }
        $this->people[$id] = $archived;

        return self::answer(200, null);
    }

    /**
     * @return array{status: int, body: array<mixed>|null, bytes: int, ms: float}
     */
    private function delete(int $id): array
    {
        if (!isset($this->people[$id])) {
            return self::answer(404, null);
        }
        if ($id === $this->undeletable) {
            return self::answer(403, null);
        }
        if ($this->people[$id]) {
            return self::answer(409, null);
        }
        unset($this->people[$id]);

        return self::answer(204, null);
    }

    /**
     * @param array<mixed>|null $body
     * @return array{status: int, body: array<mixed>|null, bytes: int, ms: float}
     */
    private static function answer(int $status, ?array $body): array
    {
        return ['status' => $status, 'body' => $body, 'bytes' => 0, 'ms' => 0.0];
    }
}
