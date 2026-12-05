<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Api;

use CtPassStore\Http\Problem\ProblemType;
use CtPassStore\Infrastructure\ChurchTools\Exception\NotFoundException;
use CtPassStore\Infrastructure\ChurchTools\Exception\ServiceCredentialRejectedException;
use CtPassStore\Infrastructure\ChurchTools\Exception\UnavailableException;
use CtPassStore\Infrastructure\Kv\KvSchema;

/**
 * `GET /v1/test`: the admin self-check and its local checks (spec 4.8; catalog TS-01 to TS-07).
 */
final class SelfCheckApiTest extends ApiTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $this->churchTools->setOAuthClient(self::OAUTH_CLIENT_ID, self::OAUTH_CLIENT_SECRET);
    }

    /**
     * Asserts 207 with this check failing; others may fail as a consequence (no persons right also stops the admin lookup).
     */
    private function assertFails(string $name, \Psr\Http\Message\ResponseInterface $response): void
    {
        self::assertSame(207, $response->getStatusCode(), (string) $response->getBody());
        self::assertSame('fail', $this->checks($response)[$name]['status']);
    }

    /**
     * @return array<string, array<string, mixed>> the tests of the response by name
     */
    private function checks(\Psr\Http\Message\ResponseInterface $response): array
    {
        $byName = [];
        foreach ($this->json($response)['tests'] as $test) {
            $byName[$test['name']] = $test;
        }

        return $byName;
    }

    /**
     * Asserts 207 with exactly this check failing.
     */
    private function assertOnlyFails(string $name, \Psr\Http\Message\ResponseInterface $response): void
    {
        self::assertSame(207, $response->getStatusCode(), (string) $response->getBody());
        $failed = array_keys(array_filter($this->checks($response), static fn(array $t): bool => $t['status'] === 'fail'));
        self::assertSame([$name], $failed);
    }

    /** TS-01 */
    public function testAdminGets200WithVersion(): void
    {
        $response = $this->request('GET', '/v1/test', self::ADMIN);

        self::assertSame(200, $response->getStatusCode(), (string) $response->getBody());
        $body = $this->json($response);
        self::assertSame('0.1.0+test', $body['version']);
        self::assertIsString($body['summary']);
        self::assertSame(
            ['Credentials file', 'Log folder', 'Cache folder', 'OAuth and token configuration', 'Settings', 'access', 'Public key', 'Password store readable', 'Service user rights', 'Service user write rights', 'OAuth client', 'Web cron token', 'OPcache', 'Tuning'],
            array_keys($this->checks($response)),
        );
        foreach ($this->checks($response) as $name => $test) {
            self::assertSame('ok', $test['status'], $name . ': ' . $test['message']);
        }
    }

    public function testNormalUserGets403(): void
    {
        $this->assertProblem(ProblemType::Forbidden, $this->request('GET', '/v1/test', self::USER));
    }

    /** AG-06 */
    public function testTheAdminGateReadsTheTokenClaim(): void
    {
        $asAdmin = ['Authorization' => 'Bearer ' . $this->tokenOf(self::USER, admin: true)];
        $notAdmin = ['Authorization' => 'Bearer ' . $this->tokenOf(self::ADMIN, admin: false)];

        self::assertSame(200, $this->request('GET', '/v1/test', headers: $asAdmin)->getStatusCode(), 'Any person with admin: true.');
        // Naming the person in an old adminUsers setting would not count either (AG-06); only the claim does.
        $this->assertProblem(ProblemType::Forbidden, $this->request('GET', '/v1/test', headers: $notAdmin));
    }

    /** TS-05 */
    public function testMachineClientGets403(): void
    {
        $this->assertProblem(ProblemType::Forbidden, $this->request('GET', '/v1/test', self::READER_CLIENT));
    }

    /** TS-02 */
    public function testBrokenSettingsAreReportedAs207(): void
    {
        // An admin can only get here with valid settings; a broken public key is the reachable failure.
        $this->setPublicKey('not a key');

        $this->assertOnlyFails('Public key', $this->request('GET', '/v1/test', self::ADMIN));
    }

    public function testRequiresAuthentication(): void
    {
        $this->assertProblem(ProblemType::MissingToken, $this->request('GET', '/v1/test'));
    }

    public function testCredentialsReadableByOthersFails(): void
    {
        chmod($this->credentialsPath, 0o604);

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $this->assertOnlyFails('Credentials file', $response);
        self::assertStringNotContainsString($this->credentialsPath, (string) $response->getBody());
    }

    public function testGroupReadableCredentialsPass(): void
    {
        chmod($this->credentialsPath, 0o640);

        self::assertSame(200, $this->request('GET', '/v1/test', self::ADMIN)->getStatusCode());
    }

    /** CF-07 */
    public function testALeftoverCorsKeyIsANoteOnTheCredentialsCheck(): void
    {
        $config = new \CtPassStore\Config\BackendConfig('https://example.church.tools/api', 'service-token', $this->credentialsPath, $this->cacheDir, self::OAUTH_CLIENT_ID, self::OAUTH_CLIENT_SECRET, self::JWT_SECRET, corsKeyLeftover: true);

        $result = \CtPassStore\Kernel::selfCheck($config, $this->churchTools, new \Psr\Log\NullLogger())->run();
        $credentials = array_values(array_filter($result['tests'], static fn(array $t): bool => $t['name'] === 'Credentials file'))[0];

        self::assertSame('ok', $credentials['status']);
        self::assertStringEndsWith('The key CORS is no longer used and can be deleted.', $credentials['message']);
    }

    public function testUnwritableLogFolderFails(): void
    {
        chmod($this->logDir, 0o500);

        $this->assertOnlyFails('Log folder', $this->request('GET', '/v1/test', self::ADMIN));
    }

    public function testMissingLogFolderFails(): void
    {
        rmdir($this->logDir);

        $this->assertOnlyFails('Log folder', $this->request('GET', '/v1/test', self::ADMIN));
        mkdir($this->logDir, 0o700);
    }

    public function testCacheFolderWritableByOthersFails(): void
    {
        mkdir($this->cacheDir, 0o700);
        chmod($this->cacheDir, 0o770 | 0o002);

        $this->assertOnlyFails('Cache folder', $this->request('GET', '/v1/test', self::ADMIN));
    }

    public function testCacheFileLimitFails(): void
    {
        mkdir($this->cacheDir, 0o700);
        for ($i = 0; $i <= 10000; $i++) {
            touch($this->cacheDir . '/filler-' . $i);
        }

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $this->assertOnlyFails('Cache folder', $response);
        self::assertStringContainsString('files', $this->checks($response)['Cache folder']['message']);
        foreach (glob($this->cacheDir . '/filler-*') ?: [] as $file) {
            unlink($file);
        }
    }

    public function testCacheFolderReportsFileCount(): void
    {
        $response = $this->request('GET', '/v1/test', self::ADMIN);

        self::assertMatchesRegularExpression('/\d+ files/', $this->checks($response)['Cache folder']['message']);
    }

    public function testShortJwtSecretFails(): void
    {
        // The configuration is validated at startup; the check also covers a config built another way.
        $config = new \CtPassStore\Config\BackendConfig('https://example.church.tools/api', 'service-token', $this->credentialsPath, $this->cacheDir, self::OAUTH_CLIENT_ID, self::OAUTH_CLIENT_SECRET, 'short');

        $result = (new \CtPassStore\Infrastructure\SelfCheck\OAuthConfigurationCheck($config))->run();

        self::assertFalse($result->ok);
        self::assertStringNotContainsString('short', $result->message);
    }

    /** TS-04 */
    public function testResponseHasNoSecretsOrAbsolutePaths(): void
    {
        chmod($this->credentialsPath, 0o604);
        chmod($this->logDir, 0o500);

        $body = (string) $this->request('GET', '/v1/test', self::ADMIN)->getBody();

        foreach (['JWT_SECRET=', self::JWT_SECRET, self::OAUTH_CLIENT_SECRET, 'service-token', sys_get_temp_dir()] as $forbidden) {
            self::assertStringNotContainsString($forbidden, $body);
        }
    }

    /** TS-02: a disabled machine client is reported by its id. */
    public function testDisabledMachineClientIsReportedByClientId(): void
    {
        $this->setSettings(['machineClients' => [['id' => 'radius-door', 'name' => 'Door', 'publicKeys' => [], 'permissions' => ['entries:read'], 'createdAt' => '2026-11-01']]]);

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $this->assertOnlyFails('Settings', $response);
        self::assertStringContainsString('radius-door', $this->checks($response)['Settings']['message']);
    }

    /** TS-02: an unknown permission is reported by client id and value. */
    public function testUnknownPermissionIsReportedByClientAndValue(): void
    {
        $this->setSettings(['machineClients' => [['id' => 'radius-door', 'name' => 'Door', 'publicKeys' => [$this->machinePublicKey(self::READER_CLIENT)], 'permissions' => ['entries:write'], 'createdAt' => '2026-11-01']]]);

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $this->assertOnlyFails('Settings', $response);
        $message = $this->checks($response)['Settings']['message'];
        self::assertStringContainsString('radius-door', $message);
        self::assertStringContainsString('entries:write', $message);
    }

    /** The checks bypass the cache, so a fix shows at once (controller ruling). */
    public function testSettingsFixedInChurchToolsShowWithoutWaitingForTheCache(): void
    {
        $this->setSettings(['machineClients' => [['id' => 'radius-door', 'name' => 'Door', 'publicKeys' => [], 'permissions' => [], 'createdAt' => '2026-11-01']]]);
        $this->assertOnlyFails('Settings', $this->request('GET', '/v1/test', self::ADMIN));

        // Changed in ChurchTools only; the cache entries of the first request are still there.
        $categoryId = $this->categoryIds[KvSchema::ACCESS_CATEGORY];
        $this->churchTools->clearValues($categoryId);
        $this->churchTools->seedValue($categoryId, json_encode([KvSchema::ACCESS_GROUPS => [KvSchema::GROUP_ADMINS => [KvSchema::GROUP_ID => 12]], KvSchema::ACCESS_MACHINE_CLIENTS => []], JSON_THROW_ON_ERROR));

        self::assertSame(200, $this->request('GET', '/v1/test', self::ADMIN)->getStatusCode());
    }

    /** TS-02 */
    public function testUnreadablePasswordStoreFails(): void
    {
        $this->churchTools->failNextRead($this->categoryIds[KvSchema::PASSWORD_CATEGORY], new NotFoundException('GET customdatavalues: ChurchTools answered 404.'));

        $this->assertOnlyFails('Password store readable', $this->request('GET', '/v1/test', self::ADMIN));
    }

    /** TS-03 */
    public function testAServiceUserWithAdministrativeRightsFails(): void
    {
        $this->churchTools->setServiceUserPermissions($this->serviceUserPermissions() + ['churchcore' => ['administer settings' => true]]);

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $this->assertOnlyFails('Service user rights', $response);
        self::assertStringContainsString('administer settings', $this->checks($response)['Service user rights']['message']);
    }

    /** TS-03 */
    public function testAServiceUserWithWriteAccessBeyondThePasswordStoreFails(): void
    {
        $this->churchTools->setServiceUserPermissions($this->serviceUserPermissions(['edit custom data' => [$this->categoryIds[KvSchema::PASSWORD_CATEGORY], $this->categoryIds[KvSchema::SETTINGS_CATEGORY]]]));

        $this->assertOnlyFails('Service user rights', $this->request('GET', '/v1/test', self::ADMIN));
    }

    /** TS-14 */
    public function testServiceUserWithoutWriteRightsFails(): void
    {
        $this->churchTools->setServiceUserPermissions($this->serviceUserPermissions(['delete custom data' => []]));

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $this->assertOnlyFails('Service user write rights', $response);
        self::assertStringContainsString('delete custom data', $this->checks($response)['Service user write rights']['message']);
    }

    /** TS-08 */
    public function testMissingPersonsRightFailsAndNamesTheParts(): void
    {
        $this->churchTools->setServiceUserPermissions([]);

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $this->assertFails('Service user rights', $response);
        self::assertSame(
            "The service user can't read persons (missing: churchdb view, churchdb view archive, churchdb view hidden persons, churchdb view alldata for department 1); the cleanup job and the existence checks need it (see docs/configuration.md).",
            $this->checks($response)['Service user rights']['message'],
        );
    }

    /** TS-08 */
    public function testMissingPersonsRightAndAdministrativeRightsAreReportedTogether(): void
    {
        $this->churchTools->setServiceUserPermissions(['churchcore' => ['administer settings' => true]]);

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $this->assertFails('Service user rights', $response);
        $message = $this->checks($response)['Service user rights']['message'];
        self::assertStringContainsString("can't read persons (missing: churchdb view,", $message);
        self::assertStringContainsString('more rights than needed: administer settings', $message);
    }

    /** TS-08 */
    public function testPersonsRightIsMissingForADepartmentWithoutViewAlldata(): void
    {
        $this->churchTools->setPersonDepartments([1, 2]);

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $this->assertFails('Service user rights', $response);
        self::assertStringContainsString('(missing: churchdb view alldata for department 2)', $this->checks($response)['Service user rights']['message']);
    }

    /** TS-08 */
    public function testRightsOkMessage(): void
    {
        self::assertSame(
            'The service user has no administrative rights, writes to passwordStore only and can read persons.',
            $this->checks($this->request('GET', '/v1/test', self::ADMIN))['Service user rights']['message'],
        );
    }

    /** TS-08 */
    public function testDepartmentsThatCannotBeReadFailTheRightsCheck(): void
    {
        $this->churchTools->failNext('personDepartmentIds', new UnavailableException('GET departments: ChurchTools is unreachable.'));

        $this->assertOnlyFails('Service user rights', $this->request('GET', '/v1/test', self::ADMIN));
    }

    /** AG-08 */
    public function testAccessCheckIsOkAndNamesTheAdminGroup(): void
    {
        self::assertSame('The service user can read access; the admin group is 12.', $this->checks($this->request('GET', '/v1/test', self::ADMIN))['access']['message']);
    }

    /**
     * AG-08: the measured case is a 403 on the values (category readable, values not); a 404 is the same finding.
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('unreadableAccess')]
    public function testUnreadableAccessFails(\Throwable $failure): void
    {
        // The Settings check reads access first, then this check.
        foreach ([1, 2] as $read) {
            $this->churchTools->failNextRead($this->categoryIds[KvSchema::ACCESS_CATEGORY], $failure);
        }

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $this->assertFails('access', $response);
        self::assertStringContainsString("can't read the category access", $this->checks($response)['access']['message']);
    }

    /**
     * @return iterable<string, array{\Throwable}>
     */
    public static function unreadableAccess(): iterable
    {
        yield '403 on the values' => [new ServiceCredentialRejectedException('GET customdatavalues: ChurchTools answered 403.')];
        yield '404 on the values' => [new NotFoundException('GET customdatavalues: ChurchTools answered 404.')];
    }

    /** AG-08 */
    public function testAnInvalidGroupIdFails(): void
    {
        $this->setAccess([KvSchema::ACCESS_GROUPS => [KvSchema::GROUP_ADMINS => [KvSchema::GROUP_ID => 0]]]);

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        // The Settings check reports the same finding for the settings and access as a whole.
        $this->assertFails('access', $response);
        self::assertStringContainsString('groups.admins.groupId is missing or not a positive integer', $this->checks($response)['access']['message']);
    }

    /** TS-11 */
    public function testCleanupTokenAbsentMeansTheEndpointIsOff(): void
    {
        $check = $this->checks($this->request('GET', '/v1/test', self::ADMIN))['Web cron token'];

        self::assertSame('ok', $check['status']);
        self::assertSame('The web-cron endpoint is off.', $check['message']);
    }

    /** TS-11 */
    public function testShortCleanupTokenFailsWithoutPrintingIt(): void
    {
        $this->cleanupToken = 'short-token-value';

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $this->assertOnlyFails('Web cron token', $response);
        self::assertSame('CLEANUP_TOKEN must have at least 43 characters; the web-cron endpoint stays off until it\'s fixed.', $this->checks($response)['Web cron token']['message']);
        self::assertStringNotContainsString('short-token-value', (string) $response->getBody());
    }

    /** TS-11 */
    public function testUsableCleanupTokenMeansTheEndpointIsOn(): void
    {
        $this->cleanupToken = str_repeat('c', 64);

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        self::assertSame(200, $response->getStatusCode(), (string) $response->getBody());
        self::assertSame('The web-cron endpoint is on.', $this->checks($response)['Web cron token']['message']);
        self::assertStringNotContainsString(str_repeat('c', 64), (string) $response->getBody());
    }

    /**
     * Security M3: the OPcache check is registered for admins and has the shape of every check. Which messages it can
     * give (and that they hold no host details) is pinned in OpcacheCheckTest.
     */
    public function testTheOpcacheCheckIsRegisteredAndNeverFails(): void
    {
        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $check = $this->checks($response)['OPcache'];
        self::assertSame('ok', $check['status'], 'OPcache is optional, so the check never fails.');
        self::assertContains($check['message'], \CtPassStore\Tests\Unit\Infrastructure\SelfCheck\OpcacheCheckTest::MESSAGES);
        self::assertSame(['name', 'status', 'message'], array_keys($check));
    }

    public function testTuningCheckSaysAllDefaults(): void
    {
        $check = $this->checks($this->request('GET', '/v1/test', self::ADMIN))['Tuning'];

        self::assertSame('ok', $check['status']);
        self::assertSame('All values are defaults.', $check['message']);
    }

    public function testTuningCheckListsOverrides(): void
    {
        $this->tuning = \CtPassStore\Config\Tuning::fromArray(['CT_TIMEOUT_SECONDS' => 10, 'PERSON_CACHE_SECONDS' => 300]);

        $check = $this->checks($this->request('GET', '/v1/test', self::ADMIN))['Tuning'];

        self::assertSame('ok', $check['status']);
        self::assertSame('Changed in config/tuning.php: CT_TIMEOUT_SECONDS=10 (default 5), PERSON_CACHE_SECONDS=300 (default 600).', $check['message']);
    }

    /** Security M3: the OPcache status is for admins only. */
    public function testNonAdminsGetNoOpcacheStatus(): void
    {
        $notAdmin = ['Authorization' => 'Bearer ' . $this->tokenOf(self::ADMIN, admin: false)];
        foreach (['user' => $this->request('GET', '/v1/test', self::USER), 'admin: false' => $this->request('GET', '/v1/test', headers: $notAdmin), 'machine client' => $this->request('GET', '/v1/test', self::READER_CLIENT)] as $caller => $response) {
            $body = (string) $response->getBody();

            self::assertSame(403, $response->getStatusCode(), $caller);
            self::assertStringNotContainsStringIgnoringCase('opcache', $body, $caller);
            self::assertStringNotContainsString('validate_timestamps', $body, $caller);
        }
    }

    /** TS-02 */
    public function testRejectedOAuthClientFails(): void
    {
        $this->churchTools->setOAuthClient(self::OAUTH_CLIENT_ID, 'another-secret');

        $response = $this->request('GET', '/v1/test', self::ADMIN);

        $this->assertOnlyFails('OAuth client', $response);
        self::assertStringContainsString('client ID or secret rejected', $this->checks($response)['OAuth client']['message']);
        self::assertStringNotContainsString(self::OAUTH_CLIENT_SECRET, (string) $response->getBody());
    }

    public function testOAuthClientCheckFailsWithTheReasonWhenChurchToolsIsDown(): void
    {
        $this->churchTools->failNext('exchangeAuthorizationCode', new UnavailableException('POST oauth/access_token: ChurchTools is unreachable (ConnectException).'));

        $this->assertOnlyFails('OAuth client', $this->request('GET', '/v1/test', self::ADMIN));
    }

    /** The check sends a made-up code with the configured redirect URI and prints no ciphertext. */
    public function testOAuthCheckUsesAMadeUpCodeAndNoCiphertextIsPrinted(): void
    {
        $body = (string) $this->request('GET', '/v1/test', self::ADMIN)->getBody();

        $exchange = array_values(array_filter($this->churchTools->calls(), static fn(array $c): bool => $c['method'] === 'exchangeAuthorizationCode'));
        self::assertCount(1, $exchange);
        self::assertSame('https://example.church.tools/ccm/ctpassstore/', $exchange[0]['args'][1]);
        self::assertDoesNotMatchRegularExpression('~[A-Za-z0-9+/]{300,}~', $body);
    }

    /**
     * @return list<array<string, mixed>> the values with the reserved personId 0 in the fake KV store
     */
    private function selfTestValues(): array
    {
        return array_values(array_filter(
            $this->storedEntries(),
            static fn(array $entry): bool => ($entry[KvSchema::ENTRY_PERSON_ID] ?? null) === 0,
        ));
    }

    /** TS-06 */
    public function testWriteUsesReservedPersonZeroAndCleansUp(): void
    {
        $this->seedEntry(self::USER, 'cmVhbA==');
        $before = $this->storedEntries();

        $response = $this->request('GET', '/v1/test?write=1', self::ADMIN);

        self::assertSame(200, $response->getStatusCode(), (string) $response->getBody());
        self::assertSame('ok', $this->checks($response)['Write round trip']['status']);
        $writes = array_values(array_filter(
            $this->churchTools->calls(),
            static fn(array $call): bool => $call['method'] === 'createValue',
        ));
        self::assertCount(1, $writes);
        $created = json_decode((string) $writes[0]['args'][2], true);
        self::assertSame(0, $created[KvSchema::ENTRY_PERSON_ID]);
        self::assertNotSame('', $created[KvSchema::ENTRY_CIPHERTEXT]);
        self::assertStringNotContainsString($created[KvSchema::ENTRY_CIPHERTEXT], (string) $response->getBody());
        self::assertSame([], $this->selfTestValues());
        self::assertSame($before, $this->storedEntries());
    }

    /** TS-06 */
    public function testWithoutWriteNothingIsWritten(): void
    {
        foreach (['/v1/test', '/v1/test?write=0', '/v1/test?write=true', '/v1/test?write=1&write=0', '/v1/test?write'] as $path) {
            $response = $this->request('GET', $path, self::ADMIN);

            self::assertArrayNotHasKey('Write round trip', $this->checks($response), $path);
        }
        self::assertSame(0, $this->churchTools->writeCount());
    }

    /** TS-06 */
    public function testDeletedEvenWhenReadBackFails(): void
    {
        $this->seedEntry(self::USER, 'cmVhbA==');
        $before = $this->storedEntries();
        $this->churchTools->failReadAfterNextCreate($this->categoryIds[KvSchema::PASSWORD_CATEGORY], new UnavailableException('ChurchTools is down.'));

        $response = $this->request('GET', '/v1/test?write=1', self::ADMIN);

        self::assertSame(207, $response->getStatusCode(), (string) $response->getBody());
        $check = $this->checks($response)['Write round trip'];
        self::assertSame('fail', $check['status']);
        self::assertStringContainsString('write round trip failed', $check['message']);
        self::assertSame(1, $this->churchTools->countCalls(['createValue']));
        self::assertSame(1, $this->churchTools->countCalls(['deleteValue']));
        self::assertSame([], $this->selfTestValues());
        self::assertSame($before, $this->storedEntries());
    }

    /** TS-06, TS-07 */
    public function testFailedDeleteIsReportedAndTheNextRunRemovesIt(): void
    {
        $this->churchTools->failNext('deleteValue', new UnavailableException('ChurchTools is down.'));

        $response = $this->request('GET', '/v1/test?write=1', self::ADMIN);

        self::assertSame(207, $response->getStatusCode(), (string) $response->getBody());
        $check = $this->checks($response)['Write round trip'];
        self::assertSame('fail', $check['status']);
        self::assertStringContainsString('The test value could not be deleted again', $check['message']);
        self::assertCount(1, $this->selfTestValues());

        $next = $this->request('GET', '/v1/test?write=1', self::ADMIN);

        self::assertSame(200, $next->getStatusCode(), (string) $next->getBody());
        self::assertSame([], $this->selfTestValues());
    }

    /** TS-07 */
    public function testLeftoverIsRemovedByTheNextRun(): void
    {
        $this->seedEntry(0, 'bGVmdG92ZXI=');
        $this->seedEntry(self::USER, 'cmVhbA==');

        // Until then it disturbs nobody (ST-22).
        self::assertSame(200, $this->request('GET', '/v1/test', self::ADMIN)->getStatusCode());
        self::assertCount(1, $this->selfTestValues());

        $response = $this->request('GET', '/v1/test?write=1', self::ADMIN);

        self::assertSame(200, $response->getStatusCode(), (string) $response->getBody());
        self::assertSame([], $this->selfTestValues());
        self::assertCount(1, $this->storedEntries());
    }
}
