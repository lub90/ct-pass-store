<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\Setup;

/**
 * The checked address of the ChurchTools instance the setup talks to (spec 4.10.5.1, 4.10.6).
 *
 * Only `https://<lowercase host>[:port]` is accepted, and every IP the host resolves to must be public. The first IP is
 * pinned for the outgoing calls, so DNS can't change the target between the check and the request.
 */
final readonly class InstanceAddress
{
    private const ORIGIN_PATTERN = '/^https:\/\/(?<host>[a-z0-9.-]+)(?::(?<port>[0-9]{1,5}))?\z/';

    public function __construct(
        public string $origin,
        public string $host,
        public int $port,
        public string $ip,
    ) {}

    /**
     * @param (\Closure(string): list<string>)|null $lookup the IPs of a host; only for tests
     *
     * @throws \InvalidArgumentException with a message an admin can read
     */
    public static function fromOrigin(string $origin, ?\Closure $lookup = null): self
    {
        if (preg_match(self::ORIGIN_PATTERN, $origin, $m) !== 1) {
            throw new \InvalidArgumentException(
                'The ChurchTools address must look like https://your.church.tools: https, lowercase, no path, no :443, no trailing dot.',
            );
        }

        $host = $m['host'];
        $port = ($m['port'] ?? '') === '' ? 443 : (int) $m['port'];
        if ($port < 1 || $port > 65535 || ($m['port'] ?? '') === '443' || str_ends_with($host, '.') || str_starts_with($host, '.')) {
            throw new \InvalidArgumentException('The ChurchTools address has an invalid port or host.');
        }
        if (filter_var($host, FILTER_VALIDATE_IP) !== false || preg_match('/^[0-9.]+\z/', $host) === 1) {
            throw new \InvalidArgumentException('The ChurchTools address must use a host name, not an IP address.');
        }

        $ips = ($lookup ?? self::resolve(...))($host);
        if ($ips === []) {
            throw new \InvalidArgumentException('The host name of the ChurchTools address could not be resolved.');
        }
        foreach ($ips as $ip) {
            if (!self::isPublic($ip)) {
                throw new \InvalidArgumentException('The ChurchTools address resolves to a non-public IP address.');
            }
        }

        return new self($origin, $host, $port, $ips[0]);
    }

    public function apiUrl(): string
    {
        return $this->origin . '/api';
    }

    /**
     * @return list<string>
     */
    private static function resolve(string $host): array
    {
        $records = @dns_get_record($host, DNS_A | DNS_AAAA);
        if ($records === false) {
            return [];
        }

        $ips = [];
        foreach ($records as $record) {
            $ip = $record['ip'] ?? $record['ipv6'] ?? null;
            if (is_string($ip)) {
                $ips[] = $ip;
            }
        }

        return $ips;
    }

    private static function isPublic(string $ip): bool
    {
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE | FILTER_FLAG_GLOBAL_RANGE) === false) {
            return false;
        }
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) === false) {
            return true;
        }

        $bytes = inet_pton($ip);
        if ($bytes === false || strlen($bytes) !== 16) {
            return false;
        }
        $first = ord($bytes[0]);
        $second = ord($bytes[1]);
        $mapped = str_starts_with($bytes, str_repeat("\0", 10) . "\xff\xff");

        // PHP's global-range flag misses NAT64 (64:ff9b::/96, local-use 64:ff9b:1::/48) and 6to4 (2002::/16): they embed
        // IPv4 addresses that the gateway reaches, whatever they are.
        $nat64 = str_starts_with($bytes, "\x00\x64\xff\x9b");
        $sixToFour = $first === 0x20 && $second === 0x02;

        return !$mapped
            && !$nat64
            && !$sixToFour
            && ($first & 0xFE) !== 0xFC                        // fc00::/7
            && !($first === 0xFE && ($second & 0xC0) === 0x80); // fe80::/10
    }
}
