<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\ChurchTools\Exception;

use CtPassStore\Application\Failure\Reason;

/**
 * ChurchTools rejected the service user's login name or password, or wants a second factor. The message is meant for
 * the admin and never contains the login or the password.
 */
final class ServiceLoginRejectedException extends ChurchToolsException
{
    protected const REASON = Reason::ServiceUserRejected;
}
