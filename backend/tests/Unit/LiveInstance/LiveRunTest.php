<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\LiveInstance;

use CtPassStore\Tests\Support\LiveInstance\LiveRun;
use CtPassStore\Tests\Support\LiveInstance\LiveSandbox;
use PHPUnit\Framework\AssertionFailedError;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * What the cleanup contract case and the load test share in a run against a live instance: entries are written with
 * the service user's token and remembered for teardown; the store check stops the run when the baseline changed or a
 * value appeared that the run didn't create; teardown removes exactly the run's values and persons and checks the
 * baseline. The rails are tested as {@see LiveRun} wires them: the same-instance check before the first call, and a
 * guarded dry run right before each cleanup apply. Nothing is sent: the ChurchTools calls and the sandbox's backend
 * and cleanup script are fakes.
 */
final class LiveRunTest extends TestCase
{
    private const SERVICE = 'service-token';
    private const ADMIN = 'admin-login-token';
    private const VALUES = FakeChurchToolsCalls::VALUES;
    private const URL = 'https://test.church.tools.invalid/api';
    private const JWT = 'jjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjjj';
    private const SETTINGS = ['requirePasswordForPasswordChange' => true];

    private const WEB_DRY = ['applied' => false, 'gone' => 2, 'deleted' => 0, 'complete' => true];
    private const WEB_APPLIED = ['applied' => true, 'gone' => 2, 'deleted' => 2, 'complete' => true];
    private const CLI_DRY = ['exit' => 0, 'output' => "would delete entry of person 501 (dry run)\nchecked 3 persons, would delete 1 entry (dry run)\n"];
    private const CLI_APPLIED = ['exit' => 0, 'output' => "deleted entry of person 501\nchecked 3 persons, deleted 1 entry\n"];

    private FakeChurchToolsCalls $ct;

    private LiveRun $run;

    private ?FakeLiveSandbox $sandbox = null;

    protected function setUp(): void
    {
        $this->ct = new FakeChurchToolsCalls();
        $this->ct->values = [3 => '{"personId":30}', 4 => '{"personId":40}'];
        $this->run = new LiveRun($this->ct, self::credentials(), self::SERVICE, self::VALUES, 2, self::SETTINGS, 'Prefix', $this->newSandbox(...));
        $this->run->entries->snapshot();
        $this->ct->calls = [];
    }

    /**
     * Stops whatever sandbox the run holds, not only the fake: if the run ever made a real one, its server and folder
     * never outlive the test.
     */
    protected function tearDown(): void
    {
        try {
            $this->run->sandbox()->stopAndRemove();
        } catch (\LogicException) {
            // No sandbox was started.
        }
        $this->sandbox?->stopAndRemove();
    }

    /**
     * @param array<string, mixed> $credentials
     */
    private function newSandbox(array $credentials, string $jwtSecret): LiveSandbox
    {
        return $this->sandbox = new FakeLiveSandbox($credentials, $jwtSecret);
    }

    private function startedSandbox(): FakeLiveSandbox
    {
        $this->run->startSandbox();
        self::assertSame($this->sandbox, $this->run->sandbox(), 'The run must use the injected sandbox.');

        return $this->sandbox ?? throw new \LogicException('No sandbox was made.');
    }

    /**
     * @return array<string, mixed>
     */
    private static function credentials(): array
    {
        return ['CT_API_URL' => self::URL, 'CT_API_TOKEN' => self::ADMIN, 'JWT_SECRET' => self::JWT, 'OAUTH_CLIENT_ID' => 'client', 'OAUTH_CLIENT_SECRET' => 'secret'];
    }

    public function testOpenChecksTheInstanceThenFindsTheCategoryAndTheSettingsAndTakesTheBaseline(): void
    {
        $ct = new FakeChurchToolsCalls();
        $ct->values = [3 => '{"personId":30}'];

        $run = LiveRun::openWith($ct, self::credentials(), self::URL . '/', self::SERVICE, 'Prefix', $this->newSandbox(...));

        self::assertSame(['GET custommodules/ctpassstore', 'GET custommodules/1/customdatacategories', 'GET ' . FakeChurchToolsCalls::SETTINGS, 'GET ' . self::VALUES], $ct->requests());
        self::assertSame([self::SERVICE], array_values(array_unique(array_column($ct->calls, 'token'))));
        self::assertSame(self::VALUES, $run->valuesPath);
        self::assertSame(2, $run->categoryId);
        self::assertSame(self::SETTINGS, $run->settings);
        self::assertSame([3 => '{"personId":30}'], $run->entries->baseline());
    }

