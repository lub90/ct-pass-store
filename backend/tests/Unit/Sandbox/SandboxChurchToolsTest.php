<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Sandbox;

use CtPassStore\Infrastructure\ChurchTools\Credential;
use CtPassStore\Infrastructure\Kv\AccessParser;
use CtPassStore\Tests\Sandbox\SandboxChurchTools;
use CtPassStore\Tests\Support\RecordingChurchToolsClient;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * The contract sandbox's settings, admin-group and machine-client override (SandboxChurchTools) against a fake inner
 * client. Ported 1:1 from the extension's former sandbox-overrides.unit.test.ts. It runs in the backend's unit suite,
 * so the guard that keeps the sandbox from writing the instance's settings is checked on every `composer check`.
 */
final class SandboxChurchToolsTest extends TestCase
{
    private const KEY = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';

    private const SETTINGS = ['CPS_SANDBOX_SETTINGS' => '{"requirePasswordForPasswordChange":true,"allowCustomPassword":false}', 'CPS_SANDBOX_SETTINGS_CATEGORY_ID' => '10'];

    private const SETTINGS_VALUE = '{"requirePasswordForPasswordChange":false,"allowCustomPassword":true,"passwordLength":12,"backendUrl":"https://b.example/x"}';

    private RecordingChurchToolsClient $inner;

    /** How the recording fake shows a secret or a stored value. */
    private static function hashed(string $value): string
    {
        return RecordingChurchToolsClient::hash($value);
    }

    protected function setUp(): void
    {
        $this->inner = new RecordingChurchToolsClient();
        $this->inner->values[10] = [['id' => 1, 'dataCategoryId' => 10, 'value' => self::SETTINGS_VALUE]];
        $this->inner->values[12] = [['id' => 2, 'dataCategoryId' => 12, 'value' => '{"personId":3,"secondaryPwd":"c"}']];
    }

    /** @return array<string, mixed> */
    private static function client(): array
    {
        return ['id' => 'ct-radius-test', 'name' => 'ct-radius contract test', 'publicKeys' => [self::KEY], 'permissions' => ['entries:read'], 'createdAt' => '2026-11-15'];
    }

    /** @return array<string, mixed> */
    private static function badKeyClient(): array
    {
        return ['id' => 'bad-key', 'publicKeys' => ['not-a-key']] + self::client();
    }

    /** @return array{CPS_SANDBOX_MACHINE_CLIENTS: string} */
    private static function machineClients(mixed $list): array
    {
        return ['CPS_SANDBOX_MACHINE_CLIENTS' => json_encode($list, JSON_THROW_ON_ERROR)];
    }

    /** @param array<string, string|false> $env */
    private function wrap(array $env): \CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient
    {
        return SandboxChurchTools::wrap($this->inner, $env);
    }

    /** @return array<mixed> */
    private static function decode(string $json): array
    {
        $decoded = json_decode($json, true, 512, JSON_THROW_ON_ERROR);
        self::assertIsArray($decoded);

        return $decoded;
    }

    /** @param array<string, string|false> $env */
    private function accessValue(array $env): string
    {
        $value = $this->wrap($env)->getValues(5, SandboxChurchTools::ACCESS_CATEGORY_ID)[0]['value'];
        self::assertIsString($value);

        return $value;
    }

    /** @return array<string, array{array<string, string|false>}> */
    public static function withoutOverride(): array
    {
        return [
            'no variable' => [[]],
            'all empty' => [['CPS_SANDBOX_SETTINGS' => '', 'CPS_SANDBOX_ADMIN_GROUP_ID' => '', 'CPS_SANDBOX_MACHINE_CLIENTS' => '']],
            'all false (getenv)' => [['CPS_SANDBOX_SETTINGS' => false, 'CPS_SANDBOX_ADMIN_GROUP_ID' => false, 'CPS_SANDBOX_MACHINE_CLIENTS' => false]],
        ];
    }

    /** @param array<string, string|false> $env */
    #[DataProvider('withoutOverride')]
    public function testWithoutAnOverrideTheRealClientIsUsedAsItIs(array $env): void
    {
        self::assertSame($this->inner, $this->wrap($env));
    }

