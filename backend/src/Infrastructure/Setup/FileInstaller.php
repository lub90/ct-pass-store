<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\Setup;

use CtPassStore\Application\Exception\AlreadyConfiguredException;
use CtPassStore\Application\Exception\ConfigurationException;
use CtPassStore\Application\Exception\SetupCheckFailedException;
use CtPassStore\Application\Port\Installer;
use CtPassStore\Application\SelfCheck\Check;
use CtPassStore\Application\SelfCheck\CheckOutcome;
use CtPassStore\Application\SelfCheck\SelfCheck;
use CtPassStore\Application\Setup\SetupReport;
use CtPassStore\Application\Setup\SetupValues;
use CtPassStore\Config\BackendConfig;
use CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\Credential;
use CtPassStore\Infrastructure\ChurchTools\Exception\ChurchToolsException;
use CtPassStore\Infrastructure\ChurchTools\Exception\NotAuthenticatedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\NotFoundException;
use CtPassStore\Infrastructure\ChurchTools\Exception\NotPermittedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\ServiceCredentialRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\ServiceLoginRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\UsernameHiddenException;
use CtPassStore\Infrastructure\ChurchTools\ServiceTokenFetcher;
use CtPassStore\Infrastructure\Kv\ExtensionData;
use CtPassStore\Infrastructure\Kv\KvSchema;
use CtPassStore\Infrastructure\SelfCheck\OAuthClientCheck;
use CtPassStore\Infrastructure\SelfCheck\PasswordStoreReadCheck;
use CtPassStore\Infrastructure\SelfCheck\ServiceUserRightsCheck;
use CtPassStore\Infrastructure\SelfCheck\ServiceUserWriteRightsCheck;
use Psr\Log\LoggerInterface;

/**
 * The installation of `POST /v1/setup` (spec 4.10 rules 5 to 9): checks the address, the local pre-checks and the
 * new values against ChurchTools, one after the other, and writes `config/credentials.php` only if all of them pass.
 *
 * The first failing check stops the run; the checks after it are reported as not run. ChurchTools being unreachable
 * during the login propagates (`502`). Secrets (the service password, the fetched token, the OAuth client secret,
 * `JWT_SECRET`, `CLEANUP_TOKEN`) are never logged; `CLEANUP_TOKEN` is returned once in the report (wizard spec 11.1).
 */
final class FileInstaller implements Installer
{
    private const NOT_RUN = 'Not run, because an earlier check failed.';
    private const ADDRESS = 'Instance address';
    private const LOGIN = 'Service user login';
    private const MODULE = 'Extension module';
    private const OAUTH = 'OAuth client';

    /** The checks with the new values after the login, in this order. */
    private const CHURCHTOOLS_CHECKS = [self::MODULE, 'Service user rights', 'Service user write rights', 'Password store readable', self::OAUTH];

    /**
     * @param list<Check> $prechecks the checks of `GET /v1/setup`
     * @param \Closure(string): InstanceAddress $resolve checks the `Origin`; throws \InvalidArgumentException
     * @param \Closure(InstanceAddress): ServiceTokenFetcher $fetchers
     * @param \Closure(InstanceAddress, Credential): ChurchToolsClient $clients a client acting as the service user
     * @param \Closure(BackendConfig, ChurchToolsClient): SelfCheck $selfChecks the checks of spec 4.8 for the new values
     */
    public function __construct(
        private readonly string $configDir,
        private readonly string $cacheDir,
        private readonly string $logDir,
        private readonly CredentialsWriter $writer,
        private readonly array $prechecks,
        private readonly \Closure $resolve,
        private readonly \Closure $fetchers,
        private readonly \Closure $clients,
        private readonly \Closure $selfChecks,
        private readonly LoggerInterface $logger,
        private readonly string $version,
    ) {}

    public function precheck(): SetupReport
    {
        $this->assertNotConfigured();

        return new SetupReport($this->version, (new SelfCheck($this->prechecks, $this->logger))->run()['tests']);
    }