    public function testAMismatchedInstanceStopsOpenBeforeAnyCall(): void
    {
        $ct = new FakeChurchToolsCalls();

        try {
            LiveRun::openWith($ct, self::credentials(), 'https://other.church.tools.invalid/api', self::SERVICE, 'Prefix', $this->newSandbox(...));
            self::fail('open went on with two instances.');
        } catch (AssertionFailedError $e) {
            self::assertSame('config/credentials.php and phpunit.xml must point to the same test instance.', $e->getMessage());
        }
        self::assertSame([], $ct->calls);
    }

    public function testOpenWithoutAnAdminLoginTokenStopsBeforeAnyCall(): void
    {
        $ct = new FakeChurchToolsCalls();

        try {
            LiveRun::openWith($ct, ['CT_API_TOKEN' => ''] + self::credentials(), self::URL, self::SERVICE, 'Prefix', $this->newSandbox(...));
            self::fail('open went on without an admin login token.');
        } catch (AssertionFailedError $e) {
            self::assertStringStartsWith('config/credentials.php needs CT_API_TOKEN', $e->getMessage());
        }
        self::assertSame([], $ct->calls);
    }

    public function testTheSandboxGetsTheServiceTokenAndARandomCleanupTokenThatEveryCleanupCallCarries(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->webAnswers = [self::WEB_DRY, self::WEB_APPLIED];

        self::assertTrue($sandbox->started);
        self::assertSame(self::SERVICE, $sandbox->credentials['CT_API_TOKEN']);
        self::assertMatchesRegularExpression('/^[0-9a-f]{64}$/', (string) $sandbox->credentials['CLEANUP_TOKEN']);
        self::assertSame(self::JWT, $sandbox->credentials['JWT_SECRET']);

        $this->run->webDryRun(2);
        $apply = $this->run->webApply(3);

        self::assertSame(['POST /v1/cleanup', 'POST /v1/cleanup?apply=1'], $sandbox->paths());
        self::assertSame([$sandbox->credentials['CLEANUP_TOKEN']], array_values(array_unique(array_column($sandbox->requests, 'bearer'))));
        self::assertCount(1, $apply['calls']);
    }

    public function testEachSandboxGetsItsOwnCleanupToken(): void
    {
        $first = $this->startedSandbox();
        $firstToken = $first->credentials['CLEANUP_TOKEN'];
        $first->stopAndRemove();

        $second = $this->run->startSandbox();

        self::assertNotSame($first, $second);
        self::assertNotSame($firstToken, $second->credentials['CLEANUP_TOKEN'] ?? null);
    }

    public function testAWebDryRunPlantsTheSettingsAndClearsTheCooldownBeforeTheRequest(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->webAnswers = [self::WEB_DRY];
        $sandbox->plantCooldownRecord();

        $this->run->webDryRun(2);

        self::assertSame([['settingsPlanted' => true, 'cooldownRecordPresent' => false]], $sandbox->folderAtRequest);
    }

    public function testAWebApplyPlantsTheSettingsAndClearsTheCooldownBeforeEachCallAndReportsWhatItFound(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->webAnswers = [self::WEB_DRY, ['complete' => false] + self::WEB_APPLIED, self::WEB_APPLIED];
        $this->run->webDryRun(2);
        $sandbox->plantCooldownRecord();

        $apply = $this->run->webApply(3);

        self::assertSame([true, false], $apply['cooldownRecordFound']);
        self::assertCount(2, $apply['calls']);
        self::assertSame(
            array_fill(0, 3, ['settingsPlanted' => true, 'cooldownRecordPresent' => false]),
            $sandbox->folderAtRequest,
        );
    }

    public function testAWebDryRunThatIsNotAnsweredWith200StopsTheRun(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->webAnswers = [self::WEB_DRY];
        $sandbox->statuses = [500];

        try {
            $this->run->webDryRun(2);
            self::fail('The run went on after the dry run answered 500.');
        } catch (AssertionFailedError $e) {
            self::assertStringStartsWith('POST /v{n}/cleanup: ', $e->getMessage());
            self::assertStringContainsString('500 is identical to 200', $e->getMessage());
        }
        $this->assertApplyRefused(fn() => $this->run->webApply(3));
    }

