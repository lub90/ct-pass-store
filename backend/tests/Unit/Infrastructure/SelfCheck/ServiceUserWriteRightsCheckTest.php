<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Infrastructure\SelfCheck;

use CtPassStore\Application\SelfCheck\CheckOutcome;
use CtPassStore\Infrastructure\Kv\ExtensionData;
use CtPassStore\Infrastructure\Kv\KvSchema;
use CtPassStore\Infrastructure\SelfCheck\ServiceUserWriteRightsCheck;
use CtPassStore\Tests\Support\FakeChurchToolsClient;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * The service user may create, edit and delete values in `passwordStore` (spec 4.8; catalog TS-14).
 */
final class ServiceUserWriteRightsCheckTest extends TestCase
{
    private FakeChurchToolsClient $fake;

    /** @var array<string, int> */
    private array $ids;

    protected function setUp(): void
    {
        $this->fake = new FakeChurchToolsClient();
        $this->ids = $this->fake->addModule(KvSchema::EXTENSION_KEY, [KvSchema::SETTINGS_CATEGORY, KvSchema::ENCRYPTION_CATEGORY, KvSchema::PASSWORD_CATEGORY, KvSchema::ACCESS_CATEGORY]);
    }

    /**
     * The minimal service user: S1-S4 of the wizard spec (module `view`, view category and data on all four
     * categories, write rights on `passwordStore` only, the persons right).
     *
     * @param array<string, mixed> $overrides on top of the `ctpassstore` rights
     */
    private function grant(array $overrides = []): void
    {
        $all = array_values($this->ids);
        $store = $this->ids[KvSchema::PASSWORD_CATEGORY];
        $this->fake->setServiceUserPermissions([
            KvSchema::EXTENSION_KEY => $overrides + [
                'view' => true,
                'view custom category' => $all,
                'view custom data' => $all,
                'create custom data' => [$store],
                'edit custom data' => [$store],
                'delete custom data' => [$store],
            ],
            'churchdb' => ['view' => true, 'view alldata' => [1], 'view archive' => true, 'view hidden persons' => true],
        ]);
    }

    private function outcome(): CheckOutcome
    {
        return (new ServiceUserWriteRightsCheck($this->fake, new ExtensionData($this->fake)))->run();
    }

    public function testIsNamed(): void
    {
        self::assertSame('Service user write rights', (new ServiceUserWriteRightsCheck($this->fake, new ExtensionData($this->fake)))->name());
    }

    public function testTheMinimalServiceUserPasses(): void
    {
        $this->grant();

        self::assertTrue($this->outcome()->ok);
    }

    public function testWithoutDeleteCustomDataItFailsAndNamesIt(): void
    {
        $this->grant(['delete custom data' => []]);

        $result = $this->outcome();

        self::assertFalse($result->ok);
        self::assertStringContainsString('delete custom data', $result->message);
        self::assertStringNotContainsString('create custom data', $result->message);
        self::assertStringNotContainsString('edit custom data', $result->message);
        self::assertStringContainsString('see docs/configuration.md.', $result->message);
    }

    public function testNoRightsAtAllNamesAllThree(): void
    {
        $this->fake->setServiceUserPermissions([]);

        $result = $this->outcome();

        self::assertFalse($result->ok);
        foreach (['create custom data', 'edit custom data', 'delete custom data'] as $right) {
            self::assertStringContainsString($right, $result->message);
        }
    }

    /**
     * @return iterable<string, array{mixed}>
     */
    public static function unusableLists(): iterable
    {
        yield 'only another category' => [[1]];
        yield 'true' => [true];
        yield 'string' => ['all'];
        yield 'null' => [null];
    }

    #[DataProvider('unusableLists')]
    public function testAnythingButAListWithPasswordStoreCountsAsMissing(mixed $value): void
    {
        $this->grant(['create custom data' => $value]);

        $result = $this->outcome();

        self::assertFalse($result->ok);
        self::assertStringContainsString('create custom data', $result->message);
    }

    public function testRightsForSeveralCategoriesIncludingPasswordStorePass(): void
    {
        $this->grant(['edit custom data' => [$this->ids[KvSchema::PASSWORD_CATEGORY], $this->ids[KvSchema::SETTINGS_CATEGORY]]]);

        self::assertTrue($this->outcome()->ok);
    }
}
