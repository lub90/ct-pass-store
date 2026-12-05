<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\LiveInstance;

use CtPassStore\Tests\Support\LiveInstance\LiveRun;
use PHPUnit\Framework\AssertionFailedError;
use PHPUnit\Framework\TestCase;

/**
 * What the cleanup contract case and the load test share in a run against a live instance: entries are written with
 * the service user's token and remembered for teardown; the store check stops the run when the baseline changed or a
 * value appeared that the run didn't create; teardown removes exactly the run's values and persons and checks the
 * baseline. Nothing is sent: the ChurchTools calls are a fake.
 */
final class LiveRunTest extends TestCase
{
    private const SERVICE = 'service-token';
    private const ADMIN = 'admin-login-token';
    private const VALUES = FakeChurchToolsCalls::VALUES;

    private FakeChurchToolsCalls $ct;

    private LiveRun $run;

    protected function setUp(): void
    {
        $this->ct = new FakeChurchToolsCalls();
        $this->ct->values = [3 => '{"personId":30}', 4 => '{"personId":40}'];
        $this->run = new LiveRun($this->ct, ['CT_API_TOKEN' => self::ADMIN, 'JWT_SECRET' => str_repeat('j', 64)], self::SERVICE, self::VALUES, 2, [], 'Prefix');
        $this->run->entries->snapshot();
        $this->ct->calls = [];
    }

    public function testAnEntryIsWrittenWithTheServiceTokenAndRemembered(): void
    {
        $id = $this->run->createEntry(60, 'ciphertext');

        self::assertSame(['POST ' . self::VALUES], $this->ct->requests());
        self::assertSame(self::SERVICE, $this->ct->calls[0]['token']);
        self::assertSame(['dataCategoryId' => 2, 'value' => '{"personId":60,"secondaryPwd":"ciphertext"}'], $this->ct->calls[0]['json']);
        self::assertSame([3 => 30, 4 => 40, $id => 60], $this->run->store());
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
        self::assertTrue($teardown['sandboxRemoved']);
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
