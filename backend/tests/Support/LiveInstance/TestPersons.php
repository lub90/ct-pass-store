<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support\LiveInstance;

use PHPUnit\Framework\Assert;

/**
 * The persons a test against a live instance creates with the admin login token, and only those: it archives and
 * deletes only persons it created, and teardown removes every person it created (also after a failed create), bringing
 * an archived one back first. Persons are named "CtPassStore <prefix> 01", "… 02" and so on.
 *
 * A failed request during create, archive or delete fails the test; teardown never throws, it records what failed.
 */
final class TestPersons
{
    /** @var list<int> */
    private array $ids = [];

    private bool $privacyFieldsNeeded = false;

    private int $deleted = 0;

    /** @var list<string> */
    private array $errors = [];

    public function __construct(
        private readonly ChurchToolsCalls $ct,
        #[\SensitiveParameter]
        private readonly string $adminLoginToken,
        private readonly string $namePrefix,
    ) {}

    /**
     * Creates `$count` persons, numbered on from the ones created before. Each is remembered as soon as ChurchTools confirms it, so teardown also removes the
     * ones created before a failure.
     *
     * @return list<int> the IDs of the persons created by this call
     */
    public function create(int $count): array
    {
        $response = $this->ct->call('GET', 'person/masterdata', $this->adminLoginToken);
        Assert::assertSame(200, $response['status'], "GET person/masterdata answered {$response['status']}.");
        $master = $response['body']['data'] ?? [];
        $base = [
            'firstName' => 'CtPassStore',
            'departmentIds' => [(int) $master['departments'][0]['id']],
            'campusId' => (int) $master['campuses'][0]['id'],
            'statusId' => (int) $master['statuses'][0]['id'],
        ];
        $privacy = null;
        $created = [];
        for ($n = 1; $n <= $count; $n++) {
            $i = count($this->ids) + 1;
            $body = $base + ['lastName' => sprintf('%s %02d', $this->namePrefix, $i)] + ($privacy ?? []);
            $response = $this->ct->call('POST', 'persons', $this->adminLoginToken, $body);
            if ($response['status'] === 400 && $privacy === null) {
                $privacy = $this->privacyFields($response['body'] ?? []);
                $response = $this->ct->call('POST', 'persons', $this->adminLoginToken, $body + $privacy);
            }
            $id = (int) ($response['body']['data']['id'] ?? 0);
            Assert::assertContains($response['status'], [200, 201], "Creating person $i failed with {$response['status']}.");
            Assert::assertGreaterThan(0, $id);
            $this->ids[] = $id;
            $created[] = $id;
        }
        $this->privacyFieldsNeeded = $this->privacyFieldsNeeded || $privacy !== null;

        return $created;
    }

    /**
     * @return list<int> every person created so far, in order
     */
    public function ids(): array
    {
        return $this->ids;
    }

    /** Whether ChurchTools asked for the privacy agreement fields when creating a person. */
    public function privacyFieldsNeeded(): bool
    {
        return $this->privacyFieldsNeeded;
    }

    /**
     * @param list<int> $ids persons this object created; any other ID refuses the whole call before anything is sent
     */
    public function archive(array $ids): void
    {
        $this->refuseForeign($ids);
        foreach ($ids as $id) {
            Assert::assertContains($this->ct->call('POST', "persons/$id/archive", $this->adminLoginToken)['status'], [200, 201, 204], "Archiving $id failed.");
        }
    }

    /**
     * @param list<int> $ids persons this object created; any other ID refuses the whole call before anything is sent
     */
    public function delete(array $ids): void
    {
        $this->refuseForeign($ids);
        foreach ($ids as $id) {
            Assert::assertContains($this->ct->call('DELETE', "persons/$id", $this->adminLoginToken)['status'], [200, 204], "Deleting $id failed.");
        }
    }

    /**
     * Deletes every person this object created (an archived one is brought back first) and checks that each is gone.
     * Never throws: {@see deletedCount()} and {@see teardownErrors()} tell how it went.
     */
    public function teardown(): void
    {
        foreach ($this->ids as $id) {
            try {
                $status = $this->ct->call('DELETE', "persons/$id", $this->adminLoginToken)['status'];
                if ($status >= 400 && $status !== 404) {
                    // An archived person may have to be brought back first.
                    $this->ct->call('POST', "persons/$id/unarchive", $this->adminLoginToken);
                    $status = $this->ct->call('DELETE', "persons/$id", $this->adminLoginToken)['status'];
                }
                $after = $this->ct->call('GET', "persons/$id", $this->adminLoginToken)['status'];
                if ($after === 404) {
                    $this->deleted++;
                } else {
                    $this->errors[] = "person $id still answers $after after DELETE ($status)";
                }
            } catch (\Throwable $e) {
                $this->errors[] = "person $id: " . $e->getMessage();
            }
        }
    }

    /** How many created persons teardown found gone. */
    public function deletedCount(): int
    {
        return $this->deleted;
    }

    /**
     * @return list<string> what failed in teardown, naming person IDs only
     */
    public function teardownErrors(): array
    {
        return $this->errors;
    }

    /**
     * @param list<int> $ids
     */
    private function refuseForeign(array $ids): void
    {
        $foreign = array_diff($ids, $this->ids);
        if ($foreign !== []) {
            throw new \LogicException('Refusing to touch persons this run did not create: ' . implode(', ', $foreign) . '.');
        }
    }

    /**
     * The first valid option of each privacy field named in a 400, and today's date (wizard spec 5, step 6).
     *
     * @param array<mixed> $body
     * @return array<string, int|string>
     */
    private function privacyFields(array $body): array
    {
        $fields = ['privacyPolicyAgreementDate' => date('Y-m-d')];
        foreach ($body['errors'] ?? [] as $error) {
            $options = $error['args']['validOptions'] ?? null;
            $field = (string) ($error['fieldId'] ?? $error['field'] ?? $error['args']['field'] ?? '');
            if ($options === null || !str_starts_with($field, 'privacyPolicyAgreement')) {
                continue;
            }
            $list = is_array($options) ? $options : explode(',', (string) $options);
            $fields[$field] = (int) trim((string) $list[0]);
        }
        Assert::assertArrayHasKey('privacyPolicyAgreementTypeId', $fields, 'The 400 when creating a person names no privacy options: ' . json_encode(array_map(static fn(mixed $e): mixed => is_array($e) ? array_keys($e) : $e, $body['errors'] ?? [])));

        return $fields;
    }
}