    /** @return array<string, array{array<string, string>}> */
    public static function malformedOverrides(): array
    {
        $cases = [];
        foreach (['[]', '[true]', 'true', '{}', 'not json', '{"passwordLength":64}', '{"allowCustomPassword":"false"}', '{"allowCustomPassword":1}', '{"adminGroupId":7}', '{"readOnly":true}', '{"allowCustomPassword":false,"passwordLength":true}'] as $s) {
            $cases["settings $s"] = [['CPS_SANDBOX_SETTINGS' => $s, 'CPS_SANDBOX_SETTINGS_CATEGORY_ID' => '10']];
        }
        $cases['settings without category id'] = [['CPS_SANDBOX_SETTINGS' => '{"allowCustomPassword":false}']];
        foreach (['0', '-10', '10.0', 'abc', ' 10', '1e2'] as $id) {
            $cases["settings category id $id"] = [['CPS_SANDBOX_SETTINGS' => '{"allowCustomPassword":false}', 'CPS_SANDBOX_SETTINGS_CATEGORY_ID' => $id]];
        }
        foreach (['0', '-7', '7a', '1.5'] as $id) {
            $cases["admin group id $id"] = [['CPS_SANDBOX_ADMIN_GROUP_ID' => $id]];
        }
        // Two paths: '[1e400]' decodes but can't be encoded again (the encode path); the 512-deep list is refused by
        // json_decode itself (the decode path). Keep both.
        $clients = ['{}', '{"0":{}}', json_encode(self::client(), JSON_THROW_ON_ERROR), '"x"', 'true', '1', 'null', 'not json', '[1e400]', str_repeat('[', 512) . str_repeat(']', 512)];
        foreach ($clients as $s) {
            $cases['machine clients ' . substr($s, 0, 30)] = [['CPS_SANDBOX_MACHINE_CLIENTS' => $s]];
        }

        return $cases;
    }

    /** @param array<string, string> $env */
    #[DataProvider('malformedOverrides')]
    public function testRefusesAMalformedOverrideSoTheSandboxDoesNotStart(array $env): void
    {
        $this->expectException(\InvalidArgumentException::class);
        $this->wrap($env);
    }

    /** @return array<string, array{string, array<string, string>}> */
    public static function idLengthCases(): array
    {
        $settings = ['CPS_SANDBOX_SETTINGS' => '{"allowCustomPassword":false}'];

        return [
            'admin group' => ['CPS_SANDBOX_ADMIN_GROUP_ID', []],
            'settings category' => ['CPS_SANDBOX_SETTINGS_CATEGORY_ID', $settings],
        ];
    }

    /**
     * @param array<string, string> $others the other variables the override needs
     */
    #[DataProvider('idLengthCases')]
    public function testAnIdOfEighteenDigitsIsAcceptedAndOneOfNineteenRefused(string $variable, array $others): void
    {
        $this->wrap([...$others, $variable => '999999999999999999']);

        $this->expectException(\InvalidArgumentException::class);
        $this->wrap([...$others, $variable => '1000000000000000000']);
    }

    public function testKeepsTheJsonErrorAsTheCauseWhenAListCanNotBeHandedOn(): void
    {
        try {
            $this->wrap(['CPS_SANDBOX_MACHINE_CLIENTS' => '[1e400]']);
            self::fail('no exception');
        } catch (\InvalidArgumentException $e) {
            self::assertInstanceOf(\JsonException::class, $e->getPrevious());
        }
    }

    public function testReplacesOnlyTheGivenSettingsOnlyInTheSettingsCategoryAndKeepsEveryOtherValue(): void
    {
        $c = $this->wrap(self::SETTINGS);
        $settings = $c->getValues(5, 10);
        self::assertCount(1, $settings);
        self::assertSame(1, $settings[0]['id']);
        self::assertSame(10, $settings[0]['dataCategoryId']);
        self::assertSame(
            ['requirePasswordForPasswordChange' => true, 'allowCustomPassword' => false, 'passwordLength' => 12, 'backendUrl' => 'https://b.example/x'],
            self::decode((string) $settings[0]['value']),
        );
        self::assertSame([['id' => 2, 'dataCategoryId' => 12, 'value' => '{"personId":3,"secondaryPwd":"c"}']], $c->getValues(5, 12));
        self::assertSame(['values:5:10', 'values:5:12'], $this->inner->calls);

        $one = $this->wrap(['CPS_SANDBOX_SETTINGS' => '{"allowCustomPassword":false}', 'CPS_SANDBOX_SETTINGS_CATEGORY_ID' => '10']);
        self::assertSame(
            ['requirePasswordForPasswordChange' => false, 'allowCustomPassword' => false, 'passwordLength' => 12, 'backendUrl' => 'https://b.example/x'],
            self::decode((string) $one->getValues(5, 10)[0]['value']),
        );
    }

