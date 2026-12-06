<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\ChurchTools;

use CtPassStore\Config\Tuning;
use CtPassStore\Infrastructure\ChurchTools\Exception\InvalidResponseException;
use CtPassStore\Infrastructure\ChurchTools\Exception\NotAuthenticatedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\NotFoundException;
use CtPassStore\Infrastructure\ChurchTools\Exception\NotPermittedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\OAuthClientRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\OAuthCodeRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\RateLimitedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\ServiceCredentialRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\UnavailableException;
use CtPassStore\Infrastructure\Setup\InstanceAddress;
use GuzzleHttp\Client;
use GuzzleHttp\ClientInterface;
use GuzzleHttp\Exception\ConnectException;
use GuzzleHttp\Exception\GuzzleException;
use GuzzleHttp\Exception\RequestException;
use GuzzleHttp\RequestOptions;
use Psr\Http\Message\ResponseInterface;

/**
 * {@see ChurchToolsClient} on top of Guzzle (spec 5.6).
 *
 * - The base URL always ends with `/` and paths never start with `/`, so `/api` is never dropped.
 * - TLS verification stays on, redirects aren't followed, no cookies are kept.
 * - Authenticated calls send `X-OnlyAuthenticated: 1`, so ChurchTools answers 401 instead of anonymous data.
 * - No retries.
 */
final class GuzzleChurchToolsClient implements ChurchToolsClient
{
    public const MIN_RETRY_AFTER_SECONDS = 60;
    /** Largest response body of a pinned (setup) call, 1 MiB. */
    public const MAX_PINNED_RESPONSE_BYTES = 1048576;

    private const GROUPS_PAGE_SIZE = 100;
    private const MAX_GROUP_PAGES = 100;
    private const MODULE_KEY_PATTERN = '/^[a-z0-9-]{1,64}\z/';

    private readonly ClientInterface $http;

    /** @var \Closure(): int */
    private readonly \Closure $now;

    /**
     * @param string $apiUrl ChurchTools API base URL, e.g. `https://example.church.tools/api`
     * @param ClientInterface|null $http only for tests; must be configured like the default client
     * @param (\Closure(): int)|null $now current Unix time, only for tests
     * @param InstanceAddress|null $pin the checked address of the setup: the connection goes to its IP, the body is limited
     * @param callable|null $handler a Guzzle handler replacing the transport of the client built here; only for tests, unused with `$http`
     */
    public function __construct(
        string $apiUrl,
        private readonly Credential $serviceUser,
        float $timeoutSeconds = Tuning::RANGES['CT_TIMEOUT_SECONDS']['default'],
        ?ClientInterface $http = null,
        ?\Closure $now = null,
        ?InstanceAddress $pin = null,
        ?callable $handler = null,
    ) {
        $this->http = $http ?? new Client(self::guzzleOptions($apiUrl, $timeoutSeconds, $pin) + ($handler === null ? [] : ['handler' => $handler]));
        $this->now = $now ?? static fn(): int => time();
    }

    /**
     * The Guzzle options this client relies on. Tests that inject their own Guzzle client use them too.
     *
     * @return array<string, mixed>
     */
    public static function guzzleOptions(
        string $apiUrl,
        float $timeoutSeconds = Tuning::RANGES['CT_TIMEOUT_SECONDS']['default'],
        ?InstanceAddress $pin = null,
    ): array {
        if (!($timeoutSeconds > 0) || !is_finite($timeoutSeconds)) {
            throw new \InvalidArgumentException('The ChurchTools timeout must be positive and finite (0 means no timeout in Guzzle).');
        }
        $options = [
            'base_uri' => rtrim($apiUrl, '/') . '/',
            RequestOptions::TIMEOUT => $timeoutSeconds,
            RequestOptions::CONNECT_TIMEOUT => $timeoutSeconds,
            RequestOptions::VERIFY => true,
            RequestOptions::ALLOW_REDIRECTS => false,
            RequestOptions::COOKIES => false,
            RequestOptions::HTTP_ERRORS => false,
        ];

        if ($pin !== null) {
            // Connect to the checked IP, whatever DNS says now. The host name stays in the URL, so TLS and SNI still
            // verify against it.
            $ip = str_contains($pin->ip, ':') ? '[' . $pin->ip . ']' : $pin->ip;
            // The limit below counts bytes on the wire, so the body must not be decompressed (no Accept-Encoding).
            $options[RequestOptions::DECODE_CONTENT] = false;
            // A proxy from the host environment (https_proxy) would make libcurl connect to the proxy and ignore the pin.
            $options[RequestOptions::PROXY] = '';
            $options['curl'] = [
                CURLOPT_RESOLVE => ["{$pin->host}:{$pin->port}:{$ip}"],
                CURLOPT_NOPROXY => '*',
            ];
            $options[RequestOptions::PROGRESS] = static function (int|float $downloadTotal = 0, int|float $downloaded = 0): void {
                if ($downloaded > self::MAX_PINNED_RESPONSE_BYTES) {
                    throw new InvalidResponseException('ChurchTools answered with more than 1 MiB.');
                }
            };
        }

        return $options;
    }

