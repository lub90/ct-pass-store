<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Infrastructure\ChurchTools;

use CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\Credential;
use CtPassStore\Infrastructure\ChurchTools\Exception\ChurchToolsException;
use CtPassStore\Infrastructure\ChurchTools\Exception\InvalidResponseException;
use CtPassStore\Infrastructure\ChurchTools\Exception\NotAuthenticatedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\NotFoundException;
use CtPassStore\Infrastructure\ChurchTools\Exception\NotPermittedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\OAuthClientRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\OAuthCodeRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\RateLimitedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\ServiceCredentialRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\UnavailableException;
use CtPassStore\Infrastructure\ChurchTools\GuzzleChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\LoginResult;
use CtPassStore\Infrastructure\ChurchTools\PersonStatus;
use CtPassStore\Infrastructure\Setup\InstanceAddress;
use CtPassStore\Tests\Support\PinnedClientAssertions;
use GuzzleHttp\Client;
use GuzzleHttp\Exception\ConnectException;
use GuzzleHttp\Handler\MockHandler;
use GuzzleHttp\HandlerStack;
use GuzzleHttp\Middleware;
use GuzzleHttp\Psr7\Request;
use GuzzleHttp\Psr7\Response;
use GuzzleHttp\RequestOptions;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Psr\Http\Message\RequestInterface;

/**
 * Catalog section 5 (CC-01 to CC-23) and ST-12.
 */
final class GuzzleChurchToolsClientTest extends TestCase
{
    private const SERVICE_TOKEN = 'service-token-SECRET-1234';
    private const USER_TOKEN = 'user-token-SECRET-5678';
    private const PASSWORD = 'primary-password-SECRET-9';
    private const NOW = 1_800_000_000;

    /** @var list<array{request: RequestInterface, options: array<string, mixed>}> */
    private array $history = [];

    private MockHandler $mock;

    private function client(string $apiUrl = 'https://example.church.tools/api'): GuzzleChurchToolsClient
    {
        $this->history = [];
        $this->mock = new MockHandler();
        $stack = HandlerStack::create($this->mock);
        $stack->push(Middleware::history($this->history));

        return new GuzzleChurchToolsClient(
            $apiUrl,
            Credential::loginToken(self::SERVICE_TOKEN),
            http: new Client(GuzzleChurchToolsClient::guzzleOptions($apiUrl) + ['handler' => $stack]),
            now: static fn(): int => self::NOW,
        );
    }

    /**
     * @param array<mixed>|string $body
     * @param array<string, string> $headers
     */
    private function respond(int $status, array|string $body = [], array $headers = []): void
    {
        $this->mock->append(new Response(
            $status,
            $headers + ['Content-Type' => 'application/json'],
            is_string($body) ? $body : json_encode($body, JSON_THROW_ON_ERROR),
        ));
    }

    private function lastRequest(): RequestInterface
    {
        self::assertNotEmpty($this->history);

        return $this->history[array_key_last($this->history)]['request'];
    }

    /**
     * @return iterable<string, array{float}>
     */
    public static function nonPositiveTimeouts(): iterable
    {
        yield 'zero (no timeout in Guzzle)' => [0.0];
        yield 'negative' => [-1.0];
        yield 'NAN' => [NAN];
        yield 'INF' => [INF];
    }

    #[DataProvider('nonPositiveTimeouts')]
    public function testGuzzleOptionsRejectANonPositiveTimeout(float $timeout): void
    {
        $this->expectException(\InvalidArgumentException::class);
        GuzzleChurchToolsClient::guzzleOptions('https://example.church.tools/api', $timeout);
    }

    #[DataProvider('nonPositiveTimeouts')]
    public function testTheConstructorRejectsANonPositiveTimeout(float $timeout): void
    {
        $this->expectException(\InvalidArgumentException::class);
        new GuzzleChurchToolsClient('https://example.church.tools/api', Credential::loginToken(self::SERVICE_TOKEN), $timeout);
    }

    public function testTheConstructorBuildsItsClientWithTheGivenTimeout(): void
    {
        $client = $this->constructedClient(9.0);
        $client->getCategories(7);

        self::assertCount(1, $this->history);
        self::assertSame(9.0, $this->history[0]['options'][RequestOptions::TIMEOUT]);
        self::assertSame(9.0, $this->history[0]['options'][RequestOptions::CONNECT_TIMEOUT]);
    }

    public function testTheConstructorsDefaultTimeoutIsFiveSeconds(): void
    {
        $client = $this->constructedClient(null);
        $client->getCategories(7);

        self::assertCount(1, $this->history);
        self::assertSame(5.0, $this->history[0]['options'][RequestOptions::TIMEOUT]);
        self::assertSame(5.0, $this->history[0]['options'][RequestOptions::CONNECT_TIMEOUT]);
    }

    private function constructedClient(?float $timeout): GuzzleChurchToolsClient
    {
        $this->history = [];
        $mock = new MockHandler([new Response(200, ['Content-Type' => 'application/json'], '{"data":[]}')]);
        $stack = HandlerStack::create($mock);
        $stack->push(Middleware::history($this->history));
        $credential = Credential::loginToken(self::SERVICE_TOKEN);

        return $timeout === null
            ? new GuzzleChurchToolsClient('https://example.church.tools/api', $credential, handler: $stack)
            : new GuzzleChurchToolsClient('https://example.church.tools/api', $credential, $timeout, handler: $stack);
    }

    // ---------------------------------------------------------------- CC-01 URLs

    /**
     * @return iterable<string, array{string}>
     */
    public static function baseUrls(): iterable
    {
        yield 'without trailing slash' => ['https://example.church.tools/api'];
        yield 'with trailing slash' => ['https://example.church.tools/api/'];
    }

    #[DataProvider('baseUrls')]
    public function testApiPathIsNeverDropped(string $apiUrl): void
    {
        $client = $this->client($apiUrl);
        $this->respond(200, ['data' => [], 'meta' => ['count' => 0]]);

        $client->getValues(7, 13);

        self::assertSame(
            'https://example.church.tools/api/custommodules/7/customdatacategories/13/customdatavalues',
            (string) $this->lastRequest()->getUri(),
        );
    }

    /**
     * @return iterable<string, array{int}>
     */
    public static function unknownModuleStatuses(): iterable
    {
        yield '404' => [404];
        yield '400 validation.integer (real ChurchTools)' => [400];
    }

    #[DataProvider('unknownModuleStatuses')]
    public function testUnknownModuleKeyIsNotFound(int $status): void
    {
        $client = $this->client();
        $this->respond($status, ['message' => 'validation.integer']);

        $this->expectException(NotFoundException::class);
        $client->getModuleByKey('ctpassstore');
    }

    public function testA400OnOtherCallsIsNotNotFound(): void
    {
        $client = $this->client();
        $this->respond(400, ['message' => 'bad']);

        $this->expectException(InvalidResponseException::class);
        $client->getCategories(7);
    }

    public function testModuleKeyIsValidatedBeforeItGoesIntoTheUrl(): void
    {
        $client = $this->client();

        $this->expectException(\InvalidArgumentException::class);
        $client->getModuleByKey('../permissions/global');
    }

    public function testNonPositiveIdsAreRejectedBeforeAnyRequest(): void
    {
        $client = $this->client();

        try {
            $client->deleteValue(7, 13, 0);
            self::fail('Expected an exception.');
        } catch (\InvalidArgumentException) {
            self::assertSame([], $this->history);
        }
    }

    // ---------------------------------------------------------------- CC-02, CC-12 credentials

