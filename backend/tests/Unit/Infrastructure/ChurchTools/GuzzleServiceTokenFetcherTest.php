<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Infrastructure\ChurchTools;

use CtPassStore\Infrastructure\ChurchTools\Exception\InvalidResponseException;
use CtPassStore\Infrastructure\ChurchTools\Exception\RateLimitedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\ServiceLoginRejectedException;
use CtPassStore\Infrastructure\ChurchTools\GuzzleChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\GuzzleServiceTokenFetcher;
use CtPassStore\Infrastructure\Setup\InstanceAddress;
use CtPassStore\Tests\Support\PinnedClientAssertions;
use GuzzleHttp\Client;
use GuzzleHttp\Exception\ConnectException;
use GuzzleHttp\Handler\MockHandler;
use GuzzleHttp\HandlerStack;
use GuzzleHttp\Middleware;
use GuzzleHttp\Psr7\Request;
use GuzzleHttp\Psr7\Response;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\RequestInterface;

/**
 * Catalog SU-08.
 */
final class GuzzleServiceTokenFetcherTest extends TestCase
{
    private const LOGIN = 'service-login-SECRET';
    private const PASSWORD = 'service-password-SECRET-9';
    private const TOKEN = 'fetched-token-SECRET-1234';

    /** @var list<array{request: RequestInterface, options: array<string, mixed>}> */
    private array $history = [];

    private MockHandler $mock;

    private function fetcher(): GuzzleServiceTokenFetcher
    {
        $address = new InstanceAddress('https://example.church.tools', 'example.church.tools', 443, '93.184.216.34');
        $this->history = [];
        $this->mock = new MockHandler();
        $stack = HandlerStack::create($this->mock);
        $stack->push(Middleware::history($this->history));

        return new GuzzleServiceTokenFetcher(
            $address,
            new Client(GuzzleChurchToolsClient::guzzleOptions($address->apiUrl(), pin: $address) + ['handler' => $stack]),
        );
    }

    /**
     * @param array<string, mixed> $body
     * @param array<string, string> $headers
     */
    private static function json(array $body, int $status = 200, array $headers = []): Response
    {
        return new Response($status, ['Content-Type' => 'application/json'] + $headers, json_encode($body, JSON_THROW_ON_ERROR));
    }

    private static function loginOk(string $status = 'success'): Response
    {
        return self::json(['data' => ['personId' => 42, 'status' => $status]], 200, ['Set-Cookie' => 'ChurchTools_ct=sess123; Path=/; Secure']);
    }

    public function testHappyPathSendsTheSessionCookieAndReturnsPersonAndToken(): void
    {
        $fetcher = $this->fetcher();
        $this->mock->append(self::loginOk(), self::json(['data' => self::TOKEN]));

        $result = $fetcher->fetch(self::LOGIN, self::PASSWORD);

        self::assertSame(42, $result->personId);
        self::assertSame(self::TOKEN, $result->token);
        self::assertCount(2, $this->history);
        $first = $this->history[0]['request'];
        $second = $this->history[1]['request'];
        self::assertSame('POST', $first->getMethod());
        self::assertSame('/api/login', $first->getUri()->getPath());
        self::assertSame(['username' => self::LOGIN, 'password' => self::PASSWORD], json_decode((string) $first->getBody(), true));
        self::assertSame('GET', $second->getMethod());
        self::assertSame('/api/persons/42/logintoken', $second->getUri()->getPath());
        self::assertStringContainsString('ChurchTools_ct=sess123', $second->getHeaderLine('Cookie'));
    }

    public function testRejectedLoginStatusesAreRejected(): void
    {
        foreach ([400, 401, 403] as $status) {
            $fetcher = $this->fetcher();
            $this->mock->append(new Response($status, [], '{"message":"nope"}'));
            try {
                $fetcher->fetch(self::LOGIN, self::PASSWORD);
                self::fail("Status $status must be rejected.");
            } catch (ServiceLoginRejectedException $e) {
                self::assertSame('ChurchTools rejected the service user\'s login name or password.', $e->getMessage());
            }
            self::assertCount(1, $this->history, 'No token request after a rejected login.');
        }
    }

    public function testSecondFactorIsRejectedWithItsOwnMessage(): void
    {
        foreach (['totp', 'twoFactorSetup'] as $status) {
            $fetcher = $this->fetcher();
            $this->mock->append(self::loginOk($status));
            try {
                $fetcher->fetch(self::LOGIN, self::PASSWORD);
                self::fail("Status $status must be rejected.");
            } catch (ServiceLoginRejectedException $e) {
                self::assertStringContainsString('second factor', $e->getMessage());
                self::assertStringContainsString('Turn off two-factor login', $e->getMessage());
            }
            self::assertCount(1, $this->history);
        }
    }

