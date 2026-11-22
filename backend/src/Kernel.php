<?php

declare(strict_types=1);

namespace CtPassStore;

use CtPassStore\Application\Auth\Authenticator;
use CtPassStore\Application\Auth\MachineTokens;
use CtPassStore\Application\Auth\UserTokens;
use CtPassStore\Application\Cleanup\CleanupCooldown;
use CtPassStore\Application\Cleanup\CleanupLock;
use CtPassStore\Application\Cleanup\CleanupOrphans;
use CtPassStore\Application\DeletePassword;
use CtPassStore\Application\EntryGuard;
use CtPassStore\Application\Exception\AlreadyConfiguredException;
use CtPassStore\Application\Exception\ConfigurationException;
use CtPassStore\Application\Exception\NotConfiguredException;
use CtPassStore\Application\GetPassword;
use CtPassStore\Application\GonePersons;
use CtPassStore\Application\Login;
use CtPassStore\Application\Port\Clock;
use CtPassStore\Application\Port\Installer;
use CtPassStore\Application\SelfCheck\SelfCheck;
use CtPassStore\Application\SetPassword;
use CtPassStore\Cli\CleanupCommand;
use CtPassStore\Config\BackendConfig;
use CtPassStore\Config\Tuning;
use CtPassStore\Domain\PasswordPolicy;
use CtPassStore\Http\Controller\AuthController;
use CtPassStore\Http\Controller\CleanupController;
use CtPassStore\Http\Controller\EntriesController;
use CtPassStore\Http\Controller\SelfCheckController;
use CtPassStore\Http\Controller\SetupController;
use CtPassStore\Http\Middleware\AuthMiddleware;
use CtPassStore\Http\Middleware\CorsMiddleware;
use CtPassStore\Http\Middleware\ErrorMiddleware;
use CtPassStore\Http\Middleware\HeadNotAllowedMiddleware;
use CtPassStore\Http\Middleware\HttpsOnlyMiddleware;
use CtPassStore\Http\Middleware\SecurityHeadersMiddleware;
use CtPassStore\Http\Middleware\SetupCorsMiddleware;
use CtPassStore\Http\Problem\ProblemResponseFactory;
use CtPassStore\Http\Problem\ProblemType;
use CtPassStore\Infrastructure\Auth\FileAddressLimiter;
use CtPassStore\Infrastructure\Auth\FileAttemptLimiter;
use CtPassStore\Infrastructure\Auth\FileMachineClientUsage;
use CtPassStore\Infrastructure\Auth\FileReplayCache;
use CtPassStore\Infrastructure\Auth\FirebaseTokenCodec;
use CtPassStore\Infrastructure\ChurchTools\CachedPersonDirectory;
use CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\ChurchToolsIdentityProvider;
use CtPassStore\Infrastructure\ChurchTools\ChurchToolsPasswordVerifier;
use CtPassStore\Infrastructure\ChurchTools\ChurchToolsPersonDirectory;
use CtPassStore\Infrastructure\ChurchTools\Credential;
use CtPassStore\Infrastructure\ChurchTools\GuzzleChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\GuzzleServiceTokenFetcher;
use CtPassStore\Infrastructure\ChurchTools\ServiceTokenFetcher;
use CtPassStore\Infrastructure\Crypto\RsaPasswordCipher;
use CtPassStore\Infrastructure\Kv\ExtensionData;
use CtPassStore\Infrastructure\Kv\KvPasswordRepository;
use CtPassStore\Infrastructure\Kv\KvSettingsRepository;
use CtPassStore\Infrastructure\Kv\SettingsChangeLog;
use CtPassStore\Infrastructure\Logging\AddVersionToErrors;
use CtPassStore\Infrastructure\Logging\EscapeControlCharacters;
use CtPassStore\Infrastructure\SelfCheck\AccessCheck;
use CtPassStore\Infrastructure\SelfCheck\CacheFolderCheck;
use CtPassStore\Infrastructure\SelfCheck\CleanupTokenCheck;
use CtPassStore\Infrastructure\SelfCheck\CredentialsFileCheck;
use CtPassStore\Infrastructure\SelfCheck\LogFolderCheck;
use CtPassStore\Infrastructure\SelfCheck\OAuthClientCheck;
use CtPassStore\Infrastructure\SelfCheck\OAuthConfigurationCheck;
use CtPassStore\Infrastructure\SelfCheck\OpcacheCheck;
use CtPassStore\Infrastructure\SelfCheck\PasswordStoreReadCheck;
use CtPassStore\Infrastructure\SelfCheck\PublicKeyCheck;
use CtPassStore\Infrastructure\SelfCheck\ServiceUserRightsCheck;
use CtPassStore\Infrastructure\SelfCheck\ServiceUserWriteRightsCheck;
use CtPassStore\Infrastructure\SelfCheck\SettingsCheck;
use CtPassStore\Infrastructure\SelfCheck\TuningCheck;
use CtPassStore\Infrastructure\SelfCheck\WriteRoundTripCheck;
use CtPassStore\Infrastructure\Setup\CredentialsWriter;
use CtPassStore\Infrastructure\Setup\FileInstaller;
use CtPassStore\Infrastructure\Setup\InstanceAddress;
use CtPassStore\Infrastructure\Setup\LockingCheck;
use CtPassStore\Infrastructure\Setup\PhpRuntimeCheck;
use CtPassStore\Infrastructure\Setup\WritableFolderCheck;
use CtPassStore\Infrastructure\Store\FileCooldownStore;
use CtPassStore\Infrastructure\Store\RecordSigner;
use CtPassStore\Infrastructure\Store\SignedFileCache;
use CtPassStore\Infrastructure\Store\SignedFileStore;
use CtPassStore\Infrastructure\Time\SystemClock;
use CtPassStore\Infrastructure\Version;
use Monolog\Handler\ErrorLogHandler;
use Monolog\Handler\FallbackGroupHandler;
use Monolog\Handler\RotatingFileHandler;
use Monolog\Logger;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Server\MiddlewareInterface;
use Psr\Http\Server\RequestHandlerInterface;
use Psr\Log\LoggerInterface;
use Slim\App;
use Slim\Factory\AppFactory;
use Slim\Interfaces\RouteCollectorProxyInterface;

