<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\Setup;

use CtPassStore\Application\SelfCheck\Check;
use CtPassStore\Application\SelfCheck\CheckOutcome;

/**
 * Setup pre-check: a folder is writable, or may be created because its parent is writable. Creates nothing. Messages
 * name the folder relative (`config/`), never by its absolute path.
 */
final class WritableFolderCheck implements Check
{
    public function __construct(
        private readonly string $name,
        private readonly string $directory,
        private readonly bool $mayCreate,
    ) {}

    public function name(): string
    {
        return $this->name;
    }

    public function run(): CheckOutcome
    {
        $relative = basename($this->directory) . '/';
        clearstatcache();
        if (is_dir($this->directory)) {
            return is_writable($this->directory) && is_executable($this->directory)
                ? CheckOutcome::ok($relative . ' is writable')
                : CheckOutcome::fail($relative . ' is not writable. Give the PHP user write access to it (mode 700 or 755).');
        }
        if (!$this->mayCreate) {
            return CheckOutcome::fail($relative . ' doesn\'t exist. Upload the backend\'s ' . $relative . ' folder again.');
        }
        $parent = dirname($this->directory);

        return is_dir($parent) && is_writable($parent) && is_executable($parent)
            ? CheckOutcome::ok($relative . ' doesn\'t exist yet and will be created')
            : CheckOutcome::fail($relative . ' doesn\'t exist and can\'t be created. Create it over FTP, writable for the PHP user.');
    }
}
