<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Sandbox;

use CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\Credential;
use CtPassStore\Infrastructure\ChurchTools\Permissions;
use CtPassStore\Infrastructure\ChurchTools\PersonStatus;
use CtPassStore\Infrastructure\ChurchTools\WhoAmI;
use CtPassStore\Tests\Sandbox\ForwardingChurchToolsClient;
use CtPassStore\Tests\Support\RecordingChurchToolsClient;
use PHPUnit\Framework\TestCase;

/**
 * The sandbox's forwarding base class hands every ChurchToolsClient method on to the same method of the inner client,
 * with the arguments and the answer unchanged. The methods are taken from the interface by reflection, so a method
 * added there without an expectation here (and so without forwarding) fails.
 */
final class ForwardingChurchToolsClientTest extends TestCase
{
    private static function forwarder(ChurchToolsClient $inner): ForwardingChurchToolsClient
    {
        return new class ($inner) extends ForwardingChurchToolsClient {
            public function __construct(ChurchToolsClient $inner)
            {
                parent::__construct($inner);
            }
        };
    }

    private static function hashed(string $value): string
    {
        return RecordingChurchToolsClient::hash($value);
    }

    /**
     * Per method: the call (with arguments no other method shares), the entry the recording fake writes for it, and
     * the answer it gives.
     *
     * @return array<string, array{\Closure(ChurchToolsClient): mixed, string, mixed}>
     */
    private static function expectations(): array
    {
        // One credential per method, so a method that passes on another one's credential is caught.

        return [
            'exchangeAuthorizationCode' => [static fn(ChurchToolsClient $c): mixed => $c->exchangeAuthorizationCode('id', 's', 'code', 'r', 'v'), 'exchange:id:' . self::hashed('s') . ':' . self::hashed('code') . ':r:' . self::hashed('v'), 'ct-token'],
            'whoami' => [static fn(ChurchToolsClient $c): mixed => $c->whoami(Credential::bearerToken('w')), 'whoami:' . self::hashed('Bearer w'), new WhoAmI(4, 'user4')],
            'globalPermissions' => [static fn(ChurchToolsClient $c): mixed => $c->globalPermissions(Credential::bearerToken('p')), 'permissions:' . self::hashed('Bearer p'), new Permissions(['ctpassstore' => ['view' => true]])],
            'activeGroupIds' => [static fn(ChurchToolsClient $c): mixed => $c->activeGroupIds(Credential::bearerToken('g'), 41), 'groups:' . self::hashed('Bearer g') . ':41', [7]],
            'serviceUserGlobalPermissions' => [static fn(ChurchToolsClient $c): mixed => $c->serviceUserGlobalPermissions(), 'service-permissions', new Permissions(['ctpassstore' => ['view' => false]])],
            'verifyLogin' => [static fn(ChurchToolsClient $c): mixed => $c->verifyLogin('alice', 'pw'), 'verify:alice:' . self::hashed('pw'), null],
            'personStatus' => [static fn(ChurchToolsClient $c): mixed => $c->personStatus(9), 'status:9', PersonStatus::Archived],
            'activePersonIds' => [static fn(ChurchToolsClient $c): mixed => $c->activePersonIds([5, 6]), 'active:[5,6]', [5, 6]],
            'personDepartmentIds' => [static fn(ChurchToolsClient $c): mixed => $c->personDepartmentIds(), 'departments', [1]],
            'getModuleByKey' => [static fn(ChurchToolsClient $c): mixed => $c->getModuleByKey('ctpassstore'), 'module:ctpassstore', ['id' => 5]],
            'getCategories' => [static fn(ChurchToolsClient $c): mixed => $c->getCategories(5), 'categories:5', [['id' => 10, 'name' => 'settings'], ['id' => 11, 'name' => 'access'], ['id' => 12, 'name' => 'passwordStore']]],
            'getValues' => [static fn(ChurchToolsClient $c): mixed => $c->getValues(5, 13), 'values:5:13', [['id' => 3, 'value' => 'x']]],
            'createValue' => [static fn(ChurchToolsClient $c): mixed => $c->createValue(5, 14, '{"a":1}'), 'create:5:14:' . self::hashed('{"a":1}'), 99],
            'updateValue' => [static function (ChurchToolsClient $c): mixed {
                $c->updateValue(5, 15, 21, '{"b":2}');

                return null;
            }, 'update:5:15:21:' . self::hashed('{"b":2}'), null],
            'deleteValue' => [static function (ChurchToolsClient $c): mixed {
                $c->deleteValue(5, 16, 22);

                return null;
            }, 'delete:5:16:22', null],
        ];
    }

    public function testForwardsEveryMethodOfTheInterfaceToTheSameMethodOfTheInnerClientAndPassesTheAnswerOn(): void
    {
        $expectations = self::expectations();
        $methods = array_map(static fn(\ReflectionMethod $m): string => $m->getName(), (new \ReflectionClass(ChurchToolsClient::class))->getMethods());
        $missing = array_diff($methods, array_keys($expectations));
        self::assertSame([], array_values($missing), 'interface methods without an expectation: add them here and forward them');
        self::assertSame([], array_values(array_diff(array_keys($expectations), $methods)), 'expectations for methods the interface no longer has');

        foreach ($expectations as $name => [$call, $entry, $answer]) {
            $inner = new RecordingChurchToolsClient();
            $inner->values[13] = [['id' => 3, 'value' => 'x']];

            $result = $call(self::forwarder($inner));

            self::assertSame([$entry], $inner->calls, "$name: wrong inner call");
            // Scalars and arrays strictly (types included); the value objects the fake builds fresh by equality.
            if (is_object($answer) && !$answer instanceof \UnitEnum) {
                self::assertEquals($answer, $result, "$name: answer not passed on");
            } else {
                self::assertSame($answer, $result, "$name: answer not passed on");
            }
        }
    }
}
