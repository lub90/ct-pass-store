<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Http;

use CtPassStore\Application\Auth\AddressLimit;
use CtPassStore\Application\Cleanup\CleanupCooldown;
use CtPassStore\Application\Cleanup\CleanupLock;
use CtPassStore\Application\Cleanup\CleanupOrphans;
use CtPassStore\Application\GonePersons;
use CtPassStore\Application\Port\AddressLimiter;
use CtPassStore\Application\Port\CooldownStore;
use CtPassStore\Http\Controller\CleanupController;
use CtPassStore\Infrastructure\ChurchTools\ChurchToolsPersonDirectory;
use CtPassStore\Infrastructure\Kv\ExtensionData;
use CtPassStore\Infrastructure\Kv\KvPasswordRepository;
use CtPassStore\Infrastructure\Kv\KvSchema;
use CtPassStore\Infrastructure\Kv\KvSettingsRepository;
use CtPassStore\Tests\Support\FakeChurchToolsClient;
use CtPassStore\Tests\Support\FrozenClock;
use PHPUnit\Framework\TestCase;
use Psr\Log\NullLogger;
use Slim\Psr7\Factory\ResponseFactory;
use Slim\Psr7\Factory\ServerRequestFactory;

/**
 * The cleanup deadline (cleanup design 5.3, C9) as a constructor parameter, bounded by MAX_DEADLINE_SECONDS.
 */
final class CleanupControllerTest extends TestCase
{
    private const TOKEN = 'cleanup-token-for-the-controller-test';

    private FakeChurchToolsClient $fake;
    private FrozenClock $clock;
    private string $lockFile;

    protected function setUp(): void
    {
        $this->clock = new FrozenClock();
        $this->lockFile = sys_get_temp_dir() . '/ctps-cleanup-ctrl-' . bin2hex(random_bytes(6)) . '.lock';
        $this->fake = new FakeChurchToolsClient();
        $this->fake->setServiceUserPermissions(['churchdb' => [
            'view' => true,
            'view alldata' => [1],
            'view archive' => true,
            'view hidden persons' => true,
        ]]);
        $categories = $this->fake->addModule(KvSchema::EXTENSION_KEY, [
            KvSchema::PASSWORD_CATEGORY,
            KvSchema::SETTINGS_CATEGORY,
            KvSchema::ENCRYPTION_CATEGORY,
        ]);
        $this->fake->seedValue($categories[KvSchema::SETTINGS_CATEGORY], json_encode([
            KvSchema::SETTING_REQUIRE_PRIMARY_PASSWORD => true,
            KvSchema::SETTING_ALLOW_CUSTOM_PASSWORD => false,
            KvSchema::SETTING_PASSWORD_LENGTH => 16,
            KvSchema::SETTING_BACKEND_URL => 'https://backend.example.org/ctpassstore',
        ], JSON_THROW_ON_ERROR));
        foreach ([4711, 4712] as $gone) {
            $this->fake->seedValue($categories[KvSchema::PASSWORD_CATEGORY], json_encode([
                KvSchema::ENTRY_PERSON_ID => $gone,
                KvSchema::ENTRY_CIPHERTEXT => 'c2VjcmV0',
            ], JSON_THROW_ON_ERROR));
        }
    }

    protected function tearDown(): void
    {
        @unlink($this->lockFile);
    }

    private function controller(int ...$deadline): CleanupController
    {
        $logger = new NullLogger();
        $directory = new ChurchToolsPersonDirectory($this->fake);
        $cooldownStore = new class implements CooldownStore {
            public function startIfDue(string $name, int $seconds): ?int
            {
                return null;
            }
        };
        $limiter = new class implements AddressLimiter {
            public function hit(AddressLimit $limit, string $remoteAddr): void {}
        };

        return new CleanupController(
            self::TOKEN,
            new CleanupOrphans(
                new KvPasswordRepository(new ExtensionData($this->fake), $logger),
                new KvSettingsRepository(new ExtensionData($this->fake), $logger),
                $directory,
                new GonePersons($directory, $this->clock),
                $this->clock,
                $logger,
            ),
            new CleanupLock($this->lockFile),
            new CleanupCooldown($cooldownStore),
            $limiter,
            $this->clock,
            $logger,
            ...$deadline,
        );
    }

    /**
     * @return array<string, mixed>
     */
    private function runCleanup(CleanupController $controller, int $advanceBeforeFirstLookup): array
    {
        $this->fake->beforeNext('personStatus', fn() => $this->clock->advance($advanceBeforeFirstLookup));
        $request = (new ServerRequestFactory())
            ->createServerRequest('POST', 'https://backend.example.org/v1/cleanup?apply=1', ['REMOTE_ADDR' => '203.0.113.7'])
            ->withQueryParams(['apply' => '1'])
            ->withHeader('Authorization', 'Bearer ' . self::TOKEN);

        $response = $controller->run($request, (new ResponseFactory())->createResponse());

        self::assertSame(200, $response->getStatusCode());

        return json_decode((string) $response->getBody(), true, 8, JSON_THROW_ON_ERROR);
    }

    /** The lookups stop at half the deadline: nine seconds are before the halfway point of the default 20. */
    public function testTheDefaultDeadlineIsTwentySeconds(): void
    {
        self::assertSame(20, CleanupController::MAX_DEADLINE_SECONDS);

        $report = $this->runCleanup($this->controller(), 9);

        self::assertTrue($report['complete']);
        self::assertSame(2, $report['deleted']);
    }

    /** Eleven seconds are past the halfway point of 20: no further lookup starts, but the delete still does. */
    public function testTheDefaultDeadlineStopsLookupsAfterTenSeconds(): void
    {
        $report = $this->runCleanup($this->controller(), 11);

        self::assertFalse($report['complete']);
        self::assertSame(1, $report['deleted']);
    }

    public function testAConfiguredDeadlineIsUsed(): void
    {
        // Three seconds are past the halfway point of 5, but still within the deadline: the delete still happens.
        $report = $this->runCleanup($this->controller(5), 3);

        self::assertFalse($report['complete']);
        self::assertSame(2, $report['checked']);
        self::assertSame(1, $report['gone']);
        self::assertSame(1, $report['deleted']);
    }

    public function testDeadlineAboveTwentyIsRejected(): void
    {
        foreach ([21, 0, -1] as $seconds) {
            try {
                $this->controller($seconds);
                self::fail("Expected an InvalidArgumentException for $seconds.");
            } catch (\InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
    }
}
