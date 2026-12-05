<?php

declare(strict_types=1);

namespace CtPassStore;

use CtPassStore\Application\Port\Clock;
use CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient;

/**
 * Test-only inputs of the kernel. Only code under `tests/` constructs it (KernelSeamsGuardTest); `public/index.php`
 * and `bin/cleanup.php` pass none, and no request value reaches it.
 */
final class KernelSeams
{
    /**
     * @param ChurchToolsClient|null $churchTools replaces the real ChurchTools client
     * @param \Closure|null $httpHandler the Guzzle handler of the real client; unused when `$churchTools` is given
     * @param Clock|null $clock replaces the system clock of the cleanup run
     * @param resource|null $out replaces STDOUT of the cleanup run
     * @param resource|null $err replaces STDERR of the cleanup run
     */
    public function __construct(
        public readonly ?ChurchToolsClient $churchTools = null,
        public readonly ?\Closure $httpHandler = null,
        public readonly ?Clock $clock = null,
        public readonly mixed $out = null,
        public readonly mixed $err = null,
    ) {}
}