/**
 * Builds the Slim app. The only place where the layers are wired together (composition root).
 *
 * Configuration, the ChurchTools client and the logger are passed in, so `public/index.php` can use the real ones
 * and the API tests a fake ChurchTools (spec 6.6, plan item 2.0).
 */
final class Kernel
{
    /**
     * @return App<null>
     */
    public static function create(BackendConfig $config, ChurchToolsClient $churchTools, LoggerInterface $logger, ?Clock $clock = null, ?string $version = null, ?Tuning $tuning = null): App
    {
        $clock ??= new SystemClock();
        $tuning ??= Tuning::defaults();
        $version ??= Version::current(dirname(__DIR__));
        $codec = new FirebaseTokenCodec();
        $tokens = new UserTokens($config->jwtSecret, $clock, $codec);
        // One folder (spec 6.1): the fail-open cache for settings, public key and IDs (`cache-*`), and the fail-closed
        // security stores (`sec-*`). Different purposes, so a record of one is never accepted by the other.
        $shared = self::cleanupServices($config, $churchTools, $logger, $clock, $tuning);
        $cache = $shared['cache'];
        $extensionData = $shared['extensionData'];
        $settings = $shared['settings'];
        $passwords = $shared['passwords'];
        $securityStore = $shared['securityStore'];
        $addressLimiter = new FileAddressLimiter($securityStore, $clock, $config->jwtSecret);
        $guard = new EntryGuard($settings, new ChurchToolsPasswordVerifier($churchTools, $logger), new FileAttemptLimiter($securityStore, $clock), $logger);

        /** @var App<null> $app */
        $app = AppFactory::create();

        $persons = new CachedPersonDirectory(new ChurchToolsPersonDirectory($churchTools), $cache, $clock, $tuning->personCacheSeconds);

        $entries = new EntriesController(
            new GetPassword($guard, $passwords, $persons, $logger),
            new SetPassword($guard, $settings, new PasswordPolicy(), new RsaPasswordCipher($settings), $passwords, $persons, $logger),
            new DeletePassword($guard, $passwords, $logger),
            $logger,
        );
        $selfCheck = new SelfCheckController(self::selfCheck($config, $churchTools, $logger, $clock, $shared, $tuning), $version);
        $login = new AuthController(new Login(
            $config->instanceOrigin(),
            new ChurchToolsIdentityProvider($churchTools, $config->oauthClientId, $config->oauthClientSecret, $logger),
            $settings,
            $tokens,
            $logger,
        ), $addressLimiter, $logger, $version);

        $authenticator = new Authenticator($codec, $tokens, new MachineTokens($settings, new FileReplayCache($securityStore), $clock, $codec));

        // Every path lives under /v1 (Q20); the old paths without prefix are unknown routes (404).
        // The only routes without a backend access token (spec 4.1):
        $app->post('/v1/auth/token', [$login, 'token']);
        // The web cron checks its own token, CLEANUP_TOKEN, and accepts nothing else (cleanup design 5.1). Without a
        // usable token the route doesn't exist, so every method answers exactly like an unknown path.
        $cleanupToken = $config->cleanupTokenIfUsable();
        if ($cleanupToken !== null) {
            $cleanup = new CleanupController(
                $cleanupToken,
                $shared['cleanup'],
                $shared['lock'],
                new CleanupCooldown(new FileCooldownStore($securityStore, $clock), $tuning->cleanupCooldownSeconds),
                $addressLimiter,
                $clock,
                $logger,
                $tuning->cleanupDeadlineSeconds,
            );
            $app->post('/v1/cleanup', [$cleanup, 'run']);
        }

        // The setup routes exist in every mode (spec 4.10.1); with a credentials.php they refuse, without any detail.
        $alreadyConfigured = static function (): never {
            throw new AlreadyConfiguredException();
        };
        $app->get('/v1/setup', $alreadyConfigured);
        $app->post('/v1/setup', $alreadyConfigured);

        // Authentication runs per route, after routing, so unknown routes and wrong methods get 404/405 first.
        $app->group('/v1', function (RouteCollectorProxyInterface $group) use ($entries, $selfCheck): void {
            $group->get('/entries/{id}', [$entries, 'get']);
            $group->put('/entries/{id}', [$entries, 'put']);
            $group->delete('/entries/{id}', [$entries, 'delete']);
            $group->get('/test', [$selfCheck, 'get']);
        })->add(new AuthMiddleware($authenticator, $addressLimiter, $logger, new FileMachineClientUsage($securityStore, $clock, $logger)));

        // Slim calls the middleware added last first. Resulting order (spec 4.1, 4.2, 5.7):
        // security headers → setup CORS (only /v1/setup, answers its preflights) → CORS (answers preflights) → HTTPS check
        // → error handling → routing (404/405) → HEAD is 405 → authentication (per route) → endpoint.
        $app->add(new HeadNotAllowedMiddleware());
        $app->addRoutingMiddleware();
        $app->add(new ErrorMiddleware($logger));
        $app->add(new HttpsOnlyMiddleware());
        $app->add(new CorsMiddleware($config->corsOrigins));
        $app->add(new SetupCorsMiddleware());
        $app->add(new SecurityHeadersMiddleware());

        return $app;
    }

