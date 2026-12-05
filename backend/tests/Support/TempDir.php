<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support;

/**
 * A fresh, private temporary folder for a test that needs a cache folder of its own instead of sharing
 * `sys_get_temp_dir()` with every other process on the machine.
 */
final class TempDir
{
    public static function create(string $prefix): string
    {
        $dir = sys_get_temp_dir() . '/' . $prefix . bin2hex(random_bytes(6));
        mkdir($dir, 0o700);

        return $dir;
    }

    /**
     * Removes the folder with everything in it; a folder that is already gone is fine.
     */
    public static function remove(string $dir): void
    {
        if (!is_dir($dir)) {
            return;
        }
        $iterator = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::CHILD_FIRST);
        foreach ($iterator as $file) {
            if (!$file instanceof \SplFileInfo) {
                continue;
            }
            $file->isDir() && !$file->isLink() ? rmdir($file->getPathname()) : unlink($file->getPathname());
        }
        rmdir($dir);
    }
}
