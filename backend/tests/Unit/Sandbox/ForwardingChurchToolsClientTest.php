<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Sandbox;

use CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\Credential;
use CtPassStore\Tests\Sandbox\ForwardingChurchToolsClient;
use CtPassStore\Tests\Support\RecordingChurchToolsClient;
use PHPUnit\Framework\TestCase;

/**
 * The sandbox's forwarding base class hands every ChurchToolsClient method on to the inner client. The methods are
 * taken from the interface by reflection, so a method added there without forwarding fails here.
 */
final class ForwardingChurchToolsClientTest extends TestCase
{
    public function testForwardsEveryMethodOfTheInterfaceToTheInnerClient(): void
    {
        $inner = new RecordingChurchToolsClient();
        $forwarder = new class ($inner) extends ForwardingChurchToolsClient {
            public function __construct(ChurchToolsClient $inner)
            {
                parent::__construct($inner);
            }
        };

        $methods = (new \ReflectionClass(ChurchToolsClient::class))->getMethods();
        self::assertNotEmpty($methods);
        foreach ($methods as $method) {
            $before = count($inner->calls);
            $forwarder->{$method->getName()}(...array_map(self::argumentFor(...), $method->getParameters()));
            self::assertCount($before + 1, $inner->calls, $method->getName() . ' is not forwarded to the inner client exactly once');
        }
    }

    public function testHandsTheArgumentsOnUnchanged(): void
    {
        $inner = new RecordingChurchToolsClient();
        $forwarder = new class ($inner) extends ForwardingChurchToolsClient {
            public function __construct(ChurchToolsClient $inner)
            {
                parent::__construct($inner);
            }
        };

        self::assertSame([7], $forwarder->activeGroupIds(Credential::bearerToken('t'), 41));
        self::assertSame([5, 6], $forwarder->activePersonIds([5, 6]));
        self::assertSame(99, $forwarder->createValue(1, 2, 'v'));
        self::assertSame(['groups:41', 'active', 'create:2'], $inner->calls);
    }

    private static function argumentFor(\ReflectionParameter $parameter): mixed
    {
        $type = $parameter->getType();
        self::assertInstanceOf(\ReflectionNamedType::class, $type);

        return match ($type->getName()) {
            'int' => 1,
            'string' => 's',
            'array' => [],
            Credential::class => Credential::bearerToken('t'),
            default => self::fail('no argument for the type ' . $type->getName()),
        };
    }
}