    public function testAWebApplyThatIsNotAnsweredWith200StopsTheRun(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->webAnswers = [self::WEB_DRY, ['complete' => false] + self::WEB_APPLIED, self::WEB_APPLIED];
        $sandbox->statuses = [200, 500];
        $this->run->webDryRun(2);

        try {
            $this->run->webApply(3);
            self::fail('The run went on after the apply answered 500.');
        } catch (AssertionFailedError $e) {
            self::assertStringStartsWith('POST /v{n}/cleanup?apply={n}: ', $e->getMessage());
            self::assertStringContainsString('500 is identical to 200', $e->getMessage());
        }
        self::assertCount(2, $sandbox->requests, 'No call after the failed one.');
    }

    /**
     * @return iterable<string, array{array<mixed>, string}>
     */
    public static function unguardedWebDryRuns(): iterable
    {
        yield 'incomplete' => [['complete' => false] + self::WEB_DRY, 'The web cron dry run did not complete within its deadline; stopping before the apply.'];
        yield 'more gone persons than the run made gone' => [['gone' => 3] + self::WEB_DRY, 'The cleanup would delete the entries of 3 gone persons, more than the 2 this run made gone; stopping before the apply.'];
    }

    /**
     * @param array<mixed> $dryRun
     */
    #[DataProvider('unguardedWebDryRuns')]
    public function testAWebDryRunThatFailsTheGuardRefusesTheApplyAndNothingIsApplied(array $dryRun, string $reason): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->webAnswers = [$dryRun, self::WEB_APPLIED];

