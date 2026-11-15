<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Infrastructure\Setup;

use CtPassStore\Infrastructure\Setup\InstanceAddress;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * Catalog SU-06: the instance address check of spec 4.10.5.1.
 */
final class InstanceAddressTest extends TestCase
{
    /**
     * @param list<string> $ips
     * @return \Closure(string): list<string>
     */
    private static function lookup(array $ips): \Closure
    {
        return static fn(string $host): array => $ips;
    }

    public function testAcceptsAPublicHostAndPinsTheIp(): void
    {
        $address = InstanceAddress::fromOrigin('https://example.church.tools', self::lookup(['93.184.216.34']));

        self::assertSame('https://example.church.tools', $address->origin);
        self::assertSame('example.church.tools', $address->host);
        self::assertSame(443, $address->port);
        self::assertSame('93.184.216.34', $address->ip);
        self::assertSame('https://example.church.tools/api', $address->apiUrl());
    }

    public function testAcceptsAPortAndPinsTheFirstIp(): void
    {
        $address = InstanceAddress::fromOrigin('https://x.church.tools:8443', self::lookup(['93.184.216.34', '93.184.216.35']));

        self::assertSame('x.church.tools', $address->host);
        self::assertSame(8443, $address->port);
        self::assertSame('93.184.216.34', $address->ip);
        self::assertSame('https://x.church.tools:8443/api', $address->apiUrl());
    }

    public function testAcceptsPublicAddressesNextToTheRefusedRanges(): void
    {
        foreach (['100.63.255.255', '100.128.0.1', '8.8.8.8', '2001:4860:4860::8888', '2a00:1450:4001::1'] as $ip) {
            self::assertSame($ip, InstanceAddress::fromOrigin('https://x.church.tools', self::lookup([$ip]))->ip);
        }
    }

    public function testAcceptsAPublicIpv6(): void
    {
        $address = InstanceAddress::fromOrigin('https://x.church.tools', self::lookup(['2606:2800:220:1:248:1893:25c8:1946']));

        self::assertSame('2606:2800:220:1:248:1893:25c8:1946', $address->ip);
    }

    /**
     * @return iterable<string, array{string}>
     */
    public static function badOrigins(): iterable
    {
        yield 'http' => ['http://x.church.tools'];
        yield 'uppercase' => ['https://Example.church.tools'];
        yield 'explicit 443' => ['https://x.church.tools:443'];
        yield 'trailing dot' => ['https://x.church.tools.'];
        yield 'trailing slash' => ['https://x.church.tools/'];
        yield 'path' => ['https://x.church.tools/api'];
        yield 'userinfo' => ['https://user@x.church.tools'];
        yield 'port too long' => ['https://x.church.tools:123456'];
        yield 'trailing newline' => ["https://x.church.tools\n"];
        yield 'ipv4 literal' => ['https://127.0.0.1'];
        yield 'public ipv4 literal' => ['https://93.184.216.34'];
        yield 'ipv6 literal' => ['https://[::1]'];
        yield 'empty' => [''];
    }

    #[DataProvider('badOrigins')]
    public function testRejectsMalformedOrigins(string $origin): void
    {
        $this->expectException(\InvalidArgumentException::class);
        InstanceAddress::fromOrigin($origin, self::lookup(['93.184.216.34']));
    }

    /**
     * @return iterable<string, array{list<string>}>
     */
    public static function badResolutions(): iterable
    {
        yield 'private 10/8' => [['10.0.0.5']];
        yield 'private 192.168' => [['192.168.1.1']];
        yield 'loopback' => [['127.0.0.1']];
        yield 'link-local' => [['169.254.1.1']];
        yield 'unique local ipv6' => [['fd00::1']];
        yield 'link-local ipv6' => [['fe80::1']];
        yield 'ipv6 loopback' => [['::1']];
        yield 'mapped ipv4 loopback' => [['::ffff:127.0.0.1']];
        yield 'mapped ipv4 public' => [['::ffff:93.184.216.34']];
        yield 'public then private' => [['93.184.216.34', '10.0.0.5']];
        yield 'private then public' => [['10.0.0.5', '93.184.216.34']];
        yield 'public then private ipv6' => [['93.184.216.34', 'fd00::1']];
        yield 'garbage' => [['not-an-ip']];
        yield 'nothing' => [[]];
        yield 'cgnat' => [['100.64.0.1']];
        yield 'cgnat upper end' => [['100.127.255.254']];
        yield 'nat64' => [['64:ff9b::1']];
        yield 'nat64 embedding a public ipv4' => [['64:ff9b::5db8:d822']];
        yield '6to4' => [['2002::1']];
        yield 'ipv4-compatible ipv6' => [['::1.2.3.4']];
        yield 'unspecified' => [['0.0.0.0']];
        yield 'documentation' => [['2001:db8::1']];
    }

    /**
     * @param list<string> $ips
     */
    #[DataProvider('badResolutions')]
    public function testRejectsHostsResolvingToNonPublicOrNoAddresses(array $ips): void
    {
        $this->expectException(\InvalidArgumentException::class);
        InstanceAddress::fromOrigin('https://x.church.tools', self::lookup($ips));
    }

    public function testTheLookupReceivesTheHost(): void
    {
        $seen = null;
        InstanceAddress::fromOrigin('https://x.church.tools:8443', static function (string $host) use (&$seen): array {
            $seen = $host;

            return ['93.184.216.34'];
        });

        self::assertSame('x.church.tools', $seen);
    }

    public function testNoLookupHappensForAMalformedOrigin(): void
    {
        $called = false;
        try {
            InstanceAddress::fromOrigin('http://x.church.tools', static function () use (&$called): array {
                $called = true;

                return [];
            });
        } catch (\InvalidArgumentException) {
        }

        self::assertFalse($called);
    }
}