    /**
     * The checks of `GET /v1/test` (spec 4.8); `POST /v1/setup` runs them once with the new values (spec 4.10.8).
     *
     * @param array{extensionData: ExtensionData, settings: KvSettingsRepository, passwords: KvPasswordRepository, securityStore: SignedFileStore}|null $shared
     *        the services of {@see cleanupServices()} to reuse; built anew if null
     * @param Tuning|null $tuning the operator's tuning, listed by a check; null (setup mode never reads it) leaves the check out
     */
    public static function selfCheck(BackendConfig $config, ChurchToolsClient $churchTools, LoggerInterface $logger, ?Clock $clock = null, ?array $shared = null, ?Tuning $tuning = null): SelfCheck
    {
        $shared ??= self::cleanupServices($config, $churchTools, $logger, $clock);
        $extensionData = $shared['extensionData'];
        $settings = $shared['settings'];

        // The log folder is `logs/` next to the cache folder, as `public/index.php` lays them out (spec 3.1).
        $checks = [
            new CredentialsFileCheck($config->credentialsPath),
            new LogFolderCheck(dirname($config->cacheDir) . '/logs'),
            new CacheFolderCheck($config->cacheDir, $shared['securityStore']),
            new OAuthConfigurationCheck($config),
            new SettingsCheck($settings),
            new AccessCheck($extensionData, $logger),
            new PublicKeyCheck($settings, new RsaPasswordCipher($settings)),
            new PasswordStoreReadCheck($extensionData),
            new ServiceUserRightsCheck($churchTools, $extensionData),
            new ServiceUserWriteRightsCheck($churchTools, $extensionData),
            new OAuthClientCheck($churchTools, $config),
            new CleanupTokenCheck($config),
            new OpcacheCheck(),
        ];
        if ($tuning !== null) {
            $checks[] = new TuningCheck($tuning);
        }

        return new SelfCheck($checks, $logger, [
            new WriteRoundTripCheck($shared['passwords'], new RsaPasswordCipher($settings)),
        ]);
    }

