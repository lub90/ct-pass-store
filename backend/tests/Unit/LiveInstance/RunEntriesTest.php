<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\LiveInstance;

use CtPassStore\Tests\Support\LiveInstance\RunEntries;
use PHPUnit\Framework\AssertionFailedError;
use PHPUnit\Framework\TestCase;

/**
 * The values of a category that existed before a run against a live instance (the baseline) are never deleted;
 * teardown deletes exactly the values the run created, and the check afterwards reports any baseline value that
 * changed or is missing and any value left over. Nothing is sent: the ChurchTools calls are a fake.
 */
final class RunEntriesTest extends TestCase
{
    private const TOKEN = 'service-token';
    private const VALUES = FakeChurchToolsCalls::VALUES;

    private FakeChurchToolsCalls $ct;

    private RunEntries $entries;

    protected function setUp(): void
    {
        $this->ct = new FakeChurchToolsCalls();
        $this->ct->values = [3 => '{"personId":30}', 4 => '{"personId":40}'];
        $this->entries = new RunEntries($this->ct, self::TOKEN, self::VALUES);
    }

    public function testTheSnapshotIsTheBaseline(): void
    {
        $this->entries->snapshot();

        self::assertSame([3 => '{"personId":30}', 4 => '{"personId":40}'], $this->entries->baseline());
        self::assertTrue($this->entries->isBaseline(3));
        self::assertFalse($this->entries->isBaseline(5));
        self::assertSame(['GET ' . self::VALUES], $this->ct->requests());
        self::assertSame(self::TOKEN, $this->ct->calls[0]['token']);
    }

    public function testASnapshotThatCanNotBeReadStopsTheRun(): void
    {
        $this->ct->valuesStatus = 503;

        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('GET custommodules/{n}/customdatacategories/{n}/customdatavalues answered 503.');
        $this->entries->snapshot();
    }

    public function testTeardownDeletesExactlyTheCreatedValuesAndThoseOfTheRunsPersons(): void
    {
        $this->entries->snapshot();
        $this->ct->values += [5 => '{"personId":50}', 6 => '{"personId":60}', 7 => '{"personId":70}', 8 => '{"personId":80}'];
        $this->ct->calls = [];

        // 5 was created by the run, 9 too but is gone already; 6 is a value the backend created for the run's
        // person 60; 7 belongs to someone else.
        $result = $this->entries->teardown([5, 9], [60, 50]);

        self::assertSame(['GET ' . self::VALUES, 'DELETE ' . self::VALUES . '/5', 'DELETE ' . self::VALUES . '/9', 'DELETE ' . self::VALUES . '/6'], $this->ct->requests());
        self::assertSame(['deletedValues' => 2, 'notFound' => 1, 'errors' => []], $result);
        self::assertSame([3, 4, 7, 8], array_keys($this->ct->values));
    }

    public function testTeardownNeverDeletesABaselineValueEvenIfAskedTo(): void
    {
        $this->entries->snapshot();
        $this->ct->calls = [];

        $result = $this->entries->teardown([3, 4], [30, 40]);

        self::assertSame(['GET ' . self::VALUES], $this->ct->requests());
        self::assertSame(['deletedValues' => 0, 'notFound' => 0, 'errors' => []], $result);
        self::assertSame([3, 4], array_keys($this->ct->values));
    }

    public function testTeardownWithoutASnapshotDeletesNothing(): void
    {
        $this->ct->values[5] = '{"personId":50}';

        $result = $this->entries->teardown([5], [50]);

        self::assertSame([], $this->ct->calls);
        self::assertSame(['deletedValues' => 0, 'notFound' => 0, 'errors' => ['values: no baseline was taken; nothing deleted']], $result);
    }

    public function testTeardownRecordsFailedDeletesAndAFailedList(): void
    {
        $this->entries->snapshot();
        $this->ct->values += [5 => '{"personId":50}', 6 => '{"personId":60}'];
        $this->ct->valueDeleteStatus = [5 => 500];

        self::assertSame(
            ['deletedValues' => 1, 'notFound' => 0, 'errors' => ['DELETE value 5: 500']],
            $this->entries->teardown([5, 6], []),
        );

        // The list fails; the created value is still asked to go.
        $this->ct->throwsOn = 'GET ' . self::VALUES;
        self::assertSame(
            ['deletedValues' => 0, 'notFound' => 0, 'errors' => ['values: GET ' . self::VALUES . ": ChurchTools didn't answer after 5 attempts.", 'DELETE value 5: 500']],
            $this->entries->teardown([5], []),
        );

        // A DELETE that throws is recorded; the next one still goes out.
        $this->ct->throwsOn = 'DELETE ' . self::VALUES . '/5';
        self::assertSame(
            ['deletedValues' => 0, 'notFound' => 1, 'errors' => ['DELETE value 5: DELETE ' . self::VALUES . "/5: ChurchTools didn't answer after 5 attempts."]],
            $this->entries->teardown([5, 6], []),
        );
    }

    public function testVerifyConfirmsAnUnchangedBaseline(): void
    {
        $this->entries->snapshot();

        self::assertSame(['verified' => true, 'finalCount' => 2, 'differences' => [], 'errors' => []], $this->entries->verify());
    }

    public function testVerifyReportsAChangedOrMissingBaselineValueAndALeftOver(): void
    {
        $this->entries->snapshot();
        $this->ct->values = [3 => '{"personId":30,"secondaryPwd":"x"}', 9 => '{"personId":90}'];

        self::assertSame([
            'verified' => false,
            'finalCount' => 2,
            'differences' => ['baseline value 3 changed', 'baseline value 4 is missing', 'value 9 is left over'],
            'errors' => [],
        ], $this->entries->verify());
    }

    public function testVerifyFailsWhenTheValuesCanNotBeRead(): void
    {
        $this->entries->snapshot();
        $this->ct->throwsOn = 'GET ' . self::VALUES;

        self::assertSame([
            'verified' => false,
            'finalCount' => null,
            'differences' => [],
            'errors' => ['verify: GET ' . self::VALUES . ": ChurchTools didn't answer after 5 attempts."],
        ], $this->entries->verify());
    }

    public function testVerifyFailsWhenTheValuesAnswerAnError(): void
    {
        $this->entries->snapshot();
        $this->ct->valuesStatus = 503;

        self::assertSame([
            'verified' => false,
            'finalCount' => null,
            'differences' => [],
            'errors' => ['verify: GET custommodules/{n}/customdatacategories/{n}/customdatavalues answered 503.'],
        ], $this->entries->verify());
    }

    public function testTeardownStillDeletesTheCreatedValuesWhenTheValuesAnswerAnError(): void
    {
        $this->entries->snapshot();
        $this->ct->values += [5 => '{"personId":50}', 6 => '{"personId":60}'];
        $this->ct->valuesStatus = 503;
        $this->ct->calls = [];

        self::assertSame(
            ['deletedValues' => 1, 'notFound' => 0, 'errors' => ['values: GET custommodules/{n}/customdatacategories/{n}/customdatavalues answered 503.']],
            $this->entries->teardown([5], [60]),
        );
        self::assertSame(['GET ' . self::VALUES, 'DELETE ' . self::VALUES . '/5'], $this->ct->requests());
    }

    public function testVerifyWithoutASnapshotFails(): void
    {
        self::assertSame(
            ['verified' => false, 'finalCount' => null, 'differences' => [], 'errors' => ['verify: no baseline was taken']],
            $this->entries->verify(),
        );
        self::assertSame([], $this->ct->calls);
    }
}
