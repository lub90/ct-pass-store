<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\LiveInstance;

use CtPassStore\Tests\Support\LiveInstance\ChurchToolsCalls;
use GuzzleHttp\Exception\ConnectException;
use GuzzleHttp\Handler\MockHandler;
use GuzzleHttp\Psr7\Request;
use GuzzleHttp\Psr7\Response;
use PHPUnit\Framework\TestCase;

/**
 * A request that creates something is never sent twice: after a transport error the first attempt may have reached
 * ChurchTools, and a second one would create a duplicate that teardown doesn't know. Nothing is sent over the network;
 * the transport is a fake.
 */
final class ChurchToolsCallsTest extends TestCase
{
    public function testAPostIsNotSentAgainAfterATransportError(): void
    {
        $transport = new MockHandler([
            new ConnectException('connection reset', new Request('POST', 'persons')),
            new Response(201, [], '{"data":{"id":7}}'),
        ]);
        $calls = new ChurchToolsCalls('https://example.church.tools/api', $transport);

        try {
            $calls->call('POST', '/persons', 'token', ['firstName' => 'x']);
            self::fail('The POST must fail instead of being sent again.');
        } catch (\RuntimeException $e) {
            self::assertSame("POST /persons: ChurchTools didn't answer; a request that creates something is not sent again.", $e->getMessage());
        }

        self::assertCount(1, $transport, 'The second answer was never asked for.');
        self::assertCount(1, $calls->events);
    }

    public function testAPostThatIsAnsweredIsReturned(): void
    {
        $calls = new ChurchToolsCalls('https://example.church.tools/api', new MockHandler([new Response(201, [], '{"data":{"id":7}}')]));

        $answer = $calls->call('POST', '/persons', 'token', ['firstName' => 'x']);

        self::assertSame(201, $answer['status']);
        self::assertSame(['data' => ['id' => 7]], $answer['body']);
    }
}