    public function install(string $origin, SetupValues $values, string $clientIp): SetupReport
    {
        $this->assertNotConfigured();

        $tests = [];
        $passed = $this->runChecks($origin, $values, $tests);
        if ($passed === null) {
            $failed = array_column(array_filter($tests, static fn(array $test): bool => $test['status'] === 'fail'), 'name');
            $done = array_column($tests, 'name');
            foreach ($this->checkNames() as $name) {
                if (!in_array($name, $done, true)) {
                    $tests[] = ['name' => $name, 'status' => 'fail', 'message' => self::NOT_RUN];
                }
            }
            $this->logger->warning('Setup refused for a request from ' . $clientIp . '; failed check: ' . implode(', ', $failed) . '.');
            throw new SetupCheckFailedException(new SetupReport($this->version, $tests));
        }
        [$credentials, $config, $client] = $passed;

        $this->writer->write($credentials);
        // Right after the write: a later failure must not lose the record that the backend was set up.
        $this->logger->info('Backend set up for ' . $origin . ' from ' . $clientIp . '.');
        $this->writer->ensureFolder($this->cacheDir);
        $this->writer->ensureFolder($this->logDir);

        $result = ($this->selfChecks)($config, $client)->run(false);

        return new SetupReport($this->version, $result['tests'], $origin, $values->oauthClientId, $credentials['CLEANUP_TOKEN']);
    }

    /**
     * Runs the checks of spec 4.10.5 in order and stops at the first that fails.
     *
     * @param list<array{name: string, status: 'ok'|'fail', message: string}> $tests receives the checks that ran
     * @return array{array<string, string|list<string>>, BackendConfig, ChurchToolsClient}|null the values to write,
     *         their configuration and the service user's client; null if a check failed
     */
    private function runChecks(string $origin, SetupValues $values, array &$tests): ?array
    {
        try {
            $address = ($this->resolve)($origin);
            $tests[] = self::test(self::ADDRESS, CheckOutcome::ok('The ChurchTools address is valid and public.'));
        } catch (\InvalidArgumentException $e) {
            $tests[] = self::test(self::ADDRESS, CheckOutcome::fail($e->getMessage()));

            return null;
        }

        foreach ($this->prechecks as $check) {
            if (!$this->passes($check, $tests)) {
                return null;
            }
        }

        [$outcome, $token] = $this->serviceLogin($address, $values);
        $tests[] = self::test(self::LOGIN, $outcome);
        if ($token === null) {
            return null;
        }
        $client = ($this->clients)($address, Credential::loginToken($token));

        $data = new ExtensionData($client);
        foreach ([self::moduleCheck($data), new ServiceUserRightsCheck($client, $data), new ServiceUserWriteRightsCheck($client, $data), new PasswordStoreReadCheck($data)] as $check) {
            if (!$this->passes($check, $tests)) {
                return null;
            }
        }

        $credentials = [
            'CT_API_URL' => $origin . '/api',
            'CT_API_TOKEN' => $token,
            'OAUTH_CLIENT_ID' => $values->oauthClientId,
            'OAUTH_CLIENT_SECRET' => $values->oauthClientSecret,
            'JWT_SECRET' => self::randomToken(48),
            'CLEANUP_TOKEN' => self::randomToken(32),
        ];
        try {
            $config = BackendConfig::fromArray($credentials, $this->configDir . '/credentials.php', $this->cacheDir);
        } catch (ConfigurationException) {
            // Only the two OAuth values come from the request unchecked; the message never quotes a value.
            $tests[] = self::test(self::OAUTH, CheckOutcome::fail('The OAuth client ID and secret must not contain whitespace.'));

            return null;
        }
        if (!$this->passes(new OAuthClientCheck($client, $config), $tests)) {
            return null;
        }

        return [$credentials, $config, $client];
    }

