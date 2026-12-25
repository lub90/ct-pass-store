<?php

declare(strict_types=1);

namespace CtPassStore\Config;

/**
 * Loads a PHP file the operator edits by hand and drops everything it prints (spec 3.1). PHP prints whatever stands
 * outside the PHP tags: with the opening tag missing that is the whole file, secrets included.
 */
final class PhpFile
{
    /**
     * @return mixed the value the file returns
     * @throws \Throwable whatever the file throws, a syntax error included; its message may quote the file
     */
    public static function load(string $path): mixed
    {
        $level = ob_get_level();
        $loading = true;
        // The callback drops the output even if PHP flushes the buffer itself: the file calls `exit` or ends the buffer.
        ob_start(static function (string $output) use (&$loading): string {
            /** @var bool $loading changed below, after the file is loaded */
            return $loading ? '' : $output;
        });
        try {
            // A scope of its own: the file's variables can't see or replace ours.
            return (static fn(string $file): mixed => require $file)($path);
        } finally {
            // Whatever buffers the file left open go too; never one at or below the caller's level.
            // A buffer the file made unremovable (ob_start(null, 0, 0)) stays: stop there instead of looping forever.
            $removable = PHP_OUTPUT_HANDLER_CLEANABLE | PHP_OUTPUT_HANDLER_REMOVABLE;
            while (ob_get_level() > $level && (ob_get_status()['flags'] & $removable) === $removable) {
                ob_end_clean();
            }
            // Ours stays open below an unremovable one: from here on it lets the response through.
            $loading = false;
        }
    }
}
