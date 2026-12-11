<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Support;

use CtPassStore\Tests\Support\ProxyEnvironment;
use PHPUnit\Framework\TestCase;

/**
 * The helper behind CC-22 must leave the process environment exactly as it found it.
 */
final class ProxyEnvironmentTest extends TestCase
{
    public function testPointsEveryProxyVariableAtTheProxyAndClearsNoProxy(): void
    {
        $environment = ProxyEnvironment::pointAt('http://127.0.0.1:9');
        try {
            foreach (['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'all_proxy'] as $name) {
                self::assertSame('http://127.0.0.1:9', getenv($name), $name);
                self::assertSame('http://127.0.0.1:9', $_SERVER[$name] ?? null, $name);
                self::assertSame('http://127.0.0.1:9', $_ENV[$name] ?? null, $name);
            }
            foreach (['NO_PROXY', 'no_proxy'] as $name) {
                self::assertFalse(getenv($name), $name);
                self::assertArrayNotHasKey($name, $_SERVER);
                self::assertArrayNotHasKey($name, $_ENV);
            }
        } finally {
            $environment->restore();
        }
    }

    public function testRestoreBringsBackSetAndUnsetVariables(): void
    {
        $before = self::snapshot();
        // The outer call leaves the proxy variables set and NO_PROXY unset, so the inner restore runs both paths.
        $outer = ProxyEnvironment::pointAt('http://outer.invalid:3128');
        try {
            $set = self::snapshot();

            ProxyEnvironment::pointAt('http://127.0.0.1:9')->restore();

            self::assertSame($set, self::snapshot());
        } finally {
            $outer->restore();
        }
        self::assertSame($before, self::snapshot());
    }

    /**
     * @return array<string, array{string|false, mixed, mixed}>
     */
    private static function snapshot(): array
    {
        $values = [];
        foreach (ProxyEnvironment::VARIABLES as $name) {
            $values[$name] = [getenv($name), $_SERVER[$name] ?? null, $_ENV[$name] ?? null];
        }

        return $values;
    }
}
