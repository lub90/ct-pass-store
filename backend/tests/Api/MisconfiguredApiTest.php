<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Api;

use CtPassStore\Http\Problem\ProblemType;
use CtPassStore\Kernel;
use CtPassStore\Tests\Support\TempDir;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Slim\Psr7\Factory\ServerRequestFactory;

/**
 * Catalog CF-02: with a broken credentials.php every request, also a preflight, answers
 * 500 misconfigured without CORS headers.
 */
final class MisconfiguredApiTest extends TestCase
{
    /**
     * @return iterable<string, array{string, string}>
     */
    public static function requests(): iterable
    {
        yield 'GET entry' => ['GET', '/v1/entries/1'];
        yield 'PUT entry' => ['PUT', '/v1/entries/1'];
        yield 'unknown route' => ['GET', '/nothing'];
        yield 'preflight' => ['OPTIONS', '/v1/entries/1'];
    }

    #[DataProvider('requests')]
    public function testEveryRequestIsMisconfiguredWithoutCorsHeaders(string $method, string $path): void
    {
        $request = (new ServerRequestFactory())->createServerRequest($method, 'https://backend.example.org' . $path)
            ->withHeader('Origin', 'https://example.church.tools')
            ->withHeader('Access-Control-Request-Method', 'PUT');

        // A real credentials.php that misses most keys, loaded the way public/index.php loads it.
        $credentials = (string) tempnam(sys_get_temp_dir(), 'ctps-broken-');
        file_put_contents($credentials, "<?php return ['CT_API_URL' => 'https://example.church.tools/api', 'CT_API_TOKEN' => 'x'];");
        $previous = ini_set('error_log', '/dev/null');
        try {
            $response = Kernel::bootstrap($credentials, sys_get_temp_dir(), '/dev/null', $credentials . '.no-tuning')->handle($request);
        } finally {
            ini_set('error_log', (string) $previous);
            unlink($credentials);
        }

        self::assertSame(500, $response->getStatusCode());
        self::assertSame('application/problem+json', $response->getHeaderLine('Content-Type'));
        $body = json_decode((string) $response->getBody(), true);
        self::assertIsArray($body);
        self::assertSame(ProblemType::Misconfigured->uri(), $body['type']);
        self::assertStringContainsString('OAUTH_CLIENT_ID', (string) $body['detail']);
        self::assertFalse($response->hasHeader('Access-Control-Allow-Origin'));
    }

    /**
     * A missing file is not misconfigured but the setup mode (catalog SU-01); only a file that
     * exists and can't be used is.
     */
    public function testAMissingCredentialsFileStartsTheSetupModeNotMisconfigured(): void
    {
        $dir = sys_get_temp_dir() . '/ctps-nocred-' . bin2hex(random_bytes(6));
        $response = Kernel::bootstrap($dir . '/credentials.php', $dir, $dir . '/logs/app.log', $dir . '/tuning.php')
            ->handle((new ServerRequestFactory())->createServerRequest('GET', 'https://backend.example.org/v1/entries/1', ['HTTPS' => 'on']));

        self::assertSame(503, $response->getStatusCode());
        $body = json_decode((string) $response->getBody(), true);
        self::assertIsArray($body);
        self::assertSame(ProblemType::NotConfigured->uri(), $body['type']);
        @unlink($dir . '/logs/app.log');
        @rmdir($dir . '/logs');
    }

    /**
     * CF-07: a leftover `CORS` key, whatever its value, doesn't make the backend misconfigured.
     *
     * @return iterable<string, array{mixed}>
     */
    public static function leftoverCorsValues(): iterable
    {
        yield 'wildcard' => ['*'];
        yield 'list' => [['https://other.example']];
        yield 'empty list' => [[]];
    }

    #[DataProvider('leftoverCorsValues')]
    public function testALeftoverCorsKeyIsNotMisconfigured(mixed $cors): void
    {
        $credentials = $this->validCredentials(['CORS' => $cors]);
        $cache = TempDir::create('ctps-cors-cache-');
        $logDir = TempDir::create('ctps-cors-log-');
        $previous = ini_set('error_log', '/dev/null');
        try {
            $response = Kernel::bootstrap($credentials, $cache, $logDir . '/app.log', $credentials . '.no-tuning')
                ->handle((new ServerRequestFactory())->createServerRequest('GET', 'https://backend.example.org/v1/entries/1', ['HTTPS' => 'on']));
        } finally {
            ini_set('error_log', (string) $previous);
            unlink($credentials);
            TempDir::remove($logDir);
            TempDir::remove($cache);
        }

        self::assertSame(401, $response->getStatusCode());
        self::assertStringNotContainsString('misconfigured', (string) $response->getBody());
    }