    public function testLeavesASettingsValueThatIsNotAJsonObjectAndEveryValueCountToTheBackendsOwnChecks(): void
    {
        $this->inner->values[10] = [['id' => 1, 'value' => '[1]'], ['id' => 3, 'value' => 'x']];

        self::assertSame([['id' => 1, 'value' => '[1]'], ['id' => 3, 'value' => 'x']], $this->wrap(self::SETTINGS)->getValues(5, 10));
    }

    public function testWithAnAdminGroupTheBackendSeesAnAccessCategoryNamingItAndNoMachineClient(): void
    {
        $env = ['CPS_SANDBOX_ADMIN_GROUP_ID' => '7'];
        $c = $this->wrap($env);
        self::assertSame(
            [[10, 'settings'], [12, 'passwordStore'], [-1, 'access']],
            array_map(static fn(array $cat): array => [$cat['id'], $cat['name']], $c->getCategories(5)),
        );
        $access = $c->getValues(5, SandboxChurchTools::ACCESS_CATEGORY_ID);
        self::assertCount(1, $access);
        self::assertSame(['groups' => ['admins' => ['groupId' => 7]], 'machineClients' => []], self::decode((string) $access[0]['value']));
        // The settings stay the instance's when only the admin group is given.
        $settings = self::decode((string) $c->getValues(5, 10)[0]['value']);
        self::assertFalse($settings['requirePasswordForPasswordChange']);
        self::assertTrue($settings['allowCustomPassword']);
    }

    public function testWithoutAnAdminGroupTheInstancesCategoriesAreListedAsTheyAre(): void
    {
        $c = $this->wrap(self::SETTINGS);
        self::assertSame(['settings', 'access', 'passwordStore'], array_column($c->getCategories(5), 'name'));

        $this->inner->calls = [];
        $c->getValues(5, -1);
        self::assertSame(['values:5:-1'], $this->inner->calls);
    }

    public function testWithMachineClientsTheAccessValueTheBackendReadsCarriesTheListAndAClientFromItIsEnabledWithExactlyItsPermissions(): void
    {
        $c = $this->wrap(self::machineClients([self::client()]));
        $value = (string) $c->getValues(5, -1)[0]['value'];
        $p = AccessParser::parseJson($value);

        self::assertSame(['machineClients' => [self::client()]], self::decode($value));
        self::assertNull($p->adminGroupId);
        self::assertSame(['ct-radius-test'], array_keys($p->machineClients));
        self::assertSame(['entries:read'], $p->machineClients['ct-radius-test']->permissions);
        self::assertSame(['settings', 'passwordStore', 'access'], array_column($c->getCategories(5), 'name'));
    }

    public function testAnEntryWithAnInvalidKeyIsDisabledByTheBackendTheSandboxStillStarts(): void
    {
        $p = AccessParser::parseJson($this->accessValue(self::machineClients([self::client(), self::badKeyClient()])));

        self::assertSame(['ct-radius-test'], array_keys($p->machineClients));
        self::assertSame(['invalid-key'], $p->entryReasons[1]);
    }

    public function testHandsObjectsOnAsObjects(): void
    {
        $p = AccessParser::parseJson($this->accessValue(self::machineClients([['permissions' => new \stdClass()] + self::client()])));

        self::assertSame([], array_keys($p->machineClients));
        self::assertSame(['invalid-permissions'], $p->entryReasons[0]);
    }

    public function testWithAdminGroupAndMachineClientsTheAccessValueCarriesBothAndAnEmptyListIsAccepted(): void
    {
        self::assertSame(
            ['groups' => ['admins' => ['groupId' => 7]], 'machineClients' => [self::client()]],
            self::decode($this->accessValue([...self::machineClients([self::client()]), 'CPS_SANDBOX_ADMIN_GROUP_ID' => '7'])),
        );
        self::assertSame(['machineClients' => []], self::decode($this->accessValue(self::machineClients([]))));
    }

    public function testWithSettingsAndMachineClientsBothTheSettingsCategoryIsStillOverriddenAndTheAccessValueCarriesTheList(): void
    {
        $c = $this->wrap([...self::SETTINGS, ...self::machineClients([self::client()])]);

        self::assertSame(
            ['requirePasswordForPasswordChange' => true, 'allowCustomPassword' => false, 'passwordLength' => 12, 'backendUrl' => 'https://b.example/x'],
            self::decode((string) $c->getValues(5, 10)[0]['value']),
        );
        self::assertSame(['machineClients' => [self::client()]], self::decode((string) $c->getValues(5, -1)[0]['value']));
    }