    /**
     * The wiring shared by the web app, `bin/cleanup.php` and the web-cron endpoint: cache, KV access, repositories and
     * the cleanup with its lock (cleanup design 3.5, 6.3). The person lookups here are never cached: a cached "active"
     * would hide a person who was deleted minutes ago. The web app puts its own cached directory in front of GET and PUT.
     *
     * @return array{cleanup: CleanupOrphans, lock: CleanupLock, cache: SignedFileCache, extensionData: ExtensionData, settings: KvSettingsRepository, passwords: KvPasswordRepository, securityStore: SignedFileStore}
     */
    public static function cleanupServices(BackendConfig $config, ChurchToolsClient $churchTools, LoggerInterface $logger, ?Clock $clock = null, ?Tuning $tuning = null): array
    {
        $clock ??= new SystemClock();
        $tuning ??= Tuning::defaults();
        $cache = new SignedFileCache($config->cacheDir, new RecordSigner($config->jwtSecret, SignedFileCache::PURPOSE), $clock, $logger);
        $extensionData = new ExtensionData($churchTools, cache: $cache, idsCacheSeconds: $tuning->kvIdsCacheSeconds);
        $securityStore = new SignedFileStore($config->cacheDir, $config->jwtSecret, $logger);
        $settings = new KvSettingsRepository($extensionData, $logger, $cache, $clock, new SettingsChangeLog($securityStore, $logger, new FileMachineClientUsage($securityStore, $clock, $logger)), $tuning->settingsCacheSeconds);
        $passwords = new KvPasswordRepository($extensionData, $logger);
        $persons = new ChurchToolsPersonDirectory($churchTools);
        $gonePersons = new GonePersons($persons, $clock);

        return [
            'cleanup' => new CleanupOrphans($passwords, $settings, $persons, $gonePersons, $clock, $logger),
            'lock' => new CleanupLock($config->cacheDir . '/cleanup.lock'),
            'cache' => $cache,
            'extensionData' => $extensionData,
            'settings' => $settings,
            'passwords' => $passwords,
            'securityStore' => $securityStore,
        ];
    }

    /**
     * The normal-mode ChurchTools client of the web app and of `bin/cleanup.php`, with the operator's timeout.
     *
     * @param callable|null $handler a Guzzle handler replacing the transport; only for tests
     */
    public static function churchToolsClient(BackendConfig $config, Tuning $tuning, ?callable $handler = null): GuzzleChurchToolsClient
    {
        $timeout = (float) $tuning->ctTimeoutSeconds;
        $http = $handler === null ? null : new \GuzzleHttp\Client(GuzzleChurchToolsClient::guzzleOptions($config->apiUrl, $timeout) + ['handler' => $handler]);

        return new GuzzleChurchToolsClient($config->apiUrl, Credential::loginToken($config->apiToken), $timeout, $http);
    }

    /**
     * `bin/cleanup.php`: loads `credentials.php`, runs {@see CleanupCommand} and returns the exit code (0, 1 or 2).
     * Anything unexpected is logged by class only and ends the run with 2.
     *
     * @param list<string> $arguments
     * @param resource|null $out defaults to STDOUT
     * @param resource|null $err defaults to STDERR
     * @param Clock|null $clock replaces the system clock; only for tests
     * @param callable|null $httpHandler the Guzzle handler of the real ChurchTools client; only for tests, unused when `$churchTools` is given
     */
    public static function runCleanup(string $credentialsPath, string $cacheDir, string $logFile, array $arguments, ?ChurchToolsClient $churchTools = null, $out = null, $err = null, ?string $tuningPath = null, ?Clock $clock = null, ?callable $httpHandler = null): int
    {
        $out ??= STDOUT;
        $err ??= STDERR;
        try {
            if (!is_readable($credentialsPath)) {
                throw new ConfigurationException('config/credentials.php is missing or not readable by PHP.');
            }
            $config = BackendConfig::fromArray(require $credentialsPath, $credentialsPath, $cacheDir);
            $tuning = $tuningPath === null ? Tuning::defaults() : Tuning::load($tuningPath);
        } catch (ConfigurationException $e) {
            fwrite($err, 'Configuration error: ' . $e->getMessage() . "\n");

            return 2;
        }
        $logger = self::logger($logFile, $config->logLevel, Version::current(dirname(__DIR__)));
        try {
            $churchTools ??= self::churchToolsClient($config, $tuning, $httpHandler);
            $services = self::cleanupServices($config, $churchTools, $logger, $clock, $tuning);

            return (new CleanupCommand($services['cleanup'], $services['lock'], $logger))->run($arguments, $out, $err);
        } catch (\Throwable $e) {
            // The class only: the message of an unexpected error may carry a token or a name.
            try {
                $logger->error('Cleanup aborted with an unexpected error: ' . $e::class);
            } catch (\Throwable) {
                // The logger itself may be the problem.
            }
            fwrite($err, "Aborted with an unexpected error; see the log.\n");

            return 2;
        }
    }

