<?php

declare(strict_types=1);

namespace CtPassStore\Application\Exception;

use CtPassStore\Application\Failure\Reason;

/**
 * Any request but `/v1/setup` while the backend has no `credentials.php` (spec 4.10.1).
 */
final class NotConfiguredException extends ApplicationException
{
    protected const REASON = Reason::NotConfigured;

    public function __construct(string $message = 'The backend isn\'t set up yet. Run the setup wizard in the CtPassStore extension.')
    {
        parent::__construct($message);
    }
}