    /** @return 'ok'|class-string<\Throwable> */
    private static function attempt(callable $f): string
    {
        try {
            $f();

            return 'ok';
        } catch (\Throwable $e) {
            return $e::class;
        }
    }

    public function testWithOnlyMachineClientsWritesToTheAccessCategoryAreRefusedOtherWritesReachChurchTools(): void
    {
        $c = $this->wrap(self::machineClients([]));
        $refused = \LogicException::class;

        self::assertSame(
            [$refused, $refused, $refused, 'ok', 'ok'],
            [
                self::attempt(fn() => $c->createValue(5, -1, '{}')),
                self::attempt(fn() => $c->updateValue(5, -1, -1, '{}')),
                self::attempt(fn() => $c->deleteValue(5, -1, -1)),
                self::attempt(fn() => $c->createValue(5, 12, '{}')),
                self::attempt(fn() => $c->updateValue(5, 11, 4, '{}')),
            ],
        );
        self::assertSame(['create:5:12:' . self::hashed('{}'), 'update:5:11:4:' . self::hashed('{}')], $this->inner->calls);
    }

    public function testNeverWritesTheSettingsOrAccessItOverridesOtherWritesReachChurchTools(): void
    {
        $c = $this->wrap([...self::SETTINGS, 'CPS_SANDBOX_ADMIN_GROUP_ID' => '7']);
        $refused = \LogicException::class;

        self::assertSame(
            [$refused, $refused, $refused, $refused, $refused, $refused, 'ok', 'ok', 'ok'],
            [
                self::attempt(fn() => $c->createValue(5, 10, '{}')),
                self::attempt(fn() => $c->updateValue(5, 10, 1, '{}')),
                self::attempt(fn() => $c->deleteValue(5, 10, 1)),
                self::attempt(fn() => $c->createValue(5, -1, '{}')),
                self::attempt(fn() => $c->updateValue(5, -1, -1, '{}')),
                self::attempt(fn() => $c->deleteValue(5, -1, -1)),
                self::attempt(fn() => $c->createValue(5, 12, '{}')),
                self::attempt(fn() => $c->updateValue(5, 12, 2, '{}')),
                self::attempt(fn() => $c->deleteValue(5, 12, 2)),
            ],
        );
        self::assertSame(['create:5:12:' . self::hashed('{}'), 'update:5:12:2:' . self::hashed('{}'), 'delete:5:12:2'], $this->inner->calls);
    }

    public function testWithOnlyTheSettingsOverrideAccessWritesAreTheInstancesBusinessAgain(): void
    {
        $c = $this->wrap(self::SETTINGS);

        self::assertSame('ok', self::attempt(fn() => $c->updateValue(5, 11, 4, '{}')));
        self::assertSame(['update:5:11:4:' . self::hashed('{}')], $this->inner->calls);
    }

    public function testPassesEveryOtherCallThroughUnchanged(): void
    {
        $c = $this->wrap([...self::SETTINGS, 'CPS_SANDBOX_ADMIN_GROUP_ID' => '7']);
        $t = Credential::bearerToken('t');

        self::assertSame('ct-token', $c->exchangeAuthorizationCode('id', 's', 'code', 'r', 'v'));
        self::assertSame([7], $c->activeGroupIds($t, 4));
        self::assertNull($c->verifyLogin('u', 'p'));
        self::assertSame([3, 4], $c->activePersonIds([3, 4]));
        self::assertSame([1], $c->personDepartmentIds());
        self::assertSame(['id' => 5], $c->getModuleByKey('ctpassstore'));
        self::assertSame(4, $c->whoami($t)->id);
        self::assertSame('user4', $c->whoami($t)->username);
        self::assertTrue($c->globalPermissions($t)->mayView('ctpassstore'));
        self::assertFalse($c->serviceUserGlobalPermissions()->mayView('ctpassstore'));
        self::assertSame('archived', $c->personStatus(9)->value);
        self::assertSame(
            [
                'exchange:id:' . self::hashed('s') . ':' . self::hashed('code') . ':r:' . self::hashed('v'),
                'groups:' . self::hashed('Bearer t') . ':4',
                'verify:u:' . self::hashed('p'),
                'active:[3,4]',
                'departments',
                'module:ctpassstore',
                'whoami:' . self::hashed('Bearer t'),
                'whoami:' . self::hashed('Bearer t'),
                'permissions:' . self::hashed('Bearer t'),
                'service-permissions',
                'status:9',
            ],
            $this->inner->calls,
        );
    }
}
