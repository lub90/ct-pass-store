<?php

declare(strict_types=1);

namespace CtPassStore\Application\Exception;

use CtPassStore\Application\Failure\Reason;
use CtPassStore\Application\Setup\SetupReport;

/**
 * At least one setup check failed; nothing was written (spec 4.10). The answer lists all checks.
 */
final class SetupCheckFailedException extends ApplicationException
{
    protected const REASON = Reason::SetupCheckFailed;

    public function __construct(public readonly SetupReport $report)
    {
        parent::__construct('At least one setup check failed. Nothing was written.');
    }

    public function extensions(): array
    {
        return ['tests' => $this->report->tests];
    }
}
