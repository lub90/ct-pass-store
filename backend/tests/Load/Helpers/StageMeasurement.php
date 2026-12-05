<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Load\Helpers;

use CtPassStore\Tests\Support\LiveInstance\LiveRun;
use Random\Randomizer;

/**
 * The measurements of one load-test stage against the sandbox backend of a {@see LiveRun}: the KV list and a person
 * lookup directly, an unauthenticated request, reads with an empty and a warm persons cache, PUTs and the self-check.
 * A failed request stops the run; what looks wrong but answered (another ciphertext, a person with more than one
 * entry) is recorded as an anomaly.
 */
final class StageMeasurement
{
    private const READ_SAMPLE = 50;
    private const PUT_SAMPLE = 20;
    private const KV_SAMPLES = 5;

    /** @var list<string> */
    public array $anomalies = [];

    /**
     * @param \Closure(): string $adminToken issues a backend token of the fixture admin
     * @param array<int, string> $stored person ID => the ciphertext stored for them; the PUTs update it
     * @param list<int> $loadPersons the run's own persons, which get no PUT
     */
    public function __construct(
        private readonly LiveRun $run,
        private readonly \Closure $adminToken,
        public array $stored,
        private readonly array $loadPersons,
    ) {}

    /**
     * @return array<string, mixed> the stage's results
     */
    public function measure(int $stage): array
    {
        $sample = array_slice((new Randomizer())->shuffleArray(array_keys($this->stored)), 0, self::READ_SAMPLE);

        return $this->direct($sample) + $this->reads($sample) + $this->puts($stage) + $this->selfTest();
    }

    /**
     * The KV list alone, as the service user (the part every read and write pays), one person lookup as the existence
     * check makes it, and the PHP bootstrap without any ChurchTools call (an unauthenticated request).
     *
     * @param list<int> $sample
     * @return array<string, mixed>
     */
    private function direct(array $sample): array
    {
        $kv = [];
        $bytes = 0;
        for ($i = 0; $i < self::KV_SAMPLES; $i++) {
            $response = $this->run->serviceCall('GET', $this->run->valuesPath);
            $kv[] = $response['ms'];
            $bytes = $response['bytes'];
        }
        $lookups = [];
        foreach (array_slice($sample, 0, self::KV_SAMPLES) as $person) {
            $lookups[] = $this->run->serviceCall('GET', "persons/$person")['ms'];
        }
        $bare = [];
        for ($i = 0; $i < self::KV_SAMPLES; $i++) {
            $bare[] = $this->run->backend('GET', '/v1/entries/' . $sample[0], null, null, 401)['ms'];
        }

        return ['kvList' => Stats::of($kv), 'kvListBytes' => $bytes, 'personLookup' => Stats::of($lookups), 'noAuth401' => Stats::of($bare)];
    }

    /**
     * `GET /v1/entries/{id}` as admin, with an empty persons cache and again cached.
     *
     * @param list<int> $sample
     * @return array<string, mixed>
     */
    private function reads(array $sample): array
    {
        $sandbox = $this->run->sandbox();
        $sandbox->plantSettings($this->run->settings);
        $token = ($this->adminToken)();
        // Warms the ID cache (module, categories) with one request outside the sample.
        $persons = array_keys($this->stored);
        $this->run->backend('GET', '/v1/entries/' . $persons[array_key_last($persons)], $token, null, 200);

        $sandbox->clearPersonsCache();
        $uncached = array_map(fn(int $person): float => $this->read($person, $token), $sample);
        $cached = array_map(fn(int $person): float => $this->read($person, $token), $sample);

        return ['readUncached' => Stats::of($uncached), 'readCached' => Stats::of($cached)];
    }

    private function read(int $person, string $token): float
    {
        $response = $this->run->backend('GET', "/v1/entries/$person", $token, null, 200);
        if (($response['body']['secondaryPwd'] ?? null) !== $this->stored[$person]) {
            $this->anomalies[] = "GET of person $person returned another ciphertext than stored.";
        }

        return $response['ms'];
    }

    /**
     * `PUT` on entries the run created for existing persons; afterwards each of the run's persons has one entry.
     *
     * @return array<string, mixed>
     */
    private function puts(int $stage): array
    {
        $this->run->sandbox()->plantSettings($this->run->settings);
        $token = ($this->adminToken)();
        $writable = array_values(array_diff(array_keys($this->stored), $this->loadPersons));
        $puts = [];
        foreach (array_slice((new Randomizer())->shuffleArray($writable), 0, self::PUT_SAMPLE) as $person) {
            $body = ['secondaryPwd' => 'Load-' . bin2hex(random_bytes(4)) . '!1a'];
            $puts[] = $this->run->backend('PUT', "/v1/entries/$person", $token, $body, 204)['ms'];
            $get = $this->run->backend('GET', "/v1/entries/$person", $token, null, 200);
            $this->stored[$person] = (string) ($get['body']['secondaryPwd'] ?? '');
        }
        $perPerson = array_count_values($this->run->store(array_keys($this->stored)));
        foreach (array_keys($this->stored) as $person) {
            if (($perPerson[$person] ?? 0) !== 1) {
                $this->anomalies[] = "Stage $stage: person $person has " . ($perPerson[$person] ?? 0) . ' entries after the writes.';
            }
        }

        return ['put' => Stats::of($puts)];
    }

    /**
     * @return array<string, mixed>
     */
    private function selfTest(): array
    {
        $start = hrtime(true);
        $test = $this->run->backend('GET', '/v1/test', ($this->adminToken)(), null, null);
        $ms = round((hrtime(true) - $start) / 1e6, 1);
        $failed = [];
        foreach ($test['body']['tests'] ?? [] as $check) {
            if (($check['status'] ?? '') !== 'ok') {
                $failed[] = (string) ($check['name'] ?? '?');
            }
        }
        // The self-check reloads the real settings; put them back into the cache for what follows.
        $this->run->sandbox()->plantSettings($this->run->settings);

        return ['selfTestMs' => $ms, 'selfTestStatus' => $test['status'], 'selfTestFailedChecks' => $failed];
    }
}
