<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\Setup;

use CtPassStore\Application\SelfCheck\Check;
use CtPassStore\Application\SelfCheck\CheckOutcome;

/**
 * Setup pre-check: a folder is writable, or may be created because its parent is writable. Creates nothing but, with
 * `$needsHardLinks`, a probe file and a hard link to it, both removed again: {@see CredentialsWriter} puts
 * `credentials.php` in place with `link()`, so a host without hard links must fail here, before the wizard creates
 * anything in ChurchTools. Messages name the folder relative (`config/`), never by its absolute path.
 */
final class WritableFolderCheck implements Check
{
    /** @var \Closure(string, string): bool */
    private readonly \Closure $link;

    /**
     * @param \Closure(string, string): bool|null $link `link()`; only for tests
     */
    public function __construct(
        private readonly string $name,
        private readonly string $directory,
        private readonly bool $mayCreate,
        private readonly bool $needsHardLinks = false,
        ?\Closure $link = null,
    ) {
        $this->link = $link ?? static fn(string $target, string $link): bool => @link($target, $link);
    }

    public function name(): string
    {
        return $this->name;
    }

    public function run(): CheckOutcome
    {
        $relative = basename($this->directory) . '/';
        clearstatcache();
        if (is_dir($this->directory)) {
            if (!is_writable($this->directory) || !is_executable($this->directory)) {
                return CheckOutcome::fail($relative . ' is not writable. Give the PHP user write access to it (mode 700 or 755).');
            }
            if ($this->needsHardLinks && !$this->hardLinkWorks()) {
                return CheckOutcome::fail($relative . ' is writable, but its file system doesn\'t support hard links, which the setup needs to write credentials.php safely. Write credentials.php by hand (see config/credentials-example.php).');
            }

            return CheckOutcome::ok($relative . ' is writable');
        }
        if (!$this->mayCreate) {
            return CheckOutcome::fail($relative . ' doesn\'t exist. Upload the backend\'s ' . $relative . ' folder again.');
        }
        $parent = dirname($this->directory);

        return is_dir($parent) && is_writable($parent) && is_executable($parent)
            ? CheckOutcome::ok($relative . ' doesn\'t exist yet and will be created')
            : CheckOutcome::fail($relative . ' doesn\'t exist and can\'t be created. Create it over SFTP (or FTPS), writable for the PHP user.');
    }

    private function hardLinkWorks(): bool
    {
        $probe = @tempnam($this->directory, '.link-probe-');
        if ($probe === false || realpath(dirname($probe)) !== realpath($this->directory)) {
            if ($probe !== false) {
                @unlink($probe);
            }

            return false;
        }
        $linked = $probe . '-link';
        try {
            return ($this->link)($probe, $linked);
        } finally {
            @unlink($linked);
            @unlink($probe);
        }
    }
}
