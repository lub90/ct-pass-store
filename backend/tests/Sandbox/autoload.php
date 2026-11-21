<?php

declare(strict_types=1);

// Why this exists: the sandbox runs on a `composer install --no-dev` backend, where autoload-dev does not map the
// sandbox classes. Loading them here means no dev package (whose autoload.files run in every process) has to share
// the process with the ChurchTools API token. With a dev install composer maps the same namespace to the same files,
// which is harmless. Only the sandbox's own prefix is handled; any other class is left to the next autoloader.
spl_autoload_register(static function (string $class): void {
    $prefix = 'CtPassStore\\Tests\\Sandbox\\';
    if (!str_starts_with($class, $prefix)) {
        return;
    }
    $file = __DIR__ . '/' . str_replace('\\', '/', substr($class, strlen($prefix))) . '.php';
    if (is_file($file)) {
        require $file;
    }
});
