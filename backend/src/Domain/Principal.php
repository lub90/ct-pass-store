<?php

declare(strict_types=1);

namespace CtPassStore\Domain;

/**
 * Who a request was authenticated as: a person (spec 4.4) or a machine client (spec 4.4a).
 */
interface Principal
{
    /**
     * A short description for log messages, without secrets, e.g. `user 5`.
     */
    public function describe(): string;
}
