<?php

declare(strict_types=1);

namespace CtPassStore\Http;

use Psr\Http\Message\ServerRequestInterface;
use Slim\Factory\ServerRequestCreatorFactory;

/**
 * The request as Slim's `App::run()` builds it, for the entry script. slim/psr7 throws on a malformed `Host`, and in
 * `run()` that happens before any middleware: a PHP fatal error instead of Problem Details (spec 4.1). The PHP code never
 * uses the client's `Host`, so a malformed one is replaced and the request gets the answer it would get anyway.
 */
final class IncomingRequest
{
    /** Never resolves (RFC 2606). */
    private const PLACEHOLDER_HOST = 'malformed-host.invalid';

    public static function fromGlobals(): ServerRequestInterface
    {
        $creator = ServerRequestCreatorFactory::create();
        try {
            return $creator->createServerRequestFromGlobals();
        } catch (\InvalidArgumentException) {
            $_SERVER['HTTP_HOST'] = self::PLACEHOLDER_HOST;

            return $creator->createServerRequestFromGlobals();
        }
    }
}
