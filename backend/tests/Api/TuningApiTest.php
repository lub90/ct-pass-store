<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Api;

use CtPassStore\Config\Tuning;
use CtPassStore\Http\Problem\ProblemType;
use CtPassStore\Infrastructure\Kv\KvSchema;
use CtPassStore\Tests\Support\FrozenClock;
use PHPUnit\Framework\Attributes\DataProvider;

/**
 * The operator's `config/tuning.php` values reach the running app (tuning design 4.3).
 */
final class TuningApiTest extends ApiTestCase
{
    private const CLEANUP_TOKEN = 'test-cleanup-token-not-a-secret-test-cleanup-token';

    private function tuningWith(string $key, int $value): Tuning
    {
        $values = array_map(static fn(array $range): int => $range['default'], Tuning::RANGES);
        $values[$key] = $value;

        return new Tuning(
            $values['CT_TIMEOUT_SECONDS'],
            $values['SETTINGS_CACHE_SECONDS'],
            $values['KV_IDS_CACHE_SECONDS'],
            $values['PERSON_CACHE_SECONDS'],
            $values['CLEANUP_DEADLINE_SECONDS'],
            $values['CLEANUP_COOLDOWN_SECONDS'],
        );
    }

    private function changeOwnEntry(): \Psr\Http\Message\ResponseInterface
    {
        return $this->request('PUT', '/v1/entries/' . self::USER, self::USER);
    }

    public function testTheConfiguredSettingsCacheTimeApplies(): void
    {
        $this->tuning = $this->tuningWith('SETTINGS_CACHE_SECONDS', 60);
        self::assertSame(200, $this->changeOwnEntry()->getStatusCode());
        $category = $this->categoryIds[KvSchema::SETTINGS_CATEGORY];
        $raw = json_decode((string) $this->churchTools->storedValues($category)[0]['value'], true, 512, JSON_THROW_ON_ERROR);
        $this->churchTools->clearValues($category);
        $this->churchTools->seedValue($category, json_encode([KvSchema::SETTING_REQUIRE_PRIMARY_PASSWORD => true] + $raw, JSON_THROW_ON_ERROR));

        $this->clock->advance(59);
        self::assertSame(200, $this->changeOwnEntry()->getStatusCode(), 'Still the cached settings.');
        $this->clock->advance(2);
        $this->assertProblem(ProblemType::PrimaryPasswordRequired, $this->changeOwnEntry());
    }

    public function testTheConfiguredCooldownApplies(): void
    {
        $this->cleanupToken = self::CLEANUP_TOKEN;
        $this->tuning = $this->tuningWith('CLEANUP_COOLDOWN_SECONDS', 900);
        $headers = ['Authorization' => 'Bearer ' . self::CLEANUP_TOKEN];
        self::assertSame(200, $this->request('POST', '/v1/cleanup', null, null, $headers)->getStatusCode());

        $this->clock->advance(601);
        $response = $this->request('POST', '/v1/cleanup', null, null, $headers);

        $this->assertProblem(ProblemType::CleanupTooSoon, $response);
        self::assertSame('299', $response->getHeaderLine('Retry-After'));
    }

    public function testTheConfiguredPersonCacheApplies(): void
    {
        $this->tuning = $this->tuningWith('PERSON_CACHE_SECONDS', 60);
        $this->seedEntry(self::OTHER);
        self::assertSame(200, $this->request('GET', '/v1/entries/' . self::OTHER, self::READER_CLIENT)->getStatusCode());
        $this->churchTools->removePerson(self::OTHER);

        $this->clock->advance(61);

        $this->assertProblem(ProblemType::PersonNotFound, $this->request('GET', '/v1/entries/' . self::OTHER, self::READER_CLIENT));
    }

    public function testAValidFileThroughBootstrapIsActive(): void
    {
        $this->tuningFile = ['PERSON_CACHE_SECONDS' => 60];
        // bootstrap() has no clock: the token must be valid by the system clock.
        $this->clock = new FrozenClock('now');

        $tests = $this->json($this->request('GET', '/v1/test', self::ADMIN))['tests'];

        $messages = array_column($tests, 'message', 'name');
        self::assertSame('Changed in config/tuning.php: PERSON_CACHE_SECONDS=60 (default 600).', $messages['Tuning'] ?? null);
    }

    public function testTheConfiguredIdsCacheTimeApplies(): void
    {
        $this->tuning = $this->tuningWith('KV_IDS_CACHE_SECONDS', 300);
        self::assertSame(200, $this->changeOwnEntry()->getStatusCode());
        $lookups = $this->churchTools->countCalls(['getModuleByKey']);
        self::assertGreaterThan(0, $lookups);

        $this->clock->advance(299);
        self::assertSame(200, $this->changeOwnEntry()->getStatusCode());
        self::assertSame($lookups, $this->churchTools->countCalls(['getModuleByKey']), 'Still the cached IDs.');

        $this->clock->advance(2);
        self::assertSame(200, $this->changeOwnEntry()->getStatusCode());
        self::assertSame($lookups + 1, $this->churchTools->countCalls(['getModuleByKey']), 'The IDs were looked up again.');
    }

    /**
     * @return iterable<string, array{int|null, bool}>
     */
    public static function deadlines(): iterable
    {
        yield 'configured 5 seconds' => [5, false];
        yield 'default 20 seconds' => [null, true];
    }

    #[DataProvider('deadlines')]
    public function testTheConfiguredDeadlineApplies(?int $deadline, bool $complete): void
    {
        $this->cleanupToken = self::CLEANUP_TOKEN;
        $this->tuning = $deadline === null ? null : $this->tuningWith('CLEANUP_DEADLINE_SECONDS', $deadline);
        $this->seedEntry(4711);
        $this->seedEntry(4712);
        // Each person lookup takes three seconds: past half of 5, but not of 20.
        for ($i = 0; $i < 2; ++$i) {
            $this->churchTools->beforeNext('personStatus', fn() => $this->clock->advance(3));
        }

        $response = $this->request('POST', '/v1/cleanup?apply=1', null, null, ['Authorization' => 'Bearer ' . self::CLEANUP_TOKEN]);

        self::assertSame(200, $response->getStatusCode());
        self::assertSame($complete, $this->json($response)['complete']);
    }

    public function testTheConfiguredTimeoutReachesTheRealClientThroughBootstrap(): void
    {
        $this->tuningFile = ['CT_TIMEOUT_SECONDS' => 9];
        $this->clock = new FrozenClock('now');
        $seen = [];
        $this->httpHandler = static function (\Psr\Http\Message\RequestInterface $request, array $options) use (&$seen): \GuzzleHttp\Promise\PromiseInterface {
            $seen[] = $options;

            return new \GuzzleHttp\Promise\FulfilledPromise(new \GuzzleHttp\Psr7\Response(500));
        };

        $this->request('GET', '/v1/test', self::ADMIN);

        self::assertNotSame([], $seen, 'The app made no ChurchTools request.');
        self::assertSame(9.0, $seen[0][\GuzzleHttp\RequestOptions::TIMEOUT]);
        self::assertSame(9.0, $seen[0][\GuzzleHttp\RequestOptions::CONNECT_TIMEOUT]);
    }
}
