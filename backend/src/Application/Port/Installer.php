<?php

declare(strict_types=1);

namespace CtPassStore\Application\Port;

use CtPassStore\Application\Setup\SetupReport;
use CtPassStore\Application\Setup\SetupValues;

/**
 * What the setup mode needs from the outside world (spec 4.10): the local pre-checks and the installation itself.
 */
interface Installer
{
    /**
     * The checks that need no input: PHP version and extensions, folders, file locking.
     */
    public function precheck(): SetupReport;

    /**
     * Checks the values against ChurchTools and writes `credentials.php`.
     *
     * @param string $origin the `Origin` header line, exactly as received
     * @param string $clientIp `REMOTE_ADDR`; only for the log
     *
     * @throws \CtPassStore\Application\Exception\AlreadyConfiguredException
     * @throws \CtPassStore\Application\Exception\SetupCheckFailedException
     * @throws \CtPassStore\Application\Exception\ConfigurationException when writing failed
     */
    public function install(string $origin, SetupValues $values, string $clientIp): SetupReport;
}
