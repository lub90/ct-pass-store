<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\Setup;

use CtPassStore\Application\SelfCheck\Check;
use CtPassStore\Application\SelfCheck\CheckOutcome;

/**
 * Setup pre-check: PHP 8.3 or newer and the five extensions the backend needs (spec 4.10).
 */
final class PhpRuntimeCheck implements Check
{
    private const EXTENSIONS = ['curl', 'json', 'mbstring', 'openssl', 'sodium'];

    /** @var \Closure(string): bool */
    private readonly \Closure $loaded;

    /**
     * @param \Closure(string): bool|null $loaded tells whether an extension is loaded; for tests
     * @param int $versionId the PHP version in `PHP_VERSION_ID` form; for tests
     */
    public function __construct(?\Closure $loaded = null, private readonly int $versionId = PHP_VERSION_ID)
    {
        $this->loaded = $loaded ?? static fn(string $extension): bool => extension_loaded($extension);
    }

    public function name(): string
    {
        return 'PHP version and extensions';
    }

    public function run(): CheckOutcome
    {
        $problems = [];
        if ($this->versionId < 80300) {
            $problems[] = 'PHP 8.3 or newer is required, this is ' . intdiv($this->versionId, 10000) . '.' . intdiv($this->versionId % 10000, 100);
        }
        $missing = array_filter(self::EXTENSIONS, fn(string $extension): bool => !($this->loaded)($extension));
        if ($missing !== []) {
            $problems[] = 'missing PHP extensions: ' . implode(', ', $missing);
        }

        return $problems === []
            ? CheckOutcome::ok('PHP ' . PHP_MAJOR_VERSION . '.' . PHP_MINOR_VERSION . ' with ' . implode(', ', self::EXTENSIONS))
            : CheckOutcome::fail(implode('; ', $problems));
    }
}