    public function testKvCallsUseTheServiceCredentialAndOnlyAuthenticated(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => ['id' => 7]]);

        $client->getModuleByKey('ctpassstore');

        $request = $this->lastRequest();
        self::assertSame('Login ' . self::SERVICE_TOKEN, $request->getHeaderLine('Authorization'));
        self::assertSame('1', $request->getHeaderLine('X-OnlyAuthenticated'));
        self::assertSame('https://example.church.tools/api/custommodules/ctpassstore', (string) $request->getUri());
    }

    public function testUserCallsUseTheUserCredentialAndNeverTheServiceCredential(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => ['id' => 5, 'cmsUserId' => 'jdoe']]);
        $this->respond(200, ['data' => ['ctpassstore' => ['view' => true]]]);

        $client->whoami(Credential::bearerToken(self::USER_TOKEN));
        $client->globalPermissions(Credential::bearerToken(self::USER_TOKEN));

        foreach ($this->history as $entry) {
            self::assertSame('Bearer ' . self::USER_TOKEN, $entry['request']->getHeaderLine('Authorization'));
            self::assertSame('1', $entry['request']->getHeaderLine('X-OnlyAuthenticated'));
        }
    }

    public function testLoginSendsNoAuthorizationHeader(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => ['personId' => 5, 'status' => 'success', 'message' => 'ok', 'location' => null]]);

        $client->verifyLogin('jdoe', self::PASSWORD);

        $request = $this->lastRequest();
        self::assertFalse($request->hasHeader('Authorization'));
        self::assertSame('POST', $request->getMethod());
        self::assertSame(['username' => 'jdoe', 'password' => self::PASSWORD], json_decode((string) $request->getBody(), true));
    }

    // ---------------------------------------------------------------- CC-03, CC-13 envelope

    public function testDataEnvelopeIsUnwrapped(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => ['id' => 5, 'cmsUserId' => 'jdoe'], 'meta' => ['simulatingUserId' => null]]);

        $person = $client->whoami(Credential::bearerToken(self::USER_TOKEN));

        self::assertSame([5, 'jdoe'], [$person->id, $person->username]);
    }

    /**
     * @return iterable<string, array{string}>
     */
    public static function unusableBodies(): iterable
    {
        yield 'no data member' => ['{"meta": {}}'];
        yield 'data null' => ['{"data": null}'];
        yield 'data is a list' => ['{"data": [1, 2]}'];
        yield 'data is a string' => ['{"data": "x"}'];
        yield 'HTML' => ['<html><body>Login</body></html>'];
        yield 'empty body' => [''];
        yield 'JSON list' => ['[{"data": {}}]'];
    }

    #[DataProvider('unusableBodies')]
    public function testUnusableBodiesAreInvalidResponsesNeverEmptyData(string $body): void
    {
        $client = $this->client();
        $this->respond(200, $body);

        $this->expectException(InvalidResponseException::class);
        $client->whoami(Credential::bearerToken(self::USER_TOKEN));
    }

    public function testCategoryListMustBeAListOfObjects(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => ['id' => 1]]);

        $this->expectException(InvalidResponseException::class);
        $client->getCategories(7);
    }

    // ---------------------------------------------------------------- activeGroupIds

    /**
     * @return array<string, mixed>
     */
    private static function membership(mixed $groupId, string $status): array
    {
        return ['group' => ['domainIdentifier' => $groupId], 'groupMemberStatus' => $status];
    }

    public function testActiveGroupIdsKeepOnlyActiveMembershipsAndUseTheUsersToken(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [
            self::membership('12', 'active'),
            self::membership('13', 'waiting'),
            self::membership('14', 'requested'),
            self::membership('15', 'to_delete'),
            self::membership('12', 'active'),
        ]]);

        self::assertSame([12], $client->activeGroupIds(Credential::bearerToken(self::USER_TOKEN), 5));
        $request = $this->lastRequest();
        self::assertSame('Bearer ' . self::USER_TOKEN, $request->getHeaderLine('Authorization'));
        self::assertSame('1', $request->getHeaderLine('X-OnlyAuthenticated'));
        self::assertSame('/api/persons/5/groups', $request->getUri()->getPath());
    }

    /**
     * @return iterable<string, array{string}>
     */
    public static function nonActiveStatuses(): iterable
    {
        yield 'inactive' => ['inactive'];
        yield 'capitalised' => ['Active'];
        yield 'upper case' => ['ACTIVE'];
        yield 'empty' => [''];
        yield 'leading space' => [' active'];
        yield 'trailing space' => ['active '];
        yield 'unknown' => ['archived'];
    }

    #[DataProvider('nonActiveStatuses')]
    public function testOnlyTheExactStatusActiveCounts(string $status): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [self::membership('12', $status), self::membership('13', 'active')]]);

        self::assertSame([13], $client->activeGroupIds(Credential::bearerToken(self::USER_TOKEN), 5));
    }

    public function testAnAdminGroupOnlyOnTheSecondPageIsReturned(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [self::membership('1', 'active')], 'meta' => ['pagination' => ['lastPage' => 2]]]);
        $this->respond(200, ['data' => [self::membership('99', 'active')], 'meta' => ['pagination' => ['lastPage' => 2]]]);

        self::assertContains(99, $client->activeGroupIds(Credential::bearerToken(self::USER_TOKEN), 5));
    }

    public function testActiveGroupIdsFollowAllPages(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [self::membership('1', 'active')], 'meta' => ['pagination' => ['lastPage' => 2]]]);
        $this->respond(200, ['data' => [self::membership('2', 'active')], 'meta' => ['pagination' => ['lastPage' => 2]]]);

        self::assertSame([1, 2], $client->activeGroupIds(Credential::bearerToken(self::USER_TOKEN), 5));
        self::assertCount(2, $this->history);
    }

    /**
     * @return iterable<string, array{int, class-string<ChurchToolsException>}>
     */
    public static function groupFailures(): iterable
    {
        yield '401' => [401, NotAuthenticatedException::class];
        yield '403' => [403, NotPermittedException::class];
        yield '404' => [404, NotFoundException::class];
        yield '429' => [429, RateLimitedException::class];
        yield '500' => [500, UnavailableException::class];
    }

    /**
     * @param class-string<ChurchToolsException> $exception
     */
    #[DataProvider('groupFailures')]
    public function testActiveGroupIdsMapFailures(int $status, string $exception): void
    {
        $client = $this->client();
        $this->respond($status, []);

        $this->expectException($exception);
        $client->activeGroupIds(Credential::bearerToken(self::USER_TOKEN), 5);
    }

    /**
     * @return iterable<string, array{array<string, mixed>}>
     */
    public static function malformedGroupAnswers(): iterable
    {
        yield 'no status' => [['data' => [['group' => ['domainIdentifier' => '1']]]]];
        yield 'active without group' => [['data' => [['groupMemberStatus' => 'active']]]];
        yield 'active with bad ID' => [['data' => [self::membership('012', 'active')]]];
        yield 'active with decimal-point ID' => [['data' => [self::membership('1.0', 'active')]]];
        yield 'data not a list' => [['data' => ['id' => 1]]];
        yield 'bad lastPage' => [['data' => [], 'meta' => ['pagination' => ['lastPage' => 'x']]]];
        yield 'lastPage 0' => [['data' => [], 'meta' => ['pagination' => ['lastPage' => 0]]]];
        yield 'lastPage -1' => [['data' => [], 'meta' => ['pagination' => ['lastPage' => -1]]]];
        yield 'lastPage 101' => [['data' => [], 'meta' => ['pagination' => ['lastPage' => 101]]]];
    }

    /**
     * @param array<string, mixed> $body
     */
    #[DataProvider('malformedGroupAnswers')]
    public function testActiveGroupIdsRejectMalformedAnswers(array $body): void
    {
        $client = $this->client();
        $this->respond(200, $body);

        $this->expectException(InvalidResponseException::class);
        $client->activeGroupIds(Credential::bearerToken(self::USER_TOKEN), 5);
    }

    // ---------------------------------------------------------------- ST-12 meta.count

    public function testValuesAreReturnedWhenMetaCountMatches(): void
    {
        $client = $this->client();
        $values = [['id' => 1, 'dataCategoryId' => 13, 'value' => '{}'], ['id' => 2, 'dataCategoryId' => 13, 'value' => '{}']];
        $this->respond(200, ['data' => $values, 'meta' => ['count' => 2]]);

        self::assertSame($values, $client->getValues(7, 13));
    }

    public function testAnEmptyCategoryIsValid(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [], 'meta' => ['count' => 0]]);

        self::assertSame([], $client->getValues(7, 13));
    }

    /**
     * @return iterable<string, array{array<string, mixed>}>
     */
    public static function incompleteValueResponses(): iterable
    {
        $one = [['id' => 1, 'dataCategoryId' => 13, 'value' => '{}']];
        yield 'count larger than the list' => [['data' => $one, 'meta' => ['count' => 2]]];
        yield 'count smaller than the list' => [['data' => $one, 'meta' => ['count' => 0]]];
        yield 'count missing' => [['data' => $one]];
        yield 'meta missing, empty list' => [['data' => []]];
        yield 'count as a string' => [['data' => $one, 'meta' => ['count' => '1']]];
    }

    public function testMetaCountAsAFloatIsNotAccepted(): void
    {
        $client = $this->client();
        $this->respond(200, '{"data": [{"id": 1, "dataCategoryId": 13, "value": "{}"}], "meta": {"count": 1.0}}');

        $this->expectException(InvalidResponseException::class);
        $client->getValues(7, 13);
    }

    /**
     * @param array<string, mixed> $body
     */
    #[DataProvider('incompleteValueResponses')]
    public function testIncompleteValueListsAreNeverTreatedAsComplete(array $body): void
    {
        $client = $this->client();
        $this->respond(200, $body);

        $this->expectException(InvalidResponseException::class);
        $client->getValues(7, 13);
    }

    // ---------------------------------------------------------------- writes

    public function testCreateValueSendsTheValueAndReturnsTheNewId(): void
    {
        $client = $this->client();
        $this->respond(201, ['data' => ['id' => 42, 'dataCategoryId' => 13, 'value' => '{"a":1}']]);

        self::assertSame(42, $client->createValue(7, 13, '{"a":1}'));

        $request = $this->lastRequest();
        self::assertSame('POST', $request->getMethod());
        self::assertSame(['dataCategoryId' => 13, 'value' => '{"a":1}'], json_decode((string) $request->getBody(), true));
    }

    public function testCreateValueWithoutAnIdInTheResponseIsInvalid(): void
    {
        $client = $this->client();
        $this->respond(201, ['data' => ['dataCategoryId' => 13]]);

        $this->expectException(InvalidResponseException::class);
        $client->createValue(7, 13, '{}');
    }

    public function testUpdateAndDeleteAddressExactlyTheGivenValue(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => ['id' => 42]]);
        $this->respond(204, '');

        $client->updateValue(7, 13, 42, '{"b":2}');
        $client->deleteValue(7, 13, 42);

        self::assertSame('PUT', $this->history[0]['request']->getMethod());
        self::assertSame(['id' => 42, 'dataCategoryId' => 13, 'value' => '{"b":2}'], json_decode((string) $this->history[0]['request']->getBody(), true));
        self::assertSame('DELETE', $this->history[1]['request']->getMethod());
        self::assertStringEndsWith('/customdatacategories/13/customdatavalues/42', (string) $this->history[1]['request']->getUri());
    }

    // ---------------------------------------------------------------- CC-04, CC-05 error mapping

    /**
     * @return iterable<string, array{int, class-string<ChurchToolsException>}>
     */
    public static function userCallErrors(): iterable
    {
        yield '401' => [401, NotAuthenticatedException::class];
        yield '403' => [403, NotPermittedException::class];
        yield '404' => [404, NotFoundException::class];
        yield '429' => [429, RateLimitedException::class];
        yield '500' => [500, UnavailableException::class];
        yield '503' => [503, UnavailableException::class];
        yield '302 (redirects are not followed)' => [302, InvalidResponseException::class];
        yield '400' => [400, InvalidResponseException::class];
        yield '418' => [418, InvalidResponseException::class];
    }

    /**
     * @param class-string<ChurchToolsException> $expected
     */
    #[DataProvider('userCallErrors')]
    public function testUserCallErrorsAreMappedByStatus(int $status, string $expected): void
    {
        $client = $this->client();
        $this->respond($status, ['message' => 'nope'], $status === 302 ? ['Location' => 'https://evil.example/steal'] : []);

        $this->expectException($expected);
        $client->whoami(Credential::bearerToken(self::USER_TOKEN));
    }

    /**
     * @return iterable<string, array{int}>
     */
    public static function rejectedServiceStatuses(): iterable
    {
        yield '401' => [401];
        yield '403' => [403];
    }

    #[DataProvider('rejectedServiceStatuses')]
    public function testRejectedServiceCredentialIsAConfigurationProblem(int $status): void
    {
        $client = $this->client();
        $this->respond($status, ['message' => 'nope']);

        $this->expectException(ServiceCredentialRejectedException::class);
        $client->getCategories(7);
    }

    public function testNetworkErrorsAreUnavailable(): void
    {
        $client = $this->client();
        $this->mock->append(new ConnectException('cURL error 28: timeout for Authorization: Login ' . self::SERVICE_TOKEN, new Request('GET', 'x')));

        try {
            $client->getCategories(7);
            self::fail('Expected an exception.');
        } catch (UnavailableException $e) {
            self::assertStringNotContainsString(self::SERVICE_TOKEN, $e->getMessage());
        }
    }

    public function testNetworkErrorsNameTheCurlErrorNumber(): void
    {
        $client = $this->client();
        $this->mock->append(new ConnectException('cURL error 6: Could not resolve host', new Request('GET', 'x'), null, ['errno' => 6]));

        try {
            $client->getCategories(7);
            self::fail('Expected an exception.');
        } catch (UnavailableException $e) {
            self::assertStringContainsString('ConnectException, cURL error 6', $e->getMessage());
            self::assertStringNotContainsString('resolve host', $e->getMessage(), "Guzzle's own message isn't passed on.");
        }
    }

    // ---------------------------------------------------------------- OAuth code exchange (spec 4.4.2)

    private const CLIENT_SECRET = 'oauth-client-SECRET-77';
    private const CODE = 'auth-code-SECRET-88';
    private const VERIFIER = 'pkce-verifier-SECRET-99';

    private function exchange(GuzzleChurchToolsClient $client): string
    {
        return $client->exchangeAuthorizationCode('client-id', self::CLIENT_SECRET, self::CODE, 'https://example.church.tools/ccm/ctpassstore/', self::VERIFIER);
    }

    /**
     * @return iterable<string, array{string}>
     */
    public static function apiUrls(): iterable
    {
        yield 'without slash' => ['https://example.church.tools/api'];
        yield 'with slash' => ['https://example.church.tools/api/'];
    }

    #[DataProvider('apiUrls')]
    public function testTheCodeExchangeGoesToTheInstanceRoot(string $apiUrl): void
    {
        $client = $this->client($apiUrl);
        $this->respond(200, ['token_type' => 'Bearer', 'expires_in' => 3600, 'access_token' => 'ct-access-token', 'refresh_token' => 'ct-refresh-token']);

        self::assertSame('ct-access-token', $this->exchange($client));

        $request = $this->lastRequest();
        self::assertSame('POST', $request->getMethod());
        self::assertSame('https://example.church.tools/oauth/access_token', (string) $request->getUri());
        self::assertSame('application/x-www-form-urlencoded', $request->getHeaderLine('Content-Type'));
        self::assertFalse($request->hasHeader('Authorization'), 'The service user\'s token is never sent to the OAuth server.');
        parse_str((string) $request->getBody(), $form);
        self::assertSame([
            'grant_type' => 'authorization_code',
            'client_id' => 'client-id',
            'client_secret' => self::CLIENT_SECRET,
            'redirect_uri' => 'https://example.church.tools/ccm/ctpassstore/',
            'code' => self::CODE,
            'code_verifier' => self::VERIFIER,
        ], $form);
    }

    /**
     * AX-09 at the client: only the access token leaves the client; the refresh token is dropped right here.
     */
    public function testTheRefreshTokenNeverLeavesTheClient(): void
    {
        $client = $this->client();
        $this->respond(200, ['token_type' => 'Bearer', 'expires_in' => 3600, 'access_token' => 'ct-access-token', 'refresh_token' => 'ct-REFRESH-token-secret']);

        $result = $this->exchange($client);

        self::assertSame('ct-access-token', $result);
        self::assertStringNotContainsString('REFRESH', $result);
    }

    /**
     * @param array<string, mixed>|string $body
     * @param class-string<\Throwable> $exception
     */
    #[DataProvider('exchangeErrors')]
    public function testCodeExchangeErrors(int $status, array|string $body, string $exception): void
    {
        $client = $this->client();
        $this->respond($status, $body);

        // Caught here and checked outside: a fail() inside the try would be caught by catch (\Throwable) itself.
        $caught = null;
        try {
            $this->exchange($client);
        } catch (\Throwable $e) {
            $caught = $e;
        }

        self::assertInstanceOf($exception, $caught, 'Expected ' . $exception);
        foreach ([self::CLIENT_SECRET, self::CODE, self::VERIFIER] as $secret) {
            self::assertStringNotContainsString($secret, $caught->getMessage());
        }
    }

    /**
     * @return iterable<string, array{int, array<string, mixed>|string, class-string<\Throwable>}>
     */
    public static function exchangeErrors(): iterable
    {
        yield 'invalid_grant' => [400, ['error' => 'invalid_grant', 'error_description' => 'The authorization code has expired'], OAuthCodeRejectedException::class];
        yield 'invalid_request' => [400, ['error' => 'invalid_request', 'hint' => 'Check the code_verifier ' . self::VERIFIER], OAuthCodeRejectedException::class];
        yield '400 without JSON' => [400, 'Bad Request', OAuthCodeRejectedException::class];
        yield 'invalid_client 401' => [401, ['error' => 'invalid_client'], OAuthClientRejectedException::class];
        yield 'invalid_client 400' => [400, ['error' => 'invalid_client'], OAuthClientRejectedException::class];
        yield '401 without JSON' => [401, '', OAuthClientRejectedException::class];
        // Measured 2026-11-10: an unknown client ID gives ChurchTools' own 404, not an OAuth error.
        yield 'unknown client ID (404)' => [404, ['message' => 'OAuthClientEntity [x] not found.', 'messageKey' => 'error.notfound', 'args' => ['model' => 'OAuthClientEntity', 'id' => 'x']], OAuthClientRejectedException::class];
        yield 'error code with odd characters' => [400, ['error' => "x\n" . self::CODE], OAuthCodeRejectedException::class];
        yield '429' => [429, [], RateLimitedException::class];
        yield '500' => [500, [], UnavailableException::class];
        yield 'no access_token' => [200, ['token_type' => 'Bearer'], InvalidResponseException::class];
        yield 'empty access_token' => [200, ['access_token' => ''], InvalidResponseException::class];
        yield 'not JSON' => [200, 'nope', InvalidResponseException::class];
    }

    // ---------------------------------------------------------------- CC-06 no secrets in messages

    public function testExceptionMessagesNeverContainSecrets(): void
    {
        $client = $this->client();
        $statuses = [401, 403, 404, 429, 500, 302, 400];
        foreach ($statuses as $status) {
            $this->respond($status, ['message' => 'echo ' . self::USER_TOKEN . ' ' . self::SERVICE_TOKEN]);
        }

        foreach ($statuses as $status) {
            try {
                $client->whoami(Credential::bearerToken(self::USER_TOKEN));
                self::fail("Expected an exception for $status.");
            } catch (ChurchToolsException $e) {
                self::assertStringNotContainsString(self::USER_TOKEN, $e->getMessage());
                self::assertStringNotContainsString(self::SERVICE_TOKEN, $e->getMessage());
                self::assertStringNotContainsString('echo', $e->getMessage(), 'Response bodies must not be copied into messages.');
            }
        }
    }

    /**
     * CC-06 for every kind of call that carries a secret, on every kind of failure, including network errors whose
     * Guzzle message would contain the request.
     *
     * @return iterable<string, array{string}>
     */
    public static function secretCarryingCalls(): iterable
    {
        foreach (['user call', 'service call', 'login', 'code exchange'] as $call) {
            yield $call => [$call];
        }
    }

    #[DataProvider('secretCarryingCalls')]
    public function testNoSecretInAnyFailureOfAnyCall(string $call): void
    {
        $secrets = [self::USER_TOKEN, self::SERVICE_TOKEN, self::PASSWORD, self::CLIENT_SECRET, self::CODE, self::VERIFIER];
        $echo = 'echo ' . implode(' ', $secrets);
        $failures = [400, 401, 403, 404, 429, 500, 503, 302, 200];
        $client = $this->client();
        foreach ($failures as $status) {
            $this->respond($status, $status === 200 ? '<html>' . $echo . '</html>' : ['message' => $echo, 'error' => $echo]);
        }
        $this->mock->append(new ConnectException('cURL error 28: ' . $echo, new Request('POST', 'x'), null, ['errno' => 28]));

        $send = match ($call) {
            'user call' => fn() => $client->whoami(Credential::bearerToken(self::USER_TOKEN)),
            'service call' => fn() => $client->getValues(7, 8),
            'login' => fn() => $client->verifyLogin('jdoe', self::PASSWORD),
            default => fn() => $this->exchange($client),
        };
        foreach ([...$failures, 'network'] as $failure) {
            try {
                $send();
            } catch (ChurchToolsException $e) {
                foreach ($secrets as $secret) {
                    self::assertStringNotContainsString($secret, $e->getMessage(), "$call, $failure");
                }
                self::assertStringNotContainsString('echo', $e->getMessage(), "$call, $failure: bodies are never copied.");
            }
        }
    }

    /**
     * IJ-01: the OAuth code only ever goes into the form body, properly encoded. Characters that mean something in a
     * form can't add or replace parameters.
     */
    public function testACodeCantAddParametersToTheTokenRequest(): void
    {
        $client = $this->client();
        $this->respond(200, ['access_token' => 'ct-access-token']);
        $code = "x&grant_type=password&client_id=evil#frag\r\nX-Evil: 1";

        $client->exchangeAuthorizationCode('client-id', self::CLIENT_SECRET, $code, 'https://example.church.tools/ccm/ctpassstore/', self::VERIFIER);

        $request = $this->lastRequest();
        self::assertSame('https://example.church.tools/oauth/access_token', (string) $request->getUri(), 'Nothing reaches the URL.');
        self::assertFalse($request->hasHeader('X-Evil'));
        parse_str((string) $request->getBody(), $form);
        self::assertSame(['grant_type', 'client_id', 'client_secret', 'redirect_uri', 'code', 'code_verifier'], array_keys($form));
        self::assertSame('authorization_code', $form['grant_type']);
        self::assertSame('client-id', $form['client_id']);
        self::assertSame($code, $form['code']);
    }

    /**
     * IJ-01: IDs in KV paths are integers and must be positive; there's no way to put text into the path.
     */
    public function testKvPathsTakeOnlyPositiveIntegers(): void
    {
        $client = $this->client();
        foreach ([fn() => $client->getValues(0, 1), fn() => $client->getValues(1, -1), fn() => $client->deleteValue(1, 1, 0)] as $call) {
            try {
                $call();
                self::fail('Expected an InvalidArgumentException.');
            } catch (\InvalidArgumentException) {
            }
        }
        self::assertSame([], $this->history, 'No request was sent.');
    }

    /**
     * CC-15: against a real TLS server with a self-signed certificate, the real client (no injected Guzzle) refuses
     * the connection before any request, and with it the service token, goes out.
     */
    public function testASelfSignedCertificateIsRejected(): void
    {
        if (!function_exists('pcntl_fork') || !function_exists('posix_kill')) {
            self::markTestSkipped('pcntl and posix are needed for the local TLS server.');
        }
        $key = openssl_pkey_new(['private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA]);
        self::assertNotFalse($key);
        $csr = openssl_csr_new(['commonName' => '127.0.0.1'], $key);
        self::assertNotFalse($csr);
        $certificate = openssl_csr_sign($csr, null, $key, 1);
        self::assertNotFalse($certificate);
        self::assertTrue(openssl_x509_export($certificate, $certPem));
        self::assertTrue(openssl_pkey_export($key, $keyPem));
        $pem = (string) tempnam(sys_get_temp_dir(), 'ctps-tls-');
        file_put_contents($pem, $certPem . $keyPem);

        $server = stream_socket_server('tcp://127.0.0.1:0', $errno, $error, STREAM_SERVER_BIND | STREAM_SERVER_LISTEN, stream_context_create(['ssl' => ['local_cert' => $pem]]));
        self::assertNotFalse($server, $error);
        $port = (int) substr((string) strrchr((string) stream_socket_get_name($server, false), ':'), 1);
        $requestSeen = (string) tempnam(sys_get_temp_dir(), 'ctps-tls-seen-');

        $pid = pcntl_fork();
        self::assertNotSame(-1, $pid);
        if ($pid === 0) {
            $connection = @stream_socket_accept($server, 10);
            if ($connection !== false) {
                stream_set_timeout($connection, 5);
                if (@stream_socket_enable_crypto($connection, true, STREAM_CRYPTO_METHOD_TLS_SERVER) === true) {
                    // Only reached if the client accepted the certificate.
                    file_put_contents($requestSeen, (string) fread($connection, 8192));
                }
            }
            posix_kill(getmypid(), SIGKILL);
        }
        fclose($server);

        try {
            $client = new GuzzleChurchToolsClient("https://127.0.0.1:$port/api", Credential::loginToken(self::SERVICE_TOKEN), 5.0);
            $client->getCategories(7);
            self::fail('A self-signed certificate must not be accepted.');
        } catch (UnavailableException $e) {
            self::assertStringContainsString('cURL error 60', $e->getMessage(), 'cURL 60: the peer certificate can\'t be verified.');
        } finally {
            pcntl_waitpid($pid, $status);
            $seen = (string) file_get_contents($requestSeen);
            @unlink($pem);
            @unlink($requestSeen);
        }
        self::assertStringNotContainsString(self::SERVICE_TOKEN, $seen, 'The token never reached the server.');
        self::assertSame('', $seen);
    }

    public function testCredentialsNeverRevealTheirSecret(): void
    {
        $credential = Credential::bearerToken(self::USER_TOKEN);

        self::assertStringNotContainsString(self::USER_TOKEN, (string) $credential);
        self::assertStringNotContainsString(self::USER_TOKEN, print_r($credential, true));
        self::assertStringNotContainsString(self::USER_TOKEN, var_export($credential, true));
        self::assertStringNotContainsString(self::USER_TOKEN, print_r((array) $credential, true));
        self::assertStringNotContainsString(self::USER_TOKEN, json_encode(get_object_vars($credential), JSON_THROW_ON_ERROR));
        ob_start();
        var_dump($credential);
        self::assertStringNotContainsString(self::USER_TOKEN, (string) ob_get_clean());
        self::assertSame('Bearer ' . self::USER_TOKEN, $credential->authorizationHeader());

        $this->expectException(\LogicException::class);
        serialize($credential);
    }

    /**
     * @return iterable<string, array{string}>
     */
    public static function invalidTokens(): iterable
    {
        yield 'empty' => [''];
        yield 'space' => ['abc def'];
        yield 'newline (header injection)' => ["abc\r\nX-Evil: 1"];
    }

    #[DataProvider('invalidTokens')]
    public function testCredentialsRejectEmptyTokensAndWhitespace(string $token): void
    {
        $this->expectException(\InvalidArgumentException::class);
        Credential::loginToken($token);
    }

    // ---------------------------------------------------------------- login

    public function testSuccessfulLoginReturnsPersonAndStatus(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => ['personId' => 5, 'status' => 'success', 'message' => 'ok', 'location' => null]]);

        $result = $client->verifyLogin('jdoe', self::PASSWORD);

        self::assertEquals(new LoginResult(5, LoginResult::STATUS_SUCCESS), $result);
        self::assertTrue($result?->isComplete());
    }

    public function testPendingSecondFactorIsReportedNotHidden(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => ['personId' => 5, 'status' => 'totp', 'message' => 'TOTP needed', 'location' => '?q=twofactor']]);

        $result = $client->verifyLogin('jdoe', self::PASSWORD);

        self::assertSame(LoginResult::STATUS_TOTP, $result?->status);
        self::assertFalse($result->isComplete());
    }

    /**
     * @return iterable<string, array{int}>
     */
    public static function rejectedLoginStatuses(): iterable
    {
        yield '400' => [400];
        yield '401' => [401];
        yield '403' => [403];
    }

    #[DataProvider('rejectedLoginStatuses')]
    public function testRejectedCredentialsGiveNull(int $status): void
    {
        $client = $this->client();
        $this->respond($status, ['message' => 'Wrong credentials']);

        self::assertNull($client->verifyLogin('jdoe', self::PASSWORD));
    }

    /**
     * @return iterable<string, array{int, class-string<ChurchToolsException>}>
     */
    public static function failedLoginCalls(): iterable
    {
        yield 'server error' => [500, UnavailableException::class];
        yield 'rate limited' => [429, RateLimitedException::class];
    }

    /**
     * @param class-string<ChurchToolsException> $expected
     */
    #[DataProvider('failedLoginCalls')]
    public function testLoginFailuresAreNeverAWrongPassword(int $status, string $expected): void
    {
        $client = $this->client();
        $this->respond($status, '');

        $this->expectException($expected);
        $client->verifyLogin('jdoe', self::PASSWORD);
    }

    /**
     * @return iterable<string, array{array<string, mixed>}>
     */
    public static function malformedLoginResults(): iterable
    {
        yield 'no person ID' => [['data' => ['status' => 'success']]];
        yield 'person ID as a string' => [['data' => ['personId' => '5', 'status' => 'success']]];
        yield 'person ID 0' => [['data' => ['personId' => 0, 'status' => 'success']]];
        yield 'anonymous person' => [['data' => ['personId' => -1, 'status' => 'success']]];
        yield 'no status' => [['data' => ['personId' => 5]]];
    }

    /**
     * @param array<string, mixed> $body
     */
    #[DataProvider('malformedLoginResults')]
    public function testMalformedLoginResultsAreInvalid(array $body): void
    {
        $client = $this->client();
        $this->respond(200, $body);

        $this->expectException(InvalidResponseException::class);
        $client->verifyLogin('jdoe', self::PASSWORD);
    }

    // ---------------------------------------------------------------- CC-07, CC-08, CC-09, CC-15 transport

    public function testTransportOptionsAreSafe(): void
    {
        $options = GuzzleChurchToolsClient::guzzleOptions('https://example.church.tools/api', 3.5);

        self::assertTrue($options[RequestOptions::VERIFY]);
        self::assertFalse($options[RequestOptions::ALLOW_REDIRECTS]);
        self::assertFalse($options[RequestOptions::COOKIES]);
        self::assertSame(3.5, $options[RequestOptions::TIMEOUT]);
        self::assertSame(3.5, $options[RequestOptions::CONNECT_TIMEOUT]);
    }

    public function testGuzzleOptionsUseTheGivenTimeout(): void
    {
        $given = GuzzleChurchToolsClient::guzzleOptions('https://x.example/api', 12.0);
        self::assertSame(12.0, $given[RequestOptions::TIMEOUT]);
        self::assertSame(12.0, $given[RequestOptions::CONNECT_TIMEOUT]);

        $default = GuzzleChurchToolsClient::guzzleOptions('https://x.example/api');
        self::assertSame(5.0, $default[RequestOptions::TIMEOUT]);
        self::assertSame(5.0, $default[RequestOptions::CONNECT_TIMEOUT]);
    }

    public function testTimeoutReachesTheRequest(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => []]);

        $client->getCategories(7);

        self::assertSame(5.0, $this->history[0]['options'][RequestOptions::TIMEOUT]);
    }

    public function testCookiesAreNeitherStoredNorSent(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => []], ['Set-Cookie' => 'ChurchToolsV2=abc; Path=/']);
        $this->respond(200, ['data' => []]);

        $client->getCategories(7);
        $client->getCategories(7);

        self::assertFalse($this->history[1]['request']->hasHeader('Cookie'));
    }

    /**
     * @return iterable<string, array{int}>
     */
    public static function noRetryStatuses(): iterable
    {
        yield '429' => [429];
        yield '500' => [500];
        yield '302' => [302];
    }

    #[DataProvider('noRetryStatuses')]
    public function testThereIsExactlyOneRequestAndNoRetry(int $status): void
    {
        $client = $this->client();
        $this->respond($status, '', $status === 302 ? ['Location' => 'https://evil.example/'] : []);
        $this->respond(200, ['data' => []]);

        try {
            $client->getCategories(7);
            self::fail('Expected an exception.');
        } catch (ChurchToolsException) {
            self::assertCount(1, $this->history);
        }
    }

    // ---------------------------------------------------------------- SU-07 pinned outgoing calls

    private static function pin(string $origin = 'https://example.church.tools', string $ip = '93.184.216.34'): InstanceAddress
    {
        return InstanceAddress::fromOrigin($origin, static fn(): array => [$ip]);
    }

    public function testPinnedOptionsResolveToTheCheckedIp(): void
    {
        $pin = self::pin();
        $options = GuzzleChurchToolsClient::guzzleOptions($pin->apiUrl(), pin: $pin);

        self::assertSame(['example.church.tools:443:93.184.216.34'], $options['curl'][CURLOPT_RESOLVE]);
    }

    public function testPinnedOptionsUseTheOriginsPortAndBracketIpv6(): void
    {
        $pin = self::pin('https://x.church.tools:8443', '2606:2800:220:1:248:1893:25c8:1946');
        $options = GuzzleChurchToolsClient::guzzleOptions($pin->apiUrl(), pin: $pin);

        self::assertSame(['x.church.tools:8443:[2606:2800:220:1:248:1893:25c8:1946]'], $options['curl'][CURLOPT_RESOLVE]);
    }

    public function testPinnedOptionsAbortAboveOneMebibyte(): void
    {
        $pin = self::pin();
        $options = GuzzleChurchToolsClient::guzzleOptions($pin->apiUrl(), pin: $pin);
        $progress = $options[RequestOptions::PROGRESS];

        self::assertSame(1048576, GuzzleChurchToolsClient::MAX_PINNED_RESPONSE_BYTES);
        $progress(0, 1048576); // exactly at the limit is fine
        $this->expectException(InvalidResponseException::class);
        $progress(0, 1048577);
    }

    public function testPinnedOptionsKeepTheSafeDefaults(): void
    {
        $pin = self::pin();
        $options = GuzzleChurchToolsClient::guzzleOptions($pin->apiUrl(), pin: $pin);

        self::assertFalse($options[RequestOptions::ALLOW_REDIRECTS]);
        self::assertTrue($options[RequestOptions::VERIFY]);
        self::assertSame(5.0, $options[RequestOptions::TIMEOUT]);
        self::assertSame(5.0, $options[RequestOptions::CONNECT_TIMEOUT]);
    }

    public function testPinnedOptionsDoNotDecodeContent(): void
    {
        $pin = self::pin();
        $options = GuzzleChurchToolsClient::guzzleOptions($pin->apiUrl(), pin: $pin);

        // The 1 MiB limit counts wire bytes, so a compressed body must never be expanded.
        self::assertArrayHasKey(RequestOptions::DECODE_CONTENT, $options);
        self::assertFalse($options[RequestOptions::DECODE_CONTENT]);
    }

    public function testOptionsWithoutPinAreUnchanged(): void
    {
        $options = GuzzleChurchToolsClient::guzzleOptions('https://example.church.tools/api');

        self::assertSame([
            'base_uri' => 'https://example.church.tools/api/',
            RequestOptions::TIMEOUT => 5.0,
            RequestOptions::CONNECT_TIMEOUT => 5.0,
            RequestOptions::VERIFY => true,
            RequestOptions::ALLOW_REDIRECTS => false,
            RequestOptions::COOKIES => false,
            RequestOptions::HTTP_ERRORS => false,
        ], $options);
    }

    public function testPinnedOptionsBypassAnyProxy(): void
    {
        $pin = self::pin();
        $options = GuzzleChurchToolsClient::guzzleOptions($pin->apiUrl(), pin: $pin);

        // https_proxy in the host environment would make libcurl connect to the proxy, and CURLOPT_RESOLVE pins nothing.
        self::assertSame('', $options[RequestOptions::PROXY]);
        self::assertSame('*', $options['curl'][CURLOPT_NOPROXY]);
    }

    public function testOptionsWithoutPinLeaveTheProxyToTheEnvironment(): void
    {
        $options = GuzzleChurchToolsClient::guzzleOptions('https://example.church.tools/api');

        self::assertArrayNotHasKey(RequestOptions::PROXY, $options);
        self::assertArrayNotHasKey('curl', $options);
    }

    public function testThePinIsPassedToTheDefaultClient(): void
    {
        $pin = self::pin();
        $client = new GuzzleChurchToolsClient($pin->apiUrl(), Credential::loginToken(self::SERVICE_TOKEN), pin: $pin);

        PinnedClientAssertions::assertPinned((new \ReflectionProperty(GuzzleChurchToolsClient::class, 'http'))->getValue($client), $pin);
    }

    public function testRedirectIsNotFollowed(): void
    {
        $client = $this->client();
        $this->respond(302, '', ['Location' => 'https://evil.example/steal']);
        $this->respond(200, ['data' => []]);

        try {
            $client->getCategories(7);
            self::fail('Expected an exception.');
        } catch (InvalidResponseException) {
            self::assertCount(1, $this->history);
        }
    }

    // ---------------------------------------------------------------- CC-16 Retry-After

    // ---------------------------------------------------------------- CC-17 personStatus, CC-18 batch

    public function testPersonStatusIsGoneOn404(): void
    {
        $client = $this->client();
        // The shape measured on the test instance (spec 5.6.11).
        $this->respond(404, [
            'message' => 'Person [7] not found.',
            'translatedMessage' => 'Person [7] nicht gefunden.',
            'messageKey' => 'error.notfound',
            'args' => ['model' => 'Person', 'id' => '7'],
            'errors' => [],
        ], ['Content-Type' => 'application/json; charset=utf-8']);

        self::assertSame(PersonStatus::Gone, $client->personStatus(7));
        self::assertSame('https://example.church.tools/api/persons/7', (string) $this->lastRequest()->getUri());
        self::assertSame('Login ' . self::SERVICE_TOKEN, $this->lastRequest()->getHeaderLine('Authorization'));
    }

    /**
     * CC-20: only ChurchTools' own JSON error for this person is "gone"; anything else on 404 fails closed.
     *
     * @return iterable<string, array{string, array<string, string>}>
     */
    public static function foreign404(): iterable
    {
        $json = ['Content-Type' => 'application/json'];
        yield 'HTML page' => ['<html><body><h1>404 Not Found</h1></body></html>', ['Content-Type' => 'text/html']];
        yield 'maintenance page with a JSON-looking body' => ['{"message":"Person [7] not found."}', ['Content-Type' => 'text/html']];
        yield 'no content type' => ['{"message":"Person [7] not found."}', ['Content-Type' => '']];
        yield 'another ID' => ['{"message":"Person [8] not found."}', $json];
        yield 'an ID that only starts the same' => ['{"message":"Person [70] not found."}', $json];
        yield 'another model' => ['{"message":"Group [7] not found."}', $json];
        yield 'without message' => ['{"messageKey":"error.notfound"}', $json];
        yield 'message not a string' => ['{"message":["Person [7] not found."]}', $json];
        yield 'empty body' => ['', $json];
        yield 'a JSON list' => ['["Person [7] not found."]', $json];
        yield 'broken JSON' => ['{"message":"Person [7] not found."', $json];
    }

    /**
     * @param array<string, string> $headers
     */
    #[DataProvider('foreign404')]
    public function testPersonStatusOnAForeign404IsInvalidNeverGone(string $body, array $headers): void
    {
        $client = $this->client();
        $this->mock->append(new Response(404, $headers, $body));

        $this->expectException(InvalidResponseException::class);
        $client->personStatus(7);
    }

    /**
     * CC-21
     *
     * @return iterable<string, array{array<string, mixed>}>
     */
    public static function personDataOfAnotherId(): iterable
    {
        yield 'another ID' => [['id' => 8, 'isArchived' => false]];
        yield 'id missing' => [['isArchived' => false]];
        yield 'id as a string' => [['id' => '7', 'isArchived' => false]];
    }

    /**
     * @param array<string, mixed> $data
     */
    #[DataProvider('personDataOfAnotherId')]
    public function testPersonStatusOfAnotherPersonIsInvalid(array $data): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => $data]);

        $this->expectException(InvalidResponseException::class);
        $client->personStatus(7);
    }

    public function testPersonStatusFollowsIsArchived(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => ['id' => 7, 'isArchived' => true]]);
        $this->respond(200, ['data' => ['id' => 7, 'isArchived' => false]]);

        self::assertSame(PersonStatus::Archived, $client->personStatus(7));
        self::assertSame(PersonStatus::Active, $client->personStatus(7));
    }

    /**
     * @return iterable<string, array{array<string, mixed>}>
     */
    public static function badPersonData(): iterable
    {
        yield 'isArchived missing' => [['id' => 7]];
        yield 'isArchived as a string' => [['id' => 7, 'isArchived' => 'false']];
        yield 'isArchived as an int' => [['id' => 7, 'isArchived' => 0]];
    }

    /**
     * @param array<string, mixed> $data
     */
    #[DataProvider('badPersonData')]
    public function testPersonStatusWithoutABooleanIsArchivedIsInvalid(array $data): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => $data]);

        $this->expectException(InvalidResponseException::class);
        $client->personStatus(7);
    }

    public function testPersonStatus403IsAServiceCredentialProblemNeverGone(): void
    {
        $client = $this->client();
        $this->respond(403, ['message' => 'Forbidden to see Person[7]']);

        $this->expectException(ServiceCredentialRejectedException::class);
        $client->personStatus(7);
    }

    public function testBatchSendsTheIdsAndALimitInTheQueryString(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [['id' => 7, 'isArchived' => false], ['id' => 8, 'isArchived' => false]], 'meta' => ['pagination' => ['total' => 2]]]);

        self::assertSame([7, 8], $client->activePersonIds([7, 8]));

        $uri = $this->lastRequest()->getUri();
        self::assertSame('/api/persons', $uri->getPath());
        self::assertSame('ids[]=7&ids[]=8&limit=2', urldecode($uri->getQuery()));
        self::assertSame('Login ' . self::SERVICE_TOKEN, $this->lastRequest()->getHeaderLine('Authorization'));
    }

    public function testBatchOfNothingMakesNoCall(): void
    {
        $client = $this->client();

        self::assertSame([], $client->activePersonIds([]));
        self::assertSame([], $this->history);
    }

    public function testBatchOfMoreThanTheMaximumIsRejected(): void
    {
        $client = $this->client();

        $this->expectException(\InvalidArgumentException::class);
        $client->activePersonIds(range(1, ChurchToolsClient::MAX_BATCH + 1));
    }

    public function testBatchOfExactlyTheMaximumIsSent(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [], 'meta' => ['pagination' => ['total' => 0]]]);

        self::assertSame([], $client->activePersonIds(range(1, ChurchToolsClient::MAX_BATCH)));
        self::assertStringEndsWith('&limit=100', urldecode($this->lastRequest()->getUri()->getQuery()));
    }

    public function testBatchLeavesOutArchivedPersons(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [['id' => 7, 'isArchived' => false], ['id' => 8, 'isArchived' => true]], 'meta' => ['pagination' => ['total' => 2]]]);

        self::assertSame([7], $client->activePersonIds([7, 8]));
    }

    public function testBatchLeavesOutPersonsWithoutTheArchivedFlag(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [['id' => 7], ['id' => 8, 'isArchived' => 'false']], 'meta' => ['pagination' => ['total' => 2]]]);

        self::assertSame([], $client->activePersonIds([7, 8]));
    }

    public function testMissingPersonsAreSimplyNotReturned(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [['id' => 8, 'isArchived' => false]], 'meta' => ['pagination' => ['total' => 1]]]);

        self::assertSame([8], $client->activePersonIds([7, 8]));
    }

    public function testTruncatedBatchIsInvalid(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [['id' => 7, 'isArchived' => false], ['id' => 8, 'isArchived' => false]], 'meta' => ['pagination' => ['total' => 3]]]);

        $this->expectException(InvalidResponseException::class);
        $client->activePersonIds([7, 8, 9]);
    }

    public function testBatchWithoutPaginationTotalIsInvalid(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [['id' => 7, 'isArchived' => false]]]);

        $this->expectException(InvalidResponseException::class);
        $client->activePersonIds([7]);
    }

    public function testUnaskedIdInBatchIsInvalid(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => [['id' => 99, 'isArchived' => false]], 'meta' => ['pagination' => ['total' => 1]]]);

        $this->expectException(InvalidResponseException::class);
        $client->activePersonIds([7]);
    }

    public function testBatch403IsAServiceCredentialProblem(): void
    {
        $client = $this->client();
        $this->respond(403);

        $this->expectException(ServiceCredentialRejectedException::class);
        $client->activePersonIds([7]);
    }

    public function testDepartmentIdsAreReadFromTheMasterdata(): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => ['departments' => [['id' => 1, 'name' => 'A'], ['id' => 4, 'name' => 'B']]]]);

        self::assertSame([1, 4], $client->personDepartmentIds());
        self::assertSame('https://example.church.tools/api/person/masterdata', (string) $this->lastRequest()->getUri());
    }

    /**
     * @return iterable<string, array{mixed}>
     */
    public static function badDepartments(): iterable
    {
        yield 'no departments' => [['groups' => []]];
        yield 'not a list' => [['departments' => ['a' => ['id' => 1]]]];
        yield 'id as a string' => [['departments' => [['id' => '1']]]];
        yield 'entry without id' => [['departments' => [['name' => 'A']]]];
    }

    #[DataProvider('badDepartments')]
    public function testDepartmentsWithoutIntegerIdsAreInvalid(mixed $data): void
    {
        $client = $this->client();
        $this->respond(200, ['data' => $data]);

        $this->expectException(InvalidResponseException::class);
        $client->personDepartmentIds();
    }

    /**
     * @return iterable<string, array{string|null, int}>
     */
    public static function retryAfterValues(): iterable
    {
        yield 'seconds above the minimum' => ['120', 120];
        yield 'seconds below the minimum' => ['5', 60];
        yield 'zero' => ['0', 60];
        yield 'HTTP date 300 s ahead' => [gmdate('D, d M Y H:i:s', self::NOW + 300) . ' GMT', 300];
        yield 'HTTP date in the past' => [gmdate('D, d M Y H:i:s', self::NOW - 300) . ' GMT', 60];
        // Only the IMF-fixdate's literal "GMT" is accepted; any other zone, even an equal one, or trailing data is not.
        yield 'HTTP date with zone +0000' => [gmdate('D, d M Y H:i:s', self::NOW + 300) . ' +0000', 60];
        yield 'HTTP date with zone UTC' => [gmdate('D, d M Y H:i:s', self::NOW + 300) . ' UTC', 60];
        yield 'HTTP date with zone PST' => [gmdate('D, d M Y H:i:s', self::NOW + 300) . ' PST', 60];
        yield 'HTTP date with trailing data' => [gmdate('D, d M Y H:i:s', self::NOW + 300) . ' GMT x', 60];
        yield 'missing' => [null, 60];
        yield 'garbage' => ['soon', 60];
        yield 'negative' => ['-30', 60];
        yield 'several values' => ['120, 30', 60];
    }

    #[DataProvider('retryAfterValues')]
    public function testRetryAfterIsParsedAndNeverBelowTheMinimum(?string $header, int $expected): void
    {
        $client = $this->client();
        $this->mock->append(new Response(429, $header === null ? [] : ['Retry-After' => $header], ''));

        try {
            $client->getCategories(7);
            self::fail('Expected an exception.');
        } catch (RateLimitedException $e) {
            self::assertSame($expected, $e->retryAfterSeconds);
        }
    }

    public function testAnHttpDateIsReadAsGmtWhateverPhpsDefaultTimeZone(): void
    {
        $default = date_default_timezone_get();
        date_default_timezone_set('Pacific/Auckland');
        try {
            $header = gmdate('D, d M Y H:i:s', self::NOW + 300) . ' GMT';
            self::assertSame(300, GuzzleChurchToolsClient::retryAfterSecondsAt($header, self::NOW));
        } finally {
            date_default_timezone_set($default);
        }
    }

    // ---------------------------------------------------------------- CC-22, CC-23 real cURL transport

    /** Body bytes the local server offers in CC-22, far above the 1 MiB limit and any socket buffers in between. */
    private const LARGE_FILL = 64 * 1048576;

    private const PROXY_VARIABLES = ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy'];

    /**
     * CC-22: over the real cURL transport the pinned client gives up above 1 MiB with its own error, and closes the
     * connection long before the server could send the whole body.
     */
    public function testThePinnedClientAbortsALargeBodyOnTheWire(): void
    {
        $server = self::startPinnedServer('200 OK', ['Content-Type' => 'application/json'], '{"data":[],"pad":"', self::LARGE_FILL, '"}');
        try {
            self::pinnedClient($server['pin'])->getCategories(7);
            self::fail('A body above 1 MiB must not be accepted.');
        } catch (ChurchToolsException $e) {
            self::assertInstanceOf(InvalidResponseException::class, $e, $e->getMessage());
            self::assertStringContainsString('more than 1 MiB', $e->getMessage());
        } finally {
            $seen = self::stopServer($server);
        }

        self::assertStringStartsWith('GET /api/custommodules/7/customdatacategories HTTP/1.1', $seen['request'], 'The request went through the pin.');
        self::assertNotNull($seen['sent'], 'The server recorded what it sent.');
        self::assertGreaterThan(GuzzleChurchToolsClient::MAX_PINNED_RESPONSE_BYTES, $seen['sent']);
        self::assertLessThan(intdiv(self::LARGE_FILL, 2), $seen['sent'], 'The client closed the connection early.');
    }

    /**
     * CC-22: a proxy from the environment is never used by the pinned client; the request reaches the pinned IP.
     */
    public function testThePinnedClientIgnoresAProxyFromTheEnvironment(): void
    {
        $saved = self::setProxyEnvironment('http://127.0.0.1:9');
        $server = self::startPinnedServer('200 OK', ['Content-Type' => 'application/json'], '{"data":[]}');
        try {
            self::assertSame([], self::pinnedClient($server['pin'])->getCategories(7));
        } finally {
            $seen = self::stopServer($server);
            self::restoreEnvironment($saved);
        }

        self::assertStringStartsWith('GET /api/custommodules/7/customdatacategories HTTP/1.1', $seen['request']);
        self::assertStringContainsString("\r\nHost: pinned.invalid:{$server['pin']->port}\r\n", $seen['request']);
    }

    /**
     * CC-23: `Retry-After` is read from the response headers on the wire.
     */
    public function testRetryAfterIsReadFromTheWire(): void
    {
        $server = self::startPinnedServer('429 Too Many Requests', ['Retry-After' => '120']);
        try {
            self::pinnedClient($server['pin'])->getCategories(7);
            self::fail('Expected a RateLimitedException.');
        } catch (RateLimitedException $e) {
            self::assertSame(120, $e->retryAfterSeconds);
        } finally {
            self::stopServer($server);
        }
    }

    /**
     * CC-23: ChurchTools' JSON 404 for a person, with its content type read from the wire, is `Gone`.
     */
    public function testAPersonNotFoundFromTheWireIsGone(): void
    {
        $body = '{"message":"Person [7] not found.","translatedMessage":"Person [7] nicht gefunden.","messageKey":"error.notfound","args":{"model":"Person","id":"7"},"errors":[]}';
        $server = self::startPinnedServer('404 Not Found', ['Content-Type' => 'application/json'], $body);
        try {
            self::assertSame(PersonStatus::Gone, self::pinnedClient($server['pin'])->personStatus(7));
        } finally {
            $seen = self::stopServer($server);
        }

        self::assertStringStartsWith('GET /api/persons/7 HTTP/1.1', $seen['request']);
    }

    private static function pinnedClient(InstanceAddress $pin): GuzzleChurchToolsClient
    {
        return new GuzzleChurchToolsClient($pin->apiUrl(), Credential::loginToken(self::SERVICE_TOKEN), 5.0, pin: $pin);
    }

    /**
     * A one-shot HTTP server in a child process. It is reachable only through the pin: the pinned host name is made up,
     * and `CURLOPT_RESOLVE` maps it to the server's port on 127.0.0.1. It records the request, then sends the answer;
     * the body is `$bodyStart`, `$fill` bytes of `x`, `$bodyEnd`. It counts the body bytes it got out before the client
     * went away.
     *
     * @param array<string, string> $headers
     * @return array{pid: int, pin: InstanceAddress, dir: string}
     */
    private static function startPinnedServer(string $status, array $headers, string $bodyStart = '', int $fill = 0, string $bodyEnd = ''): array
    {
        if (!function_exists('pcntl_fork') || !function_exists('posix_kill')) {
            self::markTestSkipped('pcntl and posix are needed for the local HTTP server.');
        }
        $server = stream_socket_server('tcp://127.0.0.1:0', $errno, $error);
        self::assertNotFalse($server, $error);
        $port = (int) substr((string) strrchr((string) stream_socket_get_name($server, false), ':'), 1);
        $dir = sys_get_temp_dir() . '/ctps-wire-' . bin2hex(random_bytes(6));
        self::assertTrue(mkdir($dir, 0o700));

        $head = "HTTP/1.1 $status\r\n";
        foreach ($headers + ['Content-Length' => (string) (strlen($bodyStart) + $fill + strlen($bodyEnd)), 'Connection' => 'close'] as $name => $value) {
            $head .= "$name: $value\r\n";
        }

        $pid = pcntl_fork();
        self::assertNotSame(-1, $pid);
        if ($pid === 0) {
            pcntl_signal(SIGPIPE, SIG_IGN);
            $connection = @stream_socket_accept($server, 5);
            if ($connection !== false) {
                stream_set_timeout($connection, 5);
                $request = '';
                while (!str_contains($request, "\r\n\r\n")) {
                    $chunk = fread($connection, 8192);
                    if ($chunk === false || $chunk === '') {
                        break;
                    }
                    $request .= $chunk;
                }
                file_put_contents("$dir/request", $request);

                $sent = 0;
                $parts = static function () use ($bodyStart, $fill, $bodyEnd): \Generator {
                    yield $bodyStart;
                    $block = str_repeat('x', 65536);
                    for ($left = $fill; $left > 0; $left -= strlen($block)) {
                        yield $left >= strlen($block) ? $block : substr($block, 0, $left);
                    }
                    yield $bodyEnd;
                };
                if (self::writeAll($connection, $head . "\r\n") !== null) {
                    foreach ($parts() as $part) {
                        $written = self::writeAll($connection, $part);
                        $sent += $written ?? 0;
                        if ($written === null) {
                            break;
                        }
                    }
                }
                file_put_contents("$dir/sent", (string) $sent);
            }
            posix_kill((int) getmypid(), SIGKILL);
        }
        fclose($server);

        return ['pid' => $pid, 'pin' => new InstanceAddress("http://pinned.invalid:$port", 'pinned.invalid', $port, '127.0.0.1'), 'dir' => $dir];
    }

    /**
     * Writes all of `$data`; the bytes written, or null once the peer is gone (then some may have gone out).
     *
     * @param resource $connection
     */
    private static function writeAll($connection, string $data): ?int
    {
        for ($done = 0; $done < strlen($data); $done += $written) {
            $written = @fwrite($connection, substr($data, $done));
            if ($written === false || $written === 0) {
                return null;
            }
        }

        return $done;
    }

    /**
     * Waits briefly for the server to finish, kills it if it doesn't, and returns what it recorded.
     *
     * @param array{pid: int, pin: InstanceAddress, dir: string} $server
     * @return array{request: string, sent: int|null}
     */
    private static function stopServer(array $server): array
    {
        $deadline = microtime(true) + 5;
        $reaped = pcntl_waitpid($server['pid'], $status, WNOHANG);
        while ($reaped === 0 && microtime(true) < $deadline) {
            usleep(2000);
            $reaped = pcntl_waitpid($server['pid'], $status, WNOHANG);
        }
        if ($reaped === 0) {
            posix_kill($server['pid'], SIGKILL);
            pcntl_waitpid($server['pid'], $status);
        }

        $request = @file_get_contents($server['dir'] . '/request');
        $sent = @file_get_contents($server['dir'] . '/sent');
        @unlink($server['dir'] . '/request');
        @unlink($server['dir'] . '/sent');
        @rmdir($server['dir']);

        return ['request' => is_string($request) ? $request : '', 'sent' => is_string($sent) ? (int) $sent : null];
    }

    /**
     * Points every proxy variable, as Guzzle and libcurl read them, at `$proxy` and clears `NO_PROXY`.
     *
     * @return array<string, array{env: string|false, server: mixed, envArray: mixed}>
     */
    private static function setProxyEnvironment(string $proxy): array
    {
        $saved = [];
        foreach (self::PROXY_VARIABLES as $name) {
            $saved[$name] = ['env' => getenv($name), 'server' => $_SERVER[$name] ?? null, 'envArray' => $_ENV[$name] ?? null];
            if (str_contains(strtolower($name), 'no_proxy')) {
                putenv($name);
                unset($_SERVER[$name], $_ENV[$name]);
            } else {
                putenv("$name=$proxy");
                $_SERVER[$name] = $_ENV[$name] = $proxy;
            }
        }

        return $saved;
    }

    /**
     * @param array<string, array{env: string|false, server: mixed, envArray: mixed}> $saved
     */
    private static function restoreEnvironment(array $saved): void
    {
        foreach ($saved as $name => $values) {
            putenv($values['env'] === false ? $name : "$name={$values['env']}");
            if ($values['server'] === null) {
                unset($_SERVER[$name]);
            } else {
                $_SERVER[$name] = $values['server'];
            }
            if ($values['envArray'] === null) {
                unset($_ENV[$name]);
            } else {
                $_ENV[$name] = $values['envArray'];
            }
        }
    }
}