    /**
     * @return iterable<string, array{string}>
     */
    public static function brokenTuningFiles(): iterable
    {
        yield 'value out of range' => ["<?php return ['PERSON_CACHE_SECONDS' => 601];"];
        yield 'unknown key' => ["<?php return ['FOO' => 1];"];
        yield 'parse error' => ['<?php return ['];
    }

    #[DataProvider('brokenTuningFiles')]
    public function testABrokenTuningFileIsMisconfigured(string $tuningSource): void
    {
        $credentials = $this->validCredentials();
        $tuning = (string) tempnam(sys_get_temp_dir(), 'ctps-tuning-');
        file_put_contents($tuning, $tuningSource);
        $previous = ini_set('error_log', '/dev/null');
        try {
            $app = Kernel::bootstrap($credentials, sys_get_temp_dir(), '/dev/null', $tuning);
            foreach (self::requests() as [$method, $path]) {
                $response = $app->handle((new ServerRequestFactory())->createServerRequest($method, 'https://backend.example.org' . $path)
                    ->withHeader('Origin', 'https://example.church.tools')
                    ->withHeader('Access-Control-Request-Method', 'PUT'));

                self::assertSame(500, $response->getStatusCode(), $method . ' ' . $path);
                $body = json_decode((string) $response->getBody(), true);
                self::assertIsArray($body);
                self::assertSame(ProblemType::Misconfigured->uri(), $body['type']);
                self::assertStringContainsString('tuning.php', (string) $body['detail']);
                self::assertFalse($response->hasHeader('Access-Control-Allow-Origin'));
            }
        } finally {
            ini_set('error_log', (string) $previous);
            unlink($credentials);
            unlink($tuning);
        }
    }

    public function testAParseErrorInTuningDoesNotLeakTheParserMessage(): void
    {
        $credentials = $this->validCredentials();
        $tuning = (string) tempnam(sys_get_temp_dir(), 'ctps-tuning-');
        file_put_contents($tuning, '<?php return [');
        $previous = ini_set('error_log', '/dev/null');
        try {
            $response = Kernel::bootstrap($credentials, sys_get_temp_dir(), '/dev/null', $tuning)
                ->handle((new ServerRequestFactory())->createServerRequest('GET', 'https://backend.example.org/v1/entries/1'));
        } finally {
            ini_set('error_log', (string) $previous);
            unlink($credentials);
            unlink($tuning);
        }

        $body = json_decode((string) $response->getBody(), true);
        self::assertIsArray($body);
        self::assertSame("config/tuning.php can't be loaded (a syntax or runtime error in the file).", $body['detail']);
        self::assertStringNotContainsString('syntax error', (string) $response->getBody());
        self::assertStringNotContainsString('unexpected', (string) $response->getBody());
    }

    public function testATuningLoadFailureIsLoggedWithoutTheParserMessage(): void
    {
        $credentials = $this->validCredentials();
        $tuning = (string) tempnam(sys_get_temp_dir(), 'ctps-tuning-');
        $log = (string) tempnam(sys_get_temp_dir(), 'ctps-errlog-');
        file_put_contents($tuning, '<?php return [');
        $previous = ini_set('error_log', $log);
        try {
            Kernel::bootstrap($credentials, sys_get_temp_dir(), '/dev/null', $tuning)
                ->handle((new ServerRequestFactory())->createServerRequest('GET', 'https://backend.example.org/v1/entries/1'));
        } finally {
            ini_set('error_log', (string) $previous);
            $logged = (string) file_get_contents($log);
            unlink($credentials);
            unlink($tuning);
            unlink($log);
        }

        self::assertStringContainsString("can't be loaded", $logged);
        self::assertStringNotContainsString('syntax error', $logged);
        self::assertStringNotContainsString('unexpected', $logged);
    }

