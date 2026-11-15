<?php

declare(strict_types=1);

namespace CtPassStore\Http\Middleware;

use Psr\Http\Message\ResponseInterface as Response;
use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Server\MiddlewareInterface;
use Psr\Http\Server\RequestHandlerInterface as Handler;
use Slim\Psr7\Response as SlimResponse;

/**
 * CORS for `/v1/setup` only, in every mode (spec 4.2, 4.10): any origin may call it, because the backend doesn't know
 * the instance yet. Never `Access-Control-Allow-Credentials`. Sits outside {@see CorsMiddleware}: in the setup mode
 * that one doesn't exist, in the normal mode a `/v1/setup` request that isn't a preflight passes through it too and
 * this middleware then overrides its `Access-Control-Allow-Origin` with `*`. All other paths pass through untouched.
 */
final class SetupCorsMiddleware implements MiddlewareInterface
{
    public const PATH = '/v1/setup';

    public function process(Request $request, Handler $handler): Response
    {
        if ($request->getUri()->getPath() !== self::PATH) {
            return $handler->handle($request);
        }
        $response = $request->getMethod() === 'OPTIONS' ? new SlimResponse(204) : $handler->handle($request);

        return $response->withHeader('Access-Control-Allow-Origin', '*')
            ->withHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            ->withHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
}
