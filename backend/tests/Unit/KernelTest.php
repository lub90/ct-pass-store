<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit;

use CtPassStore\Config\BackendConfig;
use CtPassStore\Config\Tuning;
use CtPassStore\Kernel;
use CtPassStore\KernelSeams;
use GuzzleHttp\Handler\MockHandler;
use GuzzleHttp\HandlerStack;
use GuzzleHttp\Middleware;
use GuzzleHttp\Psr7\Response;
use GuzzleHttp\RequestOptions;
use PHPUnit\Framework\TestCase;

final class KernelTest extends TestCase
{
    public function testTheChurchToolsClientUsesTheConfiguredTimeout(): void
    {
        $config = new BackendConfig('https://example.church.tools/api', 'service-token', ['https://example.church.tools'], '/nonexistent/credentials.php', sys_get_temp_dir(), 'client', 'secret', str_repeat('s', 40));
        $history = [];
        $stack = HandlerStack::create(new MockHandler([new Response(200, ['Content-Type' => 'application/json'], '{"data":[]}')]));
        $stack->push(Middleware::history($history));

        Kernel::churchToolsClient($config, Tuning::fromArray(['CT_TIMEOUT_SECONDS' => 9]), new KernelSeams(httpHandler: \Closure::fromCallable($stack)))->getCategories(7);

        self::assertCount(1, $history);
        self::assertSame(9.0, $history[0]['options'][RequestOptions::TIMEOUT]);
        self::assertSame(9.0, $history[0]['options'][RequestOptions::CONNECT_TIMEOUT]);
    }
}