    public function testMissingOrEmptyTokenIsAnInvalidResponse(): void
    {
        foreach ([['data' => ''], ['data' => null], ['data' => 5], ['other' => 'x'], ['data' => 'has space']] as $body) {
            $fetcher = $this->fetcher();
            $this->mock->append(self::loginOk(), self::json($body));
            try {
                $fetcher->fetch(self::LOGIN, self::PASSWORD);
                self::fail('A missing token must fail.');
            } catch (InvalidResponseException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function testTwoFetchesDoNotShareCookies(): void
    {
        $fetcher = $this->fetcher();
        $this->mock->append(self::loginOk(), self::json(['data' => self::TOKEN]));
        $fetcher->fetch(self::LOGIN, self::PASSWORD);

        $this->mock->append(self::json(['data' => ['personId' => 42, 'status' => 'success']]), self::json(['data' => self::TOKEN]));
        $fetcher->fetch(self::LOGIN, self::PASSWORD);

        self::assertCount(4, $this->history);
        self::assertSame('', $this->history[2]['request']->getHeaderLine('Cookie'), 'The second login starts without the old session.');
        self::assertSame('', $this->history[3]['request']->getHeaderLine('Cookie'));
    }

    public function testExceptionMessagesContainNoPasswordOrToken(): void
    {
        $failures = [
            [new Response(401, [], self::PASSWORD . self::TOKEN)],
            [self::loginOk('totp')],
            [self::loginOk(), self::json(['data' => ''])],
            [self::loginOk(), new Response(500, [], self::TOKEN)],
            [self::loginOk(), new Response(404, [], self::TOKEN)],
            [new Response(200, [], 'not json ' . self::PASSWORD)],
            [new ConnectException('cannot connect ' . self::PASSWORD . self::LOGIN, new Request('POST', 'login'))],
            [self::loginOk(), new ConnectException('cannot connect ' . self::TOKEN, new Request('GET', 'x'))],
        ];
        foreach ($failures as $responses) {
            $fetcher = $this->fetcher();
            $this->mock->append(...$responses);
            try {
                $fetcher->fetch(self::LOGIN, self::PASSWORD);
                self::fail('Expected a failure.');
            } catch (\Throwable $e) {
                foreach ([self::PASSWORD, self::TOKEN, self::LOGIN] as $secret) {
                    self::assertStringNotContainsString($secret, $e->getMessage());
                }
            }
        }
    }

    public function testFetchedTokenIsRedactedInDumps(): void
    {
        $fetcher = $this->fetcher();
        $this->mock->append(self::loginOk(), self::json(['data' => self::TOKEN]));
        $result = $fetcher->fetch(self::LOGIN, self::PASSWORD);

        ob_start();
        var_dump($result);
        print_r($result);
        $dump = (string) ob_get_clean();

        self::assertStringNotContainsString(self::TOKEN, $dump);
        self::assertStringContainsString('redacted', $dump);
    }

    public function testRateLimitIsRateLimitedWithRetryAfter(): void
    {
        foreach ([0, 1] as $step) {
            $fetcher = $this->fetcher();
            $limited = new Response(429, ['Retry-After' => '120']);
            $step === 0 ? $this->mock->append($limited) : $this->mock->append(self::loginOk(), $limited);
            try {
                $fetcher->fetch(self::LOGIN, self::PASSWORD);
                self::fail('A 429 must fail.');
            } catch (RateLimitedException $e) {
                self::assertSame(120, $e->retryAfterSeconds());
            }
        }
    }

    public function testStackTracesContainNoPasswordOrToken(): void
    {
        $previous = ini_set('zend.exception_ignore_args', '0');
        try {
            $this->assertTracesAreClean();
        } finally {
            ini_set('zend.exception_ignore_args', (string) $previous);
        }
    }

    private function assertTracesAreClean(): void
    {
        $failures = [
            [new ConnectException('down', new Request('POST', 'login'))],
            [self::loginOk(), new ConnectException('down', new Request('GET', 'x'))],
            [self::loginOk(), self::json(['data' => ''])],
            [new Response(500, [], 'x')],
        ];
        foreach ($failures as $responses) {
            $fetcher = $this->fetcher();
            $this->mock->append(...$responses);
            try {
                $fetcher->fetch(self::LOGIN, self::PASSWORD);
                self::fail('Expected a failure.');
            } catch (\Throwable $e) {
                $trace = print_r($e->getTrace(), true) . $e->getTraceAsString();
                foreach ([self::PASSWORD, self::TOKEN] as $secret) {
                    self::assertStringNotContainsString($secret, $trace);
                }
            }
        }
    }

    public function testTheDefaultClientIsPinned(): void
    {
        $address = new InstanceAddress('https://example.church.tools', 'example.church.tools', 443, '93.184.216.34');
        $fetcher = new GuzzleServiceTokenFetcher($address);

        PinnedClientAssertions::assertPinned((new \ReflectionProperty(GuzzleServiceTokenFetcher::class, 'http'))->getValue($fetcher), $address);
    }
}
