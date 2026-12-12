<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\Setup;

use CtPassStore\Application\Exception\AlreadyConfiguredException;
use CtPassStore\Application\Exception\ConfigurationException;

/**
 * Writes `config/credentials.php` for `POST /v1/setup` (spec 3.1, 4.10 rule 7).
 *
 * Under an exclusive lock on `config/.setup.lock` it writes a temporary file in `config/`, sets mode `600` and puts
 * it in place. The values go through `var_export`, so no value can break out of its string. Putting it in place uses
 * `link()`, which fails if the name is taken, instead of `rename()`, which would replace it: `file_exists()` says
 * "absent" for a file PHP can't see (an untraversable folder, a dangling symlink), and a rename would then overwrite
 * a credentials file that's there.
 */
final class CredentialsWriter
{
    private const FILE = 'credentials.php';

    public function __construct(private readonly string $configDir) {}

    /**
     * @param array<string, string|list<string>> $values exactly the keys of spec 3.1
     * @throws AlreadyConfiguredException if `credentials.php` exists
     * @throws ConfigurationException if `config/` can't be written; nothing but the lock file is left behind
     */
    public function write(array $values): void
    {
        $lock = @fopen($this->configDir . '/.setup.lock', 'c');
        if ($lock === false || !flock($lock, LOCK_EX)) {
            if (is_resource($lock)) {
                fclose($lock);
            }
            throw self::notWritable();
        }

        $temporary = false;
        try {
            $target = $this->configDir . '/' . self::FILE;
            clearstatcache();
            if (file_exists($target) || is_link($target)) {
                throw new AlreadyConfiguredException();
            }
            $temporary = @tempnam($this->configDir, '.credentials-');
            // tempnam() falls back to the system temp folder if config/ isn't writable; nothing may be written there.
            if ($temporary === false || realpath(dirname($temporary)) !== realpath($this->configDir)) {
                throw self::notWritable();
            }
            $content = "<?php\n\nreturn " . var_export($values, true) . ";\n";
            if (!@chmod($temporary, 0o600) || @file_put_contents($temporary, $content) !== strlen($content)) {
                throw self::notWritable();
            }
            if (!@link($temporary, $target)) {
                clearstatcache();
                throw file_exists($target) || is_link($target) ? new AlreadyConfiguredException() : self::notWritable();
            }
        } finally {
            if ($temporary !== false) {
                @unlink($temporary);
            }
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    /**
     * Creates a folder with mode `700` if it's missing; an existing one stays as it is.
     *
     * @throws ConfigurationException if it can't be created
     */
    public function ensureFolder(string $directory): void
    {
        if (is_dir($directory)) {
            return;
        }
        if (!@mkdir($directory, 0o700) && !is_dir($directory)) {
            throw new ConfigurationException(basename($directory) . '/ can\'t be created. Create it over SFTP (or FTPS), writable for the PHP user.');
        }
        @chmod($directory, 0o700);
    }

    private static function notWritable(): ConfigurationException
    {
        return new ConfigurationException('config/ is not writable. Give the PHP user write access to it and try again.');
    }
}
