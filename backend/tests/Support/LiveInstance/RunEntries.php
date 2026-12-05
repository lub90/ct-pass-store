<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support\LiveInstance;

use PHPUnit\Framework\Assert;

/**
 * Baseline protection for the values of one category (e.g. `passwordStore`) during a run against a live instance:
 * the values that existed before the run (the baseline) are never deleted, teardown deletes exactly the values the
 * run created, and the check afterwards compares what is left with the baseline. Calls go out with the service
 * user's token. Teardown and the check never throw; they report what failed, naming value IDs only.
 */
final class RunEntries
{
    /** @var array<int, string>|null value ID => raw value, before the run; null until the snapshot is taken */
    private ?array $baseline = null;

    public function __construct(
        private readonly ChurchToolsCalls $ct,
        #[\SensitiveParameter]
        private readonly string $serviceToken,
        private readonly string $valuesPath,
    ) {}

    /** Takes the baseline. A failed read fails the test, before the run writes anything. */
    public function snapshot(): void
    {
        $response = $this->ct->call('GET', $this->valuesPath, $this->serviceToken);
        Assert::assertSame(200, $response['status'], 'GET ' . preg_replace('/\d+/', '{n}', $this->valuesPath) . " answered {$response['status']}.");
        $baseline = [];
        foreach ($response['body']['data'] ?? [] as $value) {
            $baseline[(int) $value['id']] = (string) $value['value'];
        }
        $this->baseline = $baseline;
    }

    /**
     * @return array<int, string> value ID => raw value, before the run
     */
    public function baseline(): array
    {
        return $this->baseline ?? throw new \LogicException('No baseline was taken.');
    }

    public function isBaseline(int $id): bool
    {
        return isset($this->baseline[$id]);
    }

    /**
     * Deletes the values the run created: `$createdIds`, plus every value now in the category that belongs to one
     * of `$ownPersons` (the backend may have created one for them). A baseline value is never deleted, even if
     * named; without a snapshot nothing is deleted. If the category can't be read, `$createdIds` are still deleted.
     *
     * @param list<int> $createdIds
     * @param list<int> $ownPersons
     * @return array{deletedValues: int, notFound: int, errors: list<string>}
     */
    public function teardown(array $createdIds, array $ownPersons): array
    {
        $result = ['deletedValues' => 0, 'notFound' => 0, 'errors' => []];
        if ($this->baseline === null) {
            $result['errors'][] = 'values: no baseline was taken; nothing deleted';

            return $result;
        }
        $ours = array_fill_keys($createdIds, true);
        try {
            foreach ($this->current() as $id => $value) {
                $decoded = json_decode($value, true);
                $person = is_array($decoded) ? (int) ($decoded['personId'] ?? 0) : 0;
                if (!isset($this->baseline[$id]) && in_array($person, $ownPersons, true)) {
                    $ours[$id] = true;
                }
            }
        } catch (\Throwable $e) {
            $result['errors'][] = 'values: ' . $e->getMessage();
        }
        foreach (array_keys($ours) as $id) {
            if (isset($this->baseline[$id])) {
                continue; // never
            }
            try {
                $status = $this->ct->call('DELETE', $this->valuesPath . '/' . $id, $this->serviceToken)['status'];
            } catch (\Throwable $e) {
                $result['errors'][] = "DELETE value $id: " . $e->getMessage();

                continue;
            }
            if ($status === 404) {
                $result['notFound']++;
            } elseif ($status >= 200 && $status < 300) {
                $result['deletedValues']++;
            } else {
                $result['errors'][] = "DELETE value $id: $status";
            }
        }

        return $result;
    }

    /**
     * Compares the category with the baseline.
     *
     * @return array{verified: bool, finalCount: int|null, differences: list<string>, errors: list<string>}
     */
    public function verify(): array
    {
        if ($this->baseline === null) {
            return ['verified' => false, 'finalCount' => null, 'differences' => [], 'errors' => ['verify: no baseline was taken']];
        }
        try {
            $final = $this->current();
        } catch (\Throwable $e) {
            return ['verified' => false, 'finalCount' => null, 'differences' => [], 'errors' => ['verify: ' . $e->getMessage()]];
        }
        $differences = [];
        foreach ($this->baseline as $id => $value) {
            if (!isset($final[$id])) {
                $differences[] = "baseline value $id is missing";
            } elseif ($final[$id] !== $value) {
                $differences[] = "baseline value $id changed";
            }
        }
        foreach (array_keys(array_diff_key($final, $this->baseline)) as $id) {
            $differences[] = "value $id is left over";
        }
        ksort($final);
        $baseline = $this->baseline;
        ksort($baseline);

        return ['verified' => $final === $baseline, 'finalCount' => count($final), 'differences' => $differences, 'errors' => []];
    }

    /**
     * @return array<int, string> value ID => raw value, as the category holds them now
     * @throws \RuntimeException when the category doesn't answer 200, so an error never reads as an empty category
     */
    private function current(): array
    {
        $response = $this->ct->call('GET', $this->valuesPath, $this->serviceToken);
        if ($response['status'] !== 200) {
            throw new \RuntimeException('GET ' . preg_replace('/\d+/', '{n}', $this->valuesPath) . " answered {$response['status']}.");
        }
        $values = [];
        foreach ($response['body']['data'] ?? [] as $value) {
            $values[(int) $value['id']] = (string) $value['value'];
        }

        return $values;
    }
}