        try {
            $this->run->webDryRun(2);
            self::fail('The dry run passed the guard.');
        } catch (AssertionFailedError $e) {
            self::assertSame($reason, $e->getMessage());
        }
        $this->assertApplyRefused(fn() => $this->run->webApply(3));
        self::assertSame(['POST /v1/cleanup'], $sandbox->paths());
    }

    public function testAFailedWebDryRunAfterAGuardedOneDoesNotUnlockTheApply(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->webAnswers = [self::WEB_DRY, ['complete' => false] + self::WEB_DRY, self::WEB_APPLIED];

        $this->run->webDryRun(2);
        try {
            $this->run->webDryRun(2);
            self::fail('The incomplete dry run passed the guard.');
        } catch (AssertionFailedError) {
        }
        $this->assertApplyRefused(fn() => $this->run->webApply(3));
        self::assertSame(['POST /v1/cleanup', 'POST /v1/cleanup'], $sandbox->paths());
    }

    public function testAGuardedWebDryRunUnlocksExactlyOneApply(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->webAnswers = [self::WEB_DRY, self::WEB_APPLIED, self::WEB_APPLIED];

        $this->run->webDryRun(2);
        $this->run->webApply(3);
        $this->assertApplyRefused(fn() => $this->run->webApply(3));
        self::assertSame(['POST /v1/cleanup', 'POST /v1/cleanup?apply=1'], $sandbox->paths());
    }

    public function testACliDryRunNamingAPersonTheRunDidNotMakeGoneRefusesTheApplyAndNothingIsApplied(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->cliAnswers = [self::CLI_DRY, self::CLI_APPLIED];

        try {
            $this->run->cliCleanup(false, [502]);
            self::fail('The dry run passed the guard.');
        } catch (AssertionFailedError $e) {
            self::assertSame("The cleanup would delete the entries of persons this run didn't make gone (501); stopping before the apply.", $e->getMessage());
        }
        $this->assertApplyRefused(fn() => $this->run->cliCleanup(true, [502]));
        self::assertSame([[]], $sandbox->scriptRuns);
    }

    public function testAFailedCliDryRunAfterAGuardedOneDoesNotUnlockTheApply(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->cliAnswers = [self::CLI_DRY, ['exit' => 2] + self::CLI_DRY, self::CLI_APPLIED];

        $this->run->cliCleanup(false, [501]);
        try {
            $this->run->cliCleanup(false, [501]);
            self::fail('The failed dry run passed the guard.');
        } catch (AssertionFailedError) {
        }
        $this->assertApplyRefused(fn() => $this->run->cliCleanup(true, [501]));
        self::assertSame([[], []], $sandbox->scriptRuns);
    }

    public function testAGuardedCliDryRunUnlocksExactlyOneApply(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->cliAnswers = [self::CLI_DRY, self::CLI_APPLIED, self::CLI_APPLIED];

        $this->run->cliCleanup(false, [501]);
        self::assertSame(0, $this->run->cliCleanup(true, [501])['exit']);
        $this->assertApplyRefused(fn() => $this->run->cliCleanup(true, [501]));
        self::assertSame([[], ['--apply']], $sandbox->scriptRuns);
    }

    public function testAGuardedCliDryRunDoesNotUnlockTheWebApply(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->cliAnswers = [self::CLI_DRY];
        $sandbox->webAnswers = [self::WEB_APPLIED];

        $this->run->cliCleanup(false, [501]);

        $this->assertApplyRefused(fn() => $this->run->webApply(3));
        self::assertSame([], $sandbox->paths());
    }

    public function testAGuardedWebDryRunDoesNotUnlockTheCliApply(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->webAnswers = [self::WEB_DRY];
        $sandbox->cliAnswers = [self::CLI_APPLIED];

        $this->run->webDryRun(2);

        $this->assertApplyRefused(fn() => $this->run->cliCleanup(true, [501]));
        self::assertSame([], $sandbox->scriptRuns);
    }

    private function assertApplyRefused(\Closure $apply): void
    {
        try {
            $apply();
            self::fail('The apply ran without a guarded dry run right before it.');
        } catch (\LogicException $e) {
            self::assertSame('Run the guarded dry run right before the apply.', $e->getMessage());
        }
    }

    public function testAnEntryIsWrittenWithTheServiceTokenAndRemembered(): void
    {
        $id = $this->run->createEntry(60, 'ciphertext');

        self::assertSame(['POST ' . self::VALUES], $this->ct->requests());
        self::assertSame(self::SERVICE, $this->ct->calls[0]['token']);
        self::assertSame(['dataCategoryId' => 2, 'value' => '{"personId":60,"secondaryPwd":"ciphertext"}'], $this->ct->calls[0]['json']);
        self::assertSame([3 => 30, 4 => 40, $id => 60], $this->run->store());
    }

    public function testAnEntryWriteAnsweringTheIdOfABaselineValueStopsTheRun(): void
    {
        $this->ct->valueCreateId = 3;

        try {
            $this->run->createEntry(60, 'ciphertext');
            self::fail('The run went on after ChurchTools answered the ID of a baseline value.');
        } catch (AssertionFailedError $e) {
            self::assertStringStartsWith('ChurchTools answered the ID of a baseline value.', $e->getMessage());
        }

        $teardown = $this->run->teardown();

        self::assertSame(0, $teardown['deletedValues'], 'A baseline value is never remembered for teardown.');
        self::assertSame([3, 4], array_keys($this->ct->values));
    }

    public function testAFailedEntryWriteStopsTheRun(): void
    {
        $this->ct->valueCreateStatus = 500;

        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('Creating an entry failed with 500.');
        $this->run->createEntry(60, 'ciphertext');
    }

    public function testTheStoreCheckStopsWhenABaselineValueChanged(): void
    {
        $this->ct->values[3] = '{"personId":30,"secondaryPwd":"x"}';

        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('Baseline value 3 changed by someone else; stopping.');
        $this->run->store();
    }

    public function testTheStoreCheckStopsWhenABaselineValueDisappeared(): void
    {
        unset($this->ct->values[4]);

        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('Baseline value 4 disappeared; stopping.');
        $this->run->store();
    }

    public function testTheStoreCheckStopsOnAValueOfSomeoneElseThatTheRunDidNotCreate(): void
    {
        $this->ct->values[9] = '{"personId":90}';

        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage("Value 9 appeared that this run didn't create; stopping.");
        $this->run->store([60]);
    }

    public function testTheStoreCheckAdoptsAValueTheBackendCreatedForOneOfTheRunsPersons(): void
    {
        $persons = $this->run->persons->create(1);
        $this->ct->values[9] = '{"personId":' . $persons[0] . '}';
        $this->ct->values[10] = '{"personId":60}';

        self::assertSame([3 => 30, 4 => 40, 9 => $persons[0], 10 => 60], $this->run->store([60]));

        $this->run->teardown();
        self::assertSame([3, 4], array_keys($this->ct->values));
    }

    public function testTeardownRemovesTheSandbox(): void
    {
        $folder = $this->startedSandbox()->folder;
        self::assertDirectoryExists($folder);

        $teardown = $this->run->teardown();

        self::assertDirectoryDoesNotExist($folder);
        self::assertTrue($teardown['sandboxRemoved']);
        self::assertTrue($teardown['verified']);
    }

    public function testTeardownReportsASandboxFolderThatSurvivesAsNotRemoved(): void
    {
        $sandbox = $this->startedSandbox();
        $sandbox->keepFolder = true;

        try {
            $teardown = $this->run->teardown();
            self::assertDirectoryExists($sandbox->folder);
            self::assertFalse($teardown['sandboxRemoved']);
        } finally {
            $sandbox->keepFolder = false;
        }
    }

    public function testTeardownAlsoRemovesTheValuesOfThePersonsItIsGiven(): void
    {
        $this->ct->values[9] = '{"personId":60}';
        $this->ct->values[10] = '{"personId":70}';

        $teardown = $this->run->teardown([60]);

        self::assertSame([3, 4, 10], array_keys($this->ct->values));
        self::assertSame(1, $teardown['deletedValues']);
    }

    public function testTeardownRemovesExactlyTheRunsValuesAndPersonsAndVerifiesTheBaseline(): void
    {
        [$gone, $active] = $this->run->persons->create(2);
        $this->run->createEntry($gone, 'a');
        $this->run->createEntry($active, 'b');
        $this->ct->values[9] = '{"personId":90}';
        $this->run->persons->archive([$gone]);

        $teardown = $this->run->teardown();

        self::assertSame([3, 4, 9], array_keys($this->ct->values));
        self::assertSame([7], array_keys($this->ct->people));
        self::assertSame(2, $teardown['deletedValues']);
        self::assertSame(2, $teardown['deletedPersons']);
        self::assertTrue($teardown['sandboxRemoved'], 'No sandbox was started.');
        self::assertFalse($teardown['verified'], 'A value of someone else is left over.');
        self::assertSame(['value 9 is left over'], $teardown['differences']);
        self::assertSame([], $teardown['errors']);
    }

    public function testTeardownOfAnUntouchedRunVerifiesTheBaseline(): void
    {
        $teardown = $this->run->teardown();

        self::assertTrue($teardown['verified']);
        self::assertSame(2, $teardown['finalCount']);
        self::assertSame(['GET ' . self::VALUES, 'GET ' . self::VALUES], $this->ct->requests());
    }

    public function testTheWebCronIsNeverAppliedWithoutAGuardedDryRunBeforeIt(): void
    {
        $this->expectException(\LogicException::class);
        $this->expectExceptionMessage('Run the guarded dry run right before the apply.');
        $this->run->webApply(3);
    }

    public function testTheCliIsNeverAppliedWithoutAGuardedDryRunBeforeIt(): void
    {
        $this->expectException(\LogicException::class);
        $this->expectExceptionMessage('Run the guarded dry run right before the apply.');
        $this->run->cliCleanup(true, [501]);
    }

    public function testAServiceCallForTimingStopsTheRunWhenItFails(): void
    {
        self::assertSame(200, $this->run->serviceCall('GET', 'persons/7')['status']);

        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('GET persons/{n} answered 404.');
        $this->run->serviceCall('GET', 'persons/999');
    }

    public function testTheTeardownReportNamesTheLabelAndShoutsWhenTheBaselineIsNotVerified(): void
    {
        $verified = $this->run->teardown();
        self::assertSame("\n[Label] teardown: " . json_encode($verified) . "\n", LiveRun::teardownReport('Label', $verified));

        $failed = ['verified' => false] + $verified;
        self::assertStringEndsWith(
            "\n[Label] !!! TEARDOWN VERIFICATION FAILED: passwordStore doesn't equal the baseline. Check it by hand. !!!\n",
            LiveRun::teardownReport('Label', $failed),
        );
    }
}
