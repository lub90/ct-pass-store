<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\Setup;

use CtPassStore\Application\SelfCheck\Check;
use CtPassStore\Application\SelfCheck\CheckOutcome;

/**
 * Setup pre-check: `flock` works in the folder (the security store and the setup lock depend on it). A probe file
 * is locked through one handle; a non-blocking attempt through a second handle must be refused. A missing folder is
 * probed in its parent, and the message says so.
 */
final class LockingCheck implements Check
{
    public function __construct(private readonly string $directory) {}

    public function name(): string
    {
        return 'File locking';
    }

    public function run(): CheckOutcome
    {
        $where = $this->directory;
        $suffix = '';
        if (!is_dir($where)) {
            $where = dirname($where);
            $suffix = ' (tested in the parent folder, ' . basename($this->directory) . '/ doesn\'t exist yet)';
        }
        $probe = is_dir($where) && is_writable($where) ? @tempnam($where, '.lock-probe-') : false;
        if ($probe === false) {
            return CheckOutcome::fail('File locking can\'t be tested because ' . basename($where) . '/ is not writable' . $suffix . '.');
        }

        $first = @fopen($probe, 'c');
        $second = @fopen($probe, 'c');
        try {
            if ($first === false || $second === false || !flock($first, LOCK_EX)) {
                return CheckOutcome::fail('File locking is not available' . $suffix . '.');
            }
            $refused = !flock($second, LOCK_EX | LOCK_NB);

            return $refused
                ? CheckOutcome::ok('File locking works' . $suffix)
                : CheckOutcome::fail('File locking doesn\'t exclude a second handle on this file system' . $suffix . '.');
        } finally {
            foreach ([$first, $second] as $handle) {
                if (is_resource($handle)) {
                    fclose($handle);
                }
            }
            @unlink($probe);
        }
    }
}
