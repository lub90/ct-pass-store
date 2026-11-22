<?php

declare(strict_types=1);

namespace CtPassStore\Config;

use CtPassStore\Application\Exception\ConfigurationException;

/**
 * The operator's optional timing values from `config/tuning.php`, validated (tuning design 4.1, 4.4).
 *
 * Every value is a whole number of seconds within an inclusive range; the default is the value the backend has
 * always used. Values that back a promise of the spec can only move in the stricter direction. Error messages name
 * the key and the range, never a value or anything the file says.
 *
 * Not overridable, and staying constants in their classes (design 4.2):
 * - the primary-password lockout and the per-address limits: {@see \CtPassStore\Infrastructure\Auth\FileAttemptLimiter},
 *   {@see \CtPassStore\Application\Auth\AddressLimit}
 * - token lifetimes and clock leeway: {@see \CtPassStore\Application\Auth\UserTokens},
 *   {@see \CtPassStore\Application\Auth\MachineTokens}, {@see \CtPassStore\Application\Auth\TokenRules}
 * - the minimum wait after a ChurchTools 429 and the minimum failure memory:
 *   {@see \CtPassStore\Infrastructure\ChurchTools\GuzzleChurchToolsClient}, {@see \CtPassStore\Infrastructure\Kv\KvSettingsRepository}
 * - batch size, address buckets and the cache folder limit
 */
final class Tuning
{
    /**
     * @var array<string, array{default: int, min: int, max: int}>
     */
    public const RANGES = [
        'CT_TIMEOUT_SECONDS' => ['default' => 5, 'min' => 2, 'max' => 15],
        'SETTINGS_CACHE_SECONDS' => ['default' => 300, 'min' => 30, 'max' => 300],
        'KV_IDS_CACHE_SECONDS' => ['default' => 3600, 'min' => 300, 'max' => 86400],
        'PERSON_CACHE_SECONDS' => ['default' => 600, 'min' => 60, 'max' => 600],
        'CLEANUP_DEADLINE_SECONDS' => ['default' => 20, 'min' => 5, 'max' => 20],
        'CLEANUP_COOLDOWN_SECONDS' => ['default' => 600, 'min' => 600, 'max' => 3600],
    ];

    private function __construct(
        public readonly int $ctTimeoutSeconds,
        public readonly int $settingsCacheSeconds,
        public readonly int $kvIdsCacheSeconds,
        public readonly int $personCacheSeconds,
        public readonly int $cleanupDeadlineSeconds,
        public readonly int $cleanupCooldownSeconds,
    ) {}

    public static function defaults(): self
    {
        return self::fromArray([]);
    }

    /**
     * Reads `tuning.php`; a missing file means the defaults.
     *
     * @throws ConfigurationException if the file isn't readable, fails to load, or holds an invalid value
     */
    public static function load(string $path): self
    {
        if (!file_exists($path)) {
            return self::defaults();
        }
        if (!is_file($path)) {
            throw new ConfigurationException('config/tuning.php is not a regular file.');
        }
        if (!is_readable($path)) {
            throw new ConfigurationException('config/tuning.php is not readable by PHP.');
        }

        $level = ob_get_level();
        ob_start();
        try {
            // A scope of its own: the file's variables can't see or replace ours.
            $values = (static fn(string $file): mixed => require $file)($path);
        } catch (\Throwable) {
            throw new ConfigurationException("config/tuning.php can't be loaded (a syntax or runtime error in the file).");
        } finally {
            // Whatever buffers the file left open go too; never one at or below the caller's level.
            // A buffer the file made unremovable (ob_start(null, 0, 0)) stays: stop there instead of looping forever.
            $removable = PHP_OUTPUT_HANDLER_CLEANABLE | PHP_OUTPUT_HANDLER_REMOVABLE;
            while (ob_get_level() > $level && (ob_get_status()['flags'] & $removable) === $removable) {
                ob_end_clean();
            }
        }

        return self::fromArray($values);
    }

    /**
     * @param mixed $values the value returned by `tuning.php`
     *
     * @throws ConfigurationException naming the first problem found: unknown keys first, then types and ranges
     */
    public static function fromArray(mixed $values): self
    {
        if (!is_array($values)) {
            throw new ConfigurationException('config/tuning.php must return an array.');
        }
        foreach (array_keys($values) as $key) {
            if (!is_string($key) || preg_match('/^[A-Z_]{1,64}\z/', $key) !== 1) {
                throw new ConfigurationException("Unknown key in config/tuning.php (not shown: it isn't an upper-case name).");
            }
            if (!isset(self::RANGES[$key])) {
                throw new ConfigurationException("Unknown key $key in config/tuning.php.");
            }
        }

        $checked = [];
        foreach (self::RANGES as $key => $range) {
            $checked[] = self::value($key, $range, $values);
        }

        return new self(...$checked);
    }

    /**
     * The values that differ from their default, in the order of {@see self::RANGES}.
     *
     * @return array<string, array{value: int, default: int}>
     */
    public function overrides(): array
    {
        $current = [
            'CT_TIMEOUT_SECONDS' => $this->ctTimeoutSeconds,
            'SETTINGS_CACHE_SECONDS' => $this->settingsCacheSeconds,
            'KV_IDS_CACHE_SECONDS' => $this->kvIdsCacheSeconds,
            'PERSON_CACHE_SECONDS' => $this->personCacheSeconds,
            'CLEANUP_DEADLINE_SECONDS' => $this->cleanupDeadlineSeconds,
            'CLEANUP_COOLDOWN_SECONDS' => $this->cleanupCooldownSeconds,
        ];
        $overrides = [];
        foreach (self::RANGES as $key => $range) {
            if ($current[$key] !== $range['default']) {
                $overrides[$key] = ['value' => $current[$key], 'default' => $range['default']];
            }
        }

        return $overrides;
    }

    /**
     * @param array{default: int, min: int, max: int} $range
     * @param array<mixed> $values
     */
    private static function value(string $key, array $range, array $values): int
    {
        if (!array_key_exists($key, $values)) {
            return $range['default'];
        }
        $value = $values[$key];
        if (!is_int($value)) {
            throw new ConfigurationException("$key in config/tuning.php must be a whole number of seconds.");
        }
        if ($value < $range['min'] || $value > $range['max']) {
            throw new ConfigurationException("$key in config/tuning.php must be between {$range['min']} and {$range['max']} (default {$range['default']}).");
        }

        return $value;
    }
}
