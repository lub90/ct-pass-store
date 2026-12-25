<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\ChurchTools\Exception;

use CtPassStore\Application\Failure\Reason;

/**
 * `whoami` answered a real person without `cmsUserId`: ChurchTools leaves the field out when the person's right
 * `churchdb` `security level view own data` is too low (measured), or the person has no login name.
 */
final class UsernameHiddenException extends ChurchToolsException
{
    protected const REASON = Reason::UpstreamInvalid;

    /** `$personId` is for the log only; the client's text never names it. */
    public function __construct(int $personId)
    {
        parent::__construct('GET whoami: user ' . $personId . ' has no cmsUserId: the right churchdb "security level view own data" is missing or too low, or the person has no login name.');
    }

    public function publicDetail(): string
    {
        return 'ChurchTools doesn\'t show this person their own login name (cmsUserId). Either the person has no login name (field "Benutzername"), or they need the right "Sicherheitslevel eigene Daten sehen" (churchdb "security level view own data") with at least the level of that field.';
    }
}