    public function exchangeAuthorizationCode(
        string $clientId,
        #[\SensitiveParameter]
        string $clientSecret,
        #[\SensitiveParameter]
        string $code,
        string $redirectUri,
        #[\SensitiveParameter]
        string $codeVerifier,
    ): string {
        // The OAuth server lives at the instance root, next to /api. The relative path keeps the rule that paths never
        // start with a slash, and resolves against the base URL `…/api/` to `…/oauth/access_token`.
        $what = 'POST oauth/access_token';
        $response = $this->request('POST', '../oauth/access_token', [
            RequestOptions::HEADERS => ['Accept' => 'application/json'],
            RequestOptions::FORM_PARAMS => [
                'grant_type' => 'authorization_code',
                'client_id' => $clientId,
                'client_secret' => $clientSecret,
                'redirect_uri' => $redirectUri,
                'code' => $code,
                'code_verifier' => $codeVerifier,
            ],
        ]);

        $status = $response->getStatusCode();
        if ($status === 400 || $status === 401) {
            // RFC 6749 5.2: the error code tells a bad client from a bad code. Only the code is put in the message.
            $error = json_decode((string) $response->getBody(), true)['error'] ?? null;
            $error = is_string($error) && preg_match('/^[a-z_]{1,40}\z/', $error) === 1 ? $error : 'unknown';
            if ($error === 'invalid_client' || ($status === 401 && $error === 'unknown')) {
                throw new OAuthClientRejectedException(sprintf('%s: ChurchTools answered %d (%s).', $what, $status, $error));
            }
            throw new OAuthCodeRejectedException(sprintf('%s: ChurchTools answered %d (%s).', $what, $status, $error));
        }
        if ($status === 404) {
            // An unknown client ID gets ChurchTools' own 404 (`error.notfound`), not an OAuth error (measured
            // 2026-11-10). A missing OAuth endpoint is just as much the admin's to fix: both are misconfigured.
            throw new OAuthClientRejectedException(sprintf('%s: ChurchTools answered 404 (unknown client ID?).', $what));
        }
        $this->throwForStatus($response, $what, null);

        $token = $this->decode($response, $what)['access_token'] ?? null;
        if (!is_string($token) || $token === '') {
            throw new InvalidResponseException($what . ': the response has no access_token.');
        }

        return $token;
    }

    public function whoami(Credential $user): WhoAmI
    {
        return WhoAmI::fromData($this->expectObject($this->data($this->send('GET', 'whoami', $user, false)), 'GET whoami'));
    }

    public function globalPermissions(Credential $user): Permissions
    {
        return new Permissions($this->expectObject($this->data($this->send('GET', 'permissions/global', $user, false)), 'GET permissions/global'));
    }

    public function activeGroupIds(Credential $user, int $personId): array
    {
        $ids = [];
        $lastPage = 1;
        for ($page = 1; $page <= $lastPage; $page++) {
            $path = sprintf('persons/%d/groups?page=%d&limit=%d', $this->positive($personId), $page, self::GROUPS_PAGE_SIZE);
            $what = 'GET persons/{id}/groups';
            $result = $this->send('GET', $path, $user, false);
            $body = $this->decode($result['response'], $what);

            foreach ($this->expectList($body['data'] ?? null, $what) as $membership) {
                $status = $membership['groupMemberStatus'] ?? null;
                if (!is_string($status)) {
                    throw new InvalidResponseException($what . ': a membership has no groupMemberStatus.');
                }
                if ($status !== 'active') {
                    continue;
                }
                $group = $membership['group'] ?? null;
                $id = is_array($group) ? GroupId::parse($group['domainIdentifier'] ?? null) : null;
                if ($id === null) {
                    throw new InvalidResponseException($what . ': an active membership has no valid group ID.');
                }
                $ids[$id] = $id;
            }

            // Without pagination info the answer is one page.
            $last = $body['meta']['pagination']['lastPage'] ?? 1;
            if (!is_int($last) || $last < 1 || $last > self::MAX_GROUP_PAGES) {
                throw new InvalidResponseException($what . ': meta.pagination.lastPage is invalid.');
            }
            $lastPage = $last;
        }

        return array_values($ids);
    }