    public function testAMissingTuningFileIsFine(): void
    {
        $credentials = $this->validCredentials();
        try {
            $response = Kernel::bootstrap($credentials, sys_get_temp_dir(), '/dev/null', $credentials . '.no-tuning')
                ->handle((new ServerRequestFactory())->createServerRequest('GET', 'https://backend.example.org/nothing', ['HTTPS' => 'on']));
        } finally {
            unlink($credentials);
        }

        self::assertSame(404, $response->getStatusCode());
    }

    public function testABrokenTuningFileDoesNotBlockSetupMode(): void
    {
        $dir = sys_get_temp_dir() . '/ctps-nocred-' . bin2hex(random_bytes(6));
        mkdir($dir);
        $tuning = $dir . '/tuning.php';
        file_put_contents($tuning, "<?php return ['FOO' => 1];");
        try {
            $response = Kernel::bootstrap($dir . '/credentials.php', $dir, $dir . '/logs/app.log', $tuning)
                ->handle((new ServerRequestFactory())->createServerRequest('GET', 'https://backend.example.org/v1/setup', ['HTTPS' => 'on']));
        } finally {
            unlink($tuning);
            @unlink($dir . '/logs/app.log');
            @rmdir($dir . '/logs');
            @rmdir($dir);
        }

        self::assertSame(200, $response->getStatusCode());
        $body = json_decode((string) $response->getBody(), true);
        self::assertIsArray($body);
        self::assertSame('unconfigured', $body['state']);
        self::assertArrayHasKey('version', $body);
        self::assertArrayHasKey('tests', $body);
    }

    /**
     * @param array<string, mixed> $extra
     */
    private function validCredentials(array $extra = []): string
    {
        $credentials = (string) tempnam(sys_get_temp_dir(), 'ctps-valid-');
        file_put_contents($credentials, "<?php\nreturn " . var_export([
            'CT_API_URL' => 'https://example.church.tools/api',
            'CT_API_TOKEN' => 'service-token',
            'OAUTH_CLIENT_ID' => 'client',
            'OAUTH_CLIENT_SECRET' => 'secret',
            'JWT_SECRET' => str_repeat('s', 40),
        ] + $extra, true) . ";\n");

        return $credentials;
    }

    /**
     * CF-02: each required key missing or empty → every request is 500 misconfigured naming the key, never its value.
     *
     * @return iterable<string, array{string, string}>
     */
    public static function brokenKeys(): iterable
    {
        foreach (['CT_API_URL', 'CT_API_TOKEN', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET', 'JWT_SECRET'] as $key) {
            yield "$key missing" => [$key, 'missing'];
            yield "$key empty" => [$key, 'empty'];
        }
    }

    #[DataProvider('brokenKeys')]
    public function testEachBrokenRequiredKeyIsNamed(string $key, string $how): void
    {
        $values = [
            'CT_API_URL' => 'https://example.church.tools/api',
            'CT_API_TOKEN' => 'service-TOKEN-value-1',
            'OAUTH_CLIENT_ID' => 'client-ID-value-2',
            'OAUTH_CLIENT_SECRET' => 'client-SECRET-value-3',
            'JWT_SECRET' => 'jwt-SECRET-value-with-at-least-32-bytes-4',
        ];
        if ($how === 'missing') {
            unset($values[$key]);
        } else {
            $values[$key] = '';
        }
        $credentials = (string) tempnam(sys_get_temp_dir(), 'ctps-broken-');
        file_put_contents($credentials, '<?php return ' . var_export($values, true) . ';');
        $previous = ini_set('error_log', '/dev/null');

        try {
            $app = Kernel::bootstrap($credentials, sys_get_temp_dir(), '/dev/null', $credentials . '.no-tuning');
            foreach ([['GET', '/v1/entries/1'], ['POST', '/v1/auth/token'], ['GET', '/nothing']] as [$method, $path]) {
                $response = $app->handle((new ServerRequestFactory())->createServerRequest($method, 'https://backend.example.org' . $path));
                $body = (string) $response->getBody();

                self::assertSame(500, $response->getStatusCode(), "$method $path");
                self::assertStringContainsString($key, $body);
                foreach ($values as $value) {
                    if (str_contains($value, '-value-')) {
                        self::assertStringNotContainsString($value, $body, 'No configured value in the response.');
                    }
                }
            }
        } finally {
            ini_set('error_log', (string) $previous);
            unlink($credentials);
        }
    }
}
