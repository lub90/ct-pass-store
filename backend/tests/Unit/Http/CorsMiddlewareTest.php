<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Http;

use CtPassStore\Http\Middleware\CorsMiddleware;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\RequestHandlerInterface;
use Slim\Psr7\Factory\ServerRequestFactory;
use Slim\Psr7\Response;

/**
 * The one allowed origin (spec 4.2, catalog HT-02, HT-11): exactly the instance origin, nothing else.
 */
final class CorsMiddlewareTest extends TestCase
{
    private const INSTANCE = 'https://example.church.tools';

    private function handle(?string $origin, string $method = 'GET'): ResponseInterface
    {
        $request = (new ServerRequestFactory())->createServerRequest($method, 'https://backend.example.org/v1/test');
        if ($origin !== null) {
            $request = $request->withHeader('Origin', $origin);
        }
        $handler = new class implements RequestHandlerInterface {
            public function handle(ServerRequestInterface $request): ResponseInterface
            {
                return new Response(200);
            }
        };

        return (new CorsMiddleware(self::INSTANCE))->process($request, $handler);
    }

    public function testTheInstanceOriginGetsTheHeaders(): void
    {
        foreach (['GET', 'OPTIONS'] as $method) {
            $response = $this->handle(self::INSTANCE, $method);

            self::assertSame(self::INSTANCE, $response->getHeaderLine('Access-Control-Allow-Origin'), $method);
            self::assertSame('Authorization, Content-Type', $response->getHeaderLine('Access-Control-Allow-Headers'), $method);
            self::assertSame('GET, POST, PUT, DELETE, OPTIONS', $response->getHeaderLine('Access-Control-Allow-Methods'), $method);
            self::assertSame('600', $response->getHeaderLine('Access-Control-Max-Age'), $method);
            self::assertFalse($response->hasHeader('Access-Control-Allow-Credentials'), $method);
            self::assertSame(['Origin'], $response->getHeader('Vary'), $method);
        }
        self::assertSame(204, $this->handle(self::INSTANCE, 'OPTIONS')->getStatusCode());
    }

    public function testAPreflightFromAForeignOriginGetsNoCorsHeadersAndNeverReachesTheHandler(): void
    {
        $request = (new ServerRequestFactory())->createServerRequest('OPTIONS', 'https://backend.example.org/v1/test')
            ->withHeader('Origin', 'https://evil.example.org');
        $handler = new class implements RequestHandlerInterface {
            public int $calls = 0;

            public function handle(ServerRequestInterface $request): ResponseInterface
            {
                ++$this->calls;

                return new Response(200);
            }
        };

        $response = (new CorsMiddleware(self::INSTANCE))->process($request, $handler);

        self::assertSame(204, $response->getStatusCode());
        self::assertSame(0, $handler->calls);
        foreach (['Allow-Origin', 'Allow-Methods', 'Allow-Headers', 'Max-Age'] as $name) {
            self::assertFalse($response->hasHeader('Access-Control-' . $name), $name);
        }
    }

    /**
     * @return iterable<string, array{?string}>
     */
    public static function otherOrigins(): iterable
    {
        yield 'lookalike suffix' => ['https://example.church.tools.evil.com'];
        yield 'lookalike prefix' => ['https://evilexample.church.tools'];
        yield 'null string' => ['null'];
        yield 'no origin' => [null];
        yield 'empty' => [''];
        yield 'another origin' => ['http://localhost:5173'];
        yield 'other scheme' => ['http://example.church.tools'];
        yield 'other port' => ['https://example.church.tools:8443'];
        yield 'upper case' => ['https://EXAMPLE.church.tools'];
        yield 'trailing slash' => ['https://example.church.tools/'];
        yield 'wildcard' => ['*'];
    }

    #[DataProvider('otherOrigins')]
    public function testEveryOtherOriginGetsNoHeaders(?string $origin): void
    {
        foreach (['GET', 'OPTIONS'] as $method) {
            $response = $this->handle($origin, $method);

            self::assertFalse($response->hasHeader('Access-Control-Allow-Origin'), $method);
            self::assertFalse($response->hasHeader('Access-Control-Allow-Methods'), $method);
            self::assertSame(['Origin'], $response->getHeader('Vary'), $method);
        }
    }
}