    /**
     * The app as `public/index.php` runs it: configuration from `credentials.php`, the real ChurchTools client and the
     * log file. A missing or broken `credentials.php` gives the misconfigured app instead (spec 3.1).
     * The contract sandbox (`backend/tests/Sandbox/SandboxApp.php`, test code) builds the normal-mode client the same
     * way from the same `credentials.php` values; keep the two in step.
     *
     * @param ChurchToolsClient|null $churchTools replaces the real client of the normal app; only for tests
     * @param callable|null $httpHandler the Guzzle handler of the real client; only for tests, unused when `$churchTools` is given
     * @return App<null>
     */
    public static function bootstrap(string $credentialsPath, string $cacheDir, string $logFile, ?ChurchToolsClient $churchTools = null, ?string $tuningPath = null, ?callable $httpHandler = null): App
    {
        $version = Version::current(dirname(__DIR__));
        // No file at all is the one state that starts the setup mode. Anything else that is wrong with the file is
        // misconfigured, so an existing credentials.php is never overwritten by the wizard (spec 4.10.1).
        if (!file_exists($credentialsPath)) {
            return self::setup($credentialsPath, $cacheDir, $logFile, self::installer($credentialsPath, $cacheDir, $logFile, $version), $version);
        }
        try {
            if (!is_readable($credentialsPath)) {
                throw new ConfigurationException('config/credentials.php is missing or not readable by PHP.');
            }
            try {
                $credentials = require $credentialsPath;
            } catch (\Throwable $e) {
                // A syntax or runtime error in the file. Only the class is logged and nothing of the parser's message is
                // shown: it could quote a line of the file.
                error_log('ctpassstore: credentials.php failed to load: ' . $e::class);
                throw new ConfigurationException('config/credentials.php can\'t be loaded (a syntax or runtime error in the file). Fix it or restore it from a backup.');
            }
            $config = BackendConfig::fromArray($credentials, $credentialsPath, $cacheDir);
            // Only here, after the setup-mode return: a fresh installation never reads tuning.php.
            $tuning = $tuningPath === null ? Tuning::defaults() : Tuning::load($tuningPath);
        } catch (ConfigurationException $e) {
            // Without a valid configuration there's no trustworthy logger either; PHP's error log is the fallback.
            error_log('ctpassstore: misconfigured: ' . $e->getMessage());

            return self::misconfigured($e->getMessage());
        }

        $churchTools ??= self::churchToolsClient($config, $tuning, $httpHandler);

        return self::create($config, $churchTools, self::logger($logFile, $config->logLevel, $version), null, null, $tuning);
    }

    /**
     * The setup mode: no `credentials.php` exists. `GET`/`POST /v1/setup` run the wizard's side of the installation;
     * everything else is `503 not-configured` (spec 4.10.1). The backend accepts requests from any origin on
     * `/v1/setup` only, over HTTPS.
     *
     * @return App<null>
     */
    public static function setup(string $credentialsPath, string $cacheDir, string $logFile, Installer $installer, string $version): App
    {
        /** @var App<null> $app */
        $app = AppFactory::create();
        $controller = new SetupController($installer);
        $app->get('/v1/setup', [$controller, 'get']);
        $app->post('/v1/setup', [$controller, 'post']);
        $app->any('/{path:.*}', static function (): never {
            throw new NotConfiguredException();
        });

        $app->addRoutingMiddleware();
        $app->add(new ErrorMiddleware(self::setupLogger($logFile, $version)));
        $app->add(new HttpsOnlyMiddleware());
        $app->add(new SetupCorsMiddleware());
        $app->add(new SecurityHeadersMiddleware());

        return $app;
    }

