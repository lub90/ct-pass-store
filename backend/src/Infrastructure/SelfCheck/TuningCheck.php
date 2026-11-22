<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\SelfCheck;

use CtPassStore\Application\SelfCheck\Check;
use CtPassStore\Application\SelfCheck\CheckOutcome;
use CtPassStore\Config\Tuning;

/**
 * Lists the values `config/tuning.php` changed from their defaults (tuning design 4.3). Informational: never fails.
 */
final class TuningCheck implements Check
{
    public function __construct(private readonly Tuning $tuning) {}

    public function name(): string
    {
        return 'Tuning';
    }

    public function run(): CheckOutcome
    {
        $overrides = $this->tuning->overrides();
        if ($overrides === []) {
            return CheckOutcome::ok('All values are defaults.');
        }

        $parts = [];
        foreach ($overrides as $key => $override) {
            $parts[] = $key . '=' . $override['value'] . ' (default ' . $override['default'] . ')';
        }

        return CheckOutcome::ok('Changed in config/tuning.php: ' . implode(', ', $parts) . '.');
    }
}