    public function serviceUserGlobalPermissions(): Permissions
    {
        return new Permissions($this->expectObject($this->data($this->send('GET', 'permissions/global', $this->serviceUser, true)), 'GET permissions/global'));
    }

    public function verifyLogin(string $username, #[\SensitiveParameter] string $password): ?LoginResult
    {
        $response = $this->request('POST', 'login', [
            RequestOptions::HEADERS => ['Accept' => 'application/json'],
            RequestOptions::JSON => ['username' => $username, 'password' => $password],
        ]);

        $status = $response->getStatusCode();
        if (in_array($status, [400, 401, 403], true)) {
            return null;
        }
        $this->throwForStatus($response, 'POST login', null);

        $data = $this->expectObject($this->data(['response' => $response, 'what' => 'POST login']), 'POST login');
        $personId = $data['personId'] ?? null;
        $loginStatus = $data['status'] ?? null;
        if (!is_int($personId) || $personId < 1 || !is_string($loginStatus)) {
            throw new InvalidResponseException('POST login: unexpected response shape.');
        }

        return new LoginResult($personId, $loginStatus);
    }

    public function personStatus(int $personId): PersonStatus
    {
        $what = 'GET persons/{id}';
        $result = $this->send('GET', 'persons/' . $this->positive($personId), $this->serviceUser, true, returnStatuses: [404]);
        if ($result['response']->getStatusCode() === 404) {
            // Gone deletes entries for good, so only ChurchTools' own answer for this very person counts (spec 5.6.11).
            // A 404 from a proxy, a firewall or a maintenance page must never look like a deleted person.
            if (!$this->isPersonNotFound($result['response'], $personId)) {
                throw new InvalidResponseException($what . ': ChurchTools answered 404, but not with its error for this person.');
            }

            return PersonStatus::Gone;
        }

        $data = $this->expectObject($this->data($result), $what);
        if (($data['id'] ?? null) !== $personId) {
            throw new InvalidResponseException($what . ': the response is about another person.');
        }
        $isArchived = $data['isArchived'] ?? null;
        if (!is_bool($isArchived)) {
            throw new InvalidResponseException($what . ': isArchived is missing or not a boolean.');
        }

        return $isArchived ? PersonStatus::Archived : PersonStatus::Active;
    }

    public function activePersonIds(array $personIds): array
    {
        if (count($personIds) > self::MAX_BATCH) {
            throw new \InvalidArgumentException('At most ' . self::MAX_BATCH . ' person IDs per call.');
        }
        if ($personIds === []) {
            return [];
        }

        // Built by hand: Guzzle's `query` option would send `ids[0]=…`.
        $query = implode('&', array_map(fn(int $id): string => 'ids[]=' . $this->positive($id), $personIds)) . '&limit=' . count($personIds);
        $what = 'GET persons (batch)';
        $result = $this->send('GET', 'persons?' . $query, $this->serviceUser, true);
        $body = $this->decode($result['response'], $what);
        $persons = $this->expectList($body['data'] ?? null, $what);

        $total = $body['meta']['pagination']['total'] ?? null;
        if (!is_int($total) || $total !== count($persons)) {
            throw new InvalidResponseException($what . ': meta.pagination.total is missing or doesn\'t match the number of persons.');
        }

        $active = [];
        foreach ($persons as $person) {
            $id = $person['id'] ?? null;
            if (!is_int($id) || !in_array($id, $personIds, true)) {
                throw new InvalidResponseException($what . ': a returned person wasn\'t asked for.');
            }
            if (($person['isArchived'] ?? null) === false) {
                $active[] = $id;
            }
        }

        return $active;
    }

    public function personDepartmentIds(): array
    {
        $what = 'GET person/masterdata';
        $data = $this->expectObject($this->data($this->send('GET', 'person/masterdata', $this->serviceUser, true)), $what);

        $ids = [];
        foreach ($this->expectList($data['departments'] ?? null, $what) as $department) {
            $id = $department['id'] ?? null;
            if (!is_int($id)) {
                throw new InvalidResponseException($what . ': a department has no integer id.');
            }
            $ids[] = $id;
        }

        return $ids;
    }

    public function getModuleByKey(string $key): array
    {
        if (preg_match(self::MODULE_KEY_PATTERN, $key) !== 1) {
            throw new \InvalidArgumentException('Invalid module key.');
        }

        // ChurchTools answers 400 (validation.integer) instead of 404 for a key that doesn't exist: it then tries to
        // read the key as a numeric module ID. Measured on the test instance (contract test).
        return $this->expectObject($this->data($this->send('GET', 'custommodules/' . $key, $this->serviceUser, true, notFoundStatuses: [400, 404])), 'GET custommodules/{key}');
    }

    public function getCategories(int $moduleId): array
    {
        $path = sprintf('custommodules/%d/customdatacategories', $this->positive($moduleId));

        return $this->expectList($this->data($this->send('GET', $path, $this->serviceUser, true)), 'GET ' . $path);
    }

    public function getValues(int $moduleId, int $categoryId): array
    {
        $path = $this->valuesPath($moduleId, $categoryId);
        $result = $this->send('GET', $path, $this->serviceUser, true);
        $body = $this->decode($result['response'], $result['what']);
        $values = $this->expectList($body['data'] ?? null, $result['what']);

        $count = $body['meta']['count'] ?? null;
        if (!is_int($count) || $count !== count($values)) {
            throw new InvalidResponseException($result['what'] . ': meta.count is missing or doesn\'t match the number of values.');
        }

        return $values;
    }

    public function createValue(int $moduleId, int $categoryId, string $value): int
    {
        $path = $this->valuesPath($moduleId, $categoryId);
        $data = $this->expectObject($this->data($this->send('POST', $path, $this->serviceUser, true, [
            'dataCategoryId' => $categoryId,
            'value' => $value,
        ])), 'POST ' . $path);

        $id = $data['id'] ?? null;
        if (!is_int($id) || $id < 1) {
            throw new InvalidResponseException('POST ' . $path . ': the response has no valid value ID.');
        }

        return $id;
    }

    public function updateValue(int $moduleId, int $categoryId, int $valueId, string $value): void
    {
        $path = $this->valuesPath($moduleId, $categoryId) . '/' . $this->positive($valueId);
        $this->send('PUT', $path, $this->serviceUser, true, [
            'id' => $valueId,
            'dataCategoryId' => $categoryId,
            'value' => $value,
        ]);
    }

    public function deleteValue(int $moduleId, int $categoryId, int $valueId): void
    {
        $path = $this->valuesPath($moduleId, $categoryId) . '/' . $this->positive($valueId);
        $this->send('DELETE', $path, $this->serviceUser, true);
    }

    /**
     * Sends an authenticated request and throws for every non-2xx answer.
     *
     * @param array<string, mixed>|null $json
     * @param list<int> $notFoundStatuses statuses that mean "not found" for this call
     * @param list<int> $returnStatuses statuses the caller handles itself; they're returned instead of thrown
     * @return array{response: ResponseInterface, what: string}
     */
    private function send(string $method, string $path, Credential $credential, bool $isServiceUser, ?array $json = null, array $notFoundStatuses = [404], array $returnStatuses = []): array
    {
        $options = [
            RequestOptions::HEADERS => [
                'Accept' => 'application/json',
                'Authorization' => $credential->authorizationHeader(),
                'X-OnlyAuthenticated' => '1',
            ],
        ];
        if ($json !== null) {
            $options[RequestOptions::JSON] = $json;
        }

        $what = $method . ' ' . $path;
        $response = $this->request($method, $path, $options);
        if (in_array($response->getStatusCode(), $returnStatuses, true)) {
            return ['response' => $response, 'what' => $what];
        }
        if (in_array($response->getStatusCode(), $notFoundStatuses, true)) {
            throw new NotFoundException(sprintf('%s: ChurchTools answered %d.', $what, $response->getStatusCode()));
        }
        $this->throwForStatus($response, $what, $isServiceUser);

        return ['response' => $response, 'what' => $what];
    }

    /**
     * @param array<string, mixed> $options
     */
    private function request(string $method, string $path, array $options): ResponseInterface
    {
        try {
            return $this->http->request($method, $path, $options);
        } catch (GuzzleException $e) {
            // Guzzle's messages may contain the request; only the class name and cURL's error number are passed on.
            // The number tells a DNS failure (6) from a refused connection (7) or a timeout (28).
            $errno = $e instanceof ConnectException || $e instanceof RequestException ? ($e->getHandlerContext()['errno'] ?? null) : null;
            throw new UnavailableException(sprintf(
                '%s %s: ChurchTools is unreachable (%s%s).',
                $method,
                $path,
                (new \ReflectionClass($e))->getShortName(),
                is_int($errno) ? ", cURL error $errno" : '',
            ));
        }
    }

    /**
     * @param bool|null $isServiceUser null for unauthenticated calls such as login
     */
    private function throwForStatus(ResponseInterface $response, string $what, ?bool $isServiceUser): void
    {
        $status = $response->getStatusCode();
        if ($status >= 200 && $status < 300) {
            return;
        }

        $message = sprintf('%s: ChurchTools answered %d.', $what, $status);

        if ($status === 401 || $status === 403) {
            if ($isServiceUser === true) {
                throw new ServiceCredentialRejectedException($message);
            }
            throw $status === 401 ? new NotAuthenticatedException($message) : new NotPermittedException($message);
        }
        if ($status === 404) {
            throw new NotFoundException($message);
        }
        if ($status === 429) {
            throw new RateLimitedException($message, $this->retryAfterSeconds($response->getHeaderLine('Retry-After')));
        }
        if ($status >= 500) {
            throw new UnavailableException($message);
        }

        throw new InvalidResponseException($message);
    }

    /**
     * `Retry-After` as seconds or HTTP date; missing or unparsable counts as the minimum (spec 5.6).
     */
    private function retryAfterSeconds(string $header): int
    {
        return self::retryAfterSecondsAt($header, ($this->now)());
    }

    /**
     * Same, for callers without a client (the setup's token fetcher).
     */
    public static function retryAfterSecondsAt(string $header, int $now): int
    {
        $header = trim($header);
        $seconds = null;

        if (preg_match('/^\d{1,9}\z/', $header) === 1) {
            $seconds = (int) $header;
        } elseif ($header !== '') {
            // An HTTP date (RFC 9110 IMF-fixdate) is always GMT; the format's "GMT" is a literal, so the time zone is
            // given explicitly, never PHP's default (DateTimeInterface::RFC7231 is the same format, deprecated in 8.5).
            $date = \DateTimeImmutable::createFromFormat('D, d M Y H:i:s \G\M\T', $header, new \DateTimeZone('UTC'));
            if ($date !== false) {
                $seconds = $date->getTimestamp() - $now;
            }
        }

        return max(self::MIN_RETRY_AFTER_SECONDS, $seconds ?? 0);
    }

    /**
     * Whether a 404 is ChurchTools' JSON error for the person, as measured (spec 5.6.11):
     * `{"message": "Person [2855] not found.", "messageKey": "error.notfound", …}` with a JSON content type.
     */
    private function isPersonNotFound(ResponseInterface $response, int $personId): bool
    {
        $mediaType = strtolower(trim(explode(';', $response->getHeaderLine('Content-Type'))[0]));
        if ($mediaType !== 'application/json') {
            return false;
        }
        try {
            $body = json_decode((string) $response->getBody(), true, 64, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return false;
        }

        return is_array($body) && !array_is_list($body) && ($body['message'] ?? null) === sprintf('Person [%d] not found.', $personId);
    }

    /**
     * @param array{response: ResponseInterface, what: string} $result
     */
    private function data(array $result): mixed
    {
        $body = $this->decode($result['response'], $result['what']);
        if (!array_key_exists('data', $body)) {
            throw new InvalidResponseException($result['what'] . ': the response has no data member.');
        }

        return $body['data'];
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

    /**
     * @return array<string, mixed>
     */
    private function expectObject(mixed $data, string $what): array
    {
        if (!is_array($data) || ($data !== [] && array_is_list($data))) {
            throw new InvalidResponseException($what . ': expected an object in data.');
        }

        return $data;
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function expectList(mixed $data, string $what): array
    {
        if (!is_array($data) || !array_is_list($data)) {
            throw new InvalidResponseException($what . ': expected a list in data.');
        }
        foreach ($data as $item) {
            if (!is_array($item) || ($item !== [] && array_is_list($item))) {
                throw new InvalidResponseException($what . ': expected a list of objects in data.');
            }
        }

        /** @var list<array<string, mixed>> $data */
        return $data;
    }

    private function valuesPath(int $moduleId, int $categoryId): string
    {
        return sprintf('custommodules/%d/customdatacategories/%d/customdatavalues', $this->positive($moduleId), $this->positive($categoryId));
    }

    private function positive(int $id): int
    {
        if ($id < 1) {
            throw new \InvalidArgumentException('IDs must be positive.');
        }

        return $id;
    }
}
