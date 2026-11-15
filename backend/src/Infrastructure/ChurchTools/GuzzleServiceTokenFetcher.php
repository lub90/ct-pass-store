<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\ChurchTools;

use CtPassStore\Infrastructure\ChurchTools\Exception\InvalidResponseException;
use CtPassStore\Infrastructure\ChurchTools\Exception\RateLimitedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\ServiceLoginRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\UnavailableException;
use CtPassStore\Infrastructure\Setup\InstanceAddress;
use GuzzleHttp\Client;
use GuzzleHttp\ClientInterface;
use GuzzleHttp\Cookie\CookieJar;
use GuzzleHttp\Exception\GuzzleException;
use GuzzleHttp\RequestOptions;
use Psr\Http\Message\ResponseInterface;

/**
 * Fetches the service user's login token over the pinned connection to the checked instance address.
 *
 * Every fetch has its own cookie jar: the session of the login lives only for these two calls and is never shared.
 */
final class GuzzleServiceTokenFetcher implements ServiceTokenFetcher
{
    private readonly ClientInterface $http;

    public function __construct(InstanceAddress $address, ?ClientInterface $http = null)
    {
        $this->http = $http ?? new Client(GuzzleChurchToolsClient::guzzleOptions($address->apiUrl(), pin: $address));
    }

    public function fetch(string $login, #[\SensitiveParameter] string $password): FetchedToken
    {
        $options = [
            RequestOptions::COOKIES => new CookieJar(),
            RequestOptions::HEADERS => ['Accept' => 'application/json'],
        ];

        $response = $this->request('POST', 'login', $options, ['username' => $login, 'password' => $password]);
        $status = $response->getStatusCode();
        if (in_array($status, [400, 401, 403], true)) {
            throw new ServiceLoginRejectedException('ChurchTools rejected the service user\'s login name or password.');
        }
        $this->expectOk($response, 'POST login');

        $data = $this->data($response, 'POST login');
        $personId = $data['personId'] ?? null;
        $loginStatus = $data['status'] ?? null;
        if (!is_int($personId) || $personId < 1 || !is_string($loginStatus)) {
            throw new InvalidResponseException('POST login: unexpected response shape.');
        }
        if ($loginStatus === LoginResult::STATUS_TOTP || $loginStatus === LoginResult::STATUS_TWO_FACTOR_SETUP) {
            throw new ServiceLoginRejectedException(
                'ChurchTools asks the service user for a second factor. Turn off two-factor login for this person.',
            );
        }
        if ($loginStatus !== LoginResult::STATUS_SUCCESS) {
            throw new InvalidResponseException('POST login: unexpected login status.');
        }

        $what = 'GET persons/{id}/logintoken';
        $response = $this->request('GET', 'persons/' . $personId . '/logintoken', $options);
        $this->expectOk($response, $what);
        $token = $this->decode($response, $what)['data'] ?? null;
        if (!is_string($token) || $token === '' || preg_match('/\s/', $token) === 1) {
            throw new InvalidResponseException($what . ': data is missing or not a usable token.');
        }

        return new FetchedToken($personId, $token);
    }

    /**
     * @param array<string, mixed> $options
     * @param array<string, string>|null $json the body; it holds the password, so it stays out of stack traces
     */
    private function request(
        string $method,
        string $path,
        array $options,
        #[\SensitiveParameter]
        ?array $json = null,
    ): ResponseInterface {
        // A separate variable: a trace shows the current value of a parameter, so $options must stay free of the body.
        $send = $json === null ? $options : $options + [RequestOptions::JSON => $json];
        try {
            return $this->http->request($method, $path, $send);
        } catch (GuzzleException $e) {
            // Guzzle's messages may contain the request body; only the class name is passed on.
            throw new UnavailableException(sprintf(
                '%s %s: ChurchTools is unreachable (%s).',
                $method,
                str_contains($path, 'logintoken') ? 'persons/{id}/logintoken' : $path,
                (new \ReflectionClass($e))->getShortName(),
            ));
        }
    }

    private function expectOk(ResponseInterface $response, string $what): void
    {
        $status = $response->getStatusCode();
        if ($status >= 200 && $status < 300) {
            return;
        }
        $message = sprintf('%s: ChurchTools answered %d.', $what, $status);
        if ($status === 429) {
            throw new RateLimitedException(
                $message,
                GuzzleChurchToolsClient::retryAfterSecondsAt($response->getHeaderLine('Retry-After'), time()),
            );
        }
        throw $status >= 500 ? new UnavailableException($message) : new InvalidResponseException($message);
    }

    /**
     * @return array<string, mixed>
     */
    private function data(ResponseInterface $response, string $what): array
    {
        $data = $this->decode($response, $what)['data'] ?? null;
        if (!is_array($data) || ($data !== [] && array_is_list($data))) {
            throw new InvalidResponseException($what . ': expected an object in data.');
        }

        return $data;
    }

    /**
     * @return array<string, mixed>
     */
    private function decode(ResponseInterface $response, string $what): array
    {
        try {
            $body = json_decode((string) $response->getBody(), true, 64, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            throw new InvalidResponseException($what . ': the response isn\'t valid JSON.');
        }
        if (!is_array($body) || array_is_list($body) && $body !== []) {
            throw new InvalidResponseException($what . ': the response isn\'t a JSON object.');
        }

        return $body;
    }
}
