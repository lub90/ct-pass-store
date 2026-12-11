<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support;

/**
 * Points every proxy variable, as Guzzle (`$_SERVER`, `getenv()`) and libcurl (the process environment) read them, at
 * one proxy and clears `NO_PROXY`, until {@see restore()} puts back what was there (CC-22).
 */
final class ProxyEnvironment
{
    public const VARIABLES = ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy'];

    /**
     * @param array<string, array{env: string|false, server: mixed, envArray: mixed}> $saved
     */
    private function __construct(private readonly array $saved) {}

    public static function pointAt(string $proxy): self
    {
        $saved = [];
        foreach (self::VARIABLES as $name) {
            $saved[$name] = ['env' => getenv($name), 'server' => $_SERVER[$name] ?? null, 'envArray' => $_ENV[$name] ?? null];
        }
        $environment = new self($saved);

        foreach (self::VARIABLES as $name) {
            if (strtolower($name) === 'no_proxy') {
                putenv($name);
                unset($_SERVER[$name], $_ENV[$name]);
            } else {
                putenv("$name=$proxy");
                $_SERVER[$name] = $_ENV[$name] = $proxy;
            }
        }

        return $environment;
    }

    public function restore(): void
    {
        foreach ($this->saved as $name => $values) {
            putenv($values['env'] === false ? $name : "$name={$values['env']}");
            if ($values['server'] === null) {
                unset($_SERVER[$name]);
            } else {
                $_SERVER[$name] = $values['server'];
            }
            if ($values['envArray'] === null) {
                unset($_ENV[$name]);
            } else {
                $_ENV[$name] = $values['envArray'];
            }
        }
    }
}