    /**
     * Runs one check like the self-check does: an unexpected exception is a generic fail and logged by class.
     *
     * @param list<array{name: string, status: 'ok'|'fail', message: string}> $tests
     */
    private function passes(Check $check, array &$tests): bool
    {
        $result = (new SelfCheck([$check], $this->logger))->run();
        array_push($tests, ...$result['tests']);

        return $result['passed'];
    }

    /**
     * @return list<string> the names of every check of install(), in order
     */
    private function checkNames(): array
    {
        return [
            self::ADDRESS,
            ...array_map(static fn(Check $check): string => $check->name(), $this->prechecks),
            self::LOGIN,
            ...self::CHURCHTOOLS_CHECKS,
        ];
    }

    /**
     * @return array{name: string, status: 'ok'|'fail', message: string}
     */
    private static function test(string $name, CheckOutcome $outcome): array
    {
        return ['name' => $name, 'status' => $outcome->ok ? 'ok' : 'fail', 'message' => $outcome->message];
    }

    /**
     * Fetches the service user's token and checks with `whoami` that it belongs to the person who logged in
     * (spec 4.10.5.3). Outages and rate limits propagate.
     *
     * @return array{CheckOutcome, string|null} the outcome and, if it's ok, the token
     */
    private function serviceLogin(InstanceAddress $address, SetupValues $values): array
    {
        try {
            $fetched = ($this->fetchers)($address)->fetch($values->serviceLogin, $values->servicePassword);
        } catch (ServiceLoginRejectedException $e) {
            return [CheckOutcome::fail($e->getMessage()), null];
        }
        try {
            $person = ($this->clients)($address, Credential::loginToken($fetched->token))->whoami(Credential::loginToken($fetched->token));
        } catch (\InvalidArgumentException) {
            return [CheckOutcome::fail('ChurchTools returned a login token for the service user that can\'t be used.'), null];
        } catch (NotAuthenticatedException) {
            return [CheckOutcome::fail('ChurchTools doesn\'t accept the service user\'s login token it just returned; try again.'), null];
        } catch (UsernameHiddenException) {
            return [CheckOutcome::fail('ChurchTools doesn\'t show the service user its own login name (cmsUserId). Either it has no login name (field "Benutzername"), or it needs the right "Sicherheitslevel eigene Daten sehen" (churchdb "security level view own data") with at least the level of that field. Fix it and try again.'), null];
        }
        if ($person->id !== $fetched->personId) {
            return [CheckOutcome::fail('The login token ChurchTools returned belongs to another person than the service user. Check the service user in ChurchTools and try again.'), null];
        }

        return [CheckOutcome::ok('The service user logged in; its login token works.'), $fetched->token];
    }

    /**
     * The module lookup with the service user (spec 4.10.5.3): it needs `view` on the extension.
     */
    private static function moduleCheck(ExtensionData $data): Check
    {
        return new class ($data) implements Check {
            public function __construct(private readonly ExtensionData $data) {}

            public function name(): string
            {
                return 'Extension module';
            }

            public function run(): CheckOutcome
            {
                try {
                    $this->data->categoryIdOf(KvSchema::PASSWORD_CATEGORY);
                } catch (ConfigurationException|NotFoundException|NotPermittedException|ServiceCredentialRejectedException) {
                    return CheckOutcome::fail('The service user can\'t find the extension module ctpassstore with its category passwordStore. Install the extension and grant the service user view on it.');
                } catch (ChurchToolsException $e) {
                    return CheckOutcome::fail('The extension module could not be checked: ' . $e->getMessage());
                }

                return CheckOutcome::ok('The service user sees the extension module and its category passwordStore.');
            }
        };
    }

    private function assertNotConfigured(): void
    {
        $target = $this->configDir . '/credentials.php';
        clearstatcache();
        if (file_exists($target) || is_link($target)) {
            throw new AlreadyConfiguredException();
        }
    }

    /**
     * Base64url without padding of `$bytes` random bytes.
     */
    private static function randomToken(int $bytes): string
    {
        return rtrim(strtr(base64_encode(random_bytes($bytes)), '+/', '-_'), '=');
    }
}