    /**
     * The installer of the setup mode (spec 4.10): `config/` is the folder of `credentials.php`, `logs/` the folder of
     * the log file. The pre-checks are those of `GET /v1/setup` (spec 4.10.3).
     *
     * @param (\Closure(string): InstanceAddress)|null $resolve checks the `Origin`; for tests
     * @param (\Closure(InstanceAddress): ServiceTokenFetcher)|null $fetchers for tests
     * @param (\Closure(InstanceAddress, Credential): ChurchToolsClient)|null $clients for tests
     */
    public static function installer(string $credentialsPath, string $cacheDir, string $logFile, string $version, ?\Closure $resolve = null, ?\Closure $fetchers = null, ?\Closure $clients = null): FileInstaller
    {
        $configDir = dirname($credentialsPath);
        $logDir = dirname($logFile);
        $logger = self::setupLogger($logFile, $version);

        return new FileInstaller(
            $configDir,
            $cacheDir,
            $logDir,
            new CredentialsWriter($configDir),
            [
                new PhpRuntimeCheck(),
                new WritableFolderCheck('Config folder writable', $configDir, false, true),
                new WritableFolderCheck('Cache folder', $cacheDir, true),
                new WritableFolderCheck('Log folder', $logDir, true),
                new LockingCheck($cacheDir),
            ],
            $resolve ?? static fn(string $origin): InstanceAddress => InstanceAddress::fromOrigin($origin),
            $fetchers ?? static fn(InstanceAddress $address): ServiceTokenFetcher => new GuzzleServiceTokenFetcher($address),
            // Pinned to the checked IP, like the token fetch (spec 4.10.6).
            $clients ?? static fn(InstanceAddress $address, Credential $credential): ChurchToolsClient => new GuzzleChurchToolsClient($address->apiUrl(), $credential, pin: $address),
            static fn(BackendConfig $config, ChurchToolsClient $churchTools): SelfCheck => self::selfCheck($config, $churchTools, $logger),
            $logger,
            $version,
        );
    }

    /**
     * The logger of the setup mode (spec 4.10.9). It never creates `logs/` (nothing is written before the checks pass)
     * and never throws: with a writable `logs/` it's the production logger, falling back to PHP's error log if a
     * write fails; without one it's PHP's error log alone.
     */
    public static function setupLogger(string $logFile, string $version): LoggerInterface
    {
        $dir = dirname($logFile);
        $errorLog = new ErrorLogHandler();
        $handler = is_dir($dir) && is_writable($dir)
            ? new FallbackGroupHandler([new RotatingFileHandler($logFile, 14, Logger::INFO, true, 0o600), $errorLog])
            : $errorLog;

        return self::withProcessors(new Logger('ct-pass-store', [$handler]), $version);
    }

    /**
     * The production logger: one file per day, `app-YYYY-MM-DD.log` for `app.log`, the newest 14 kept (spec 6.4).
     * Control characters (newlines included) in messages and context values are escaped as `\xNN`, so input that
     * reaches the log can't forge additional log lines. Records of level `error` and above carry the backend version.
     *
     * Monolog runs the processor pushed last first: the version is added first and then escaped with everything else.
     */
    public static function logger(string $logFile, string $level, string $version): Logger
    {
        // Person IDs and addresses are personal data: private folder and files, other webspace users can't read them.
        // Monolog would create a missing folder with 0777 and the files with the umask, so both are set here.
        $dir = dirname($logFile);
        if (!is_dir($dir)) {
            @mkdir($dir, 0o700, true);
        }
        return self::withProcessors(new Logger('ct-pass-store', [new RotatingFileHandler($logFile, 14, Logger::toMonologLevel($level), true, 0o600)]), $version);
    }

    private static function withProcessors(Logger $logger, string $version): Logger
    {
        $logger->pushProcessor(new EscapeControlCharacters());
        $logger->pushProcessor(new AddVersionToErrors($version));

        return $logger;
    }

    /**
     * An app that answers every request, including preflights, with `500 misconfigured`, the security headers and no
     * CORS headers. Used when `credentials.php` itself is broken, so nothing else can be trusted (spec 3.1).
     *
     * @return App<null>
     */
    public static function misconfigured(string $detail): App
    {
        /** @var App<null> $app */
        $app = AppFactory::create();
        $app->add(new class ($detail) implements MiddlewareInterface {
            public function __construct(private readonly string $detail) {}

            public function process(ServerRequestInterface $request, RequestHandlerInterface $handler): ResponseInterface
            {
                return ProblemResponseFactory::create(ProblemType::Misconfigured, $this->detail);
            }
        });
        $app->add(new SetupCorsMiddleware());
        $app->add(new SecurityHeadersMiddleware());

        return $app;
    }
}
