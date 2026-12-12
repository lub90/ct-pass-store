<?php

declare(strict_types=1);

namespace CtPassStore\Application\Exception;

use CtPassStore\Application\Failure\Reason;

/**
 * `/v1/setup` was called although the backend has a `credentials.php` (spec 4.10.1). Says nothing about the instance.
 */
final class AlreadyConfiguredException extends ApplicationException
{
    protected const REASON = Reason::AlreadyConfigured;

    public function __construct(string $message = 'The backend is already set up. To run the wizard again, delete config/credentials.php over SFTP (or FTPS).')
    {
        parent::__construct($message);
    }
}
