<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\LiveInstance;

use CtPassStore\Tests\Support\LiveInstance\TestPersons;
use PHPUnit\Framework\AssertionFailedError;
use PHPUnit\Framework\TestCase;

/**
 * The persons a test against a live instance creates are the only ones it archives, deletes or tears down; teardown
 * removes every one of them, also after a failed create. Nothing is sent: the ChurchTools calls are a fake.
 */
final class TestPersonsTest extends TestCase
{
    private const TOKEN = 'admin-login-token';

    private FakeChurchToolsCalls $ct;

    private TestPersons $persons;

    protected function setUp(): void
    {
        $this->ct = new FakeChurchToolsCalls();
        $this->persons = new TestPersons($this->ct, self::TOKEN, 'Prefix');
    }

    public function testCreateSendsNamedPersonsWithTheAdminToken(): void
    {
        self::assertSame([500, 501, 502], $this->persons->create(3));

        self::assertSame([500, 501, 502], $this->persons->ids());
        self::assertSame(['GET person/masterdata', 'POST persons', 'POST persons', 'POST persons'], $this->ct->requests());
        self::assertSame([self::TOKEN], array_values(array_unique(array_column($this->ct->calls, 'token'))));
        self::assertSame(
            ['firstName' => 'CtPassStore', 'departmentIds' => [11], 'campusId' => 21, 'statusId' => 31, 'lastName' => 'Prefix 02'],
            $this->ct->calls[2]['json'],
        );
        self::assertFalse($this->persons->privacyFieldsNeeded());
    }

    public function testALaterCreateContinuesTheNumbering(): void
    {
        self::assertSame([500, 501], $this->persons->create(2));
        self::assertSame([502], $this->persons->create(1));

        self::assertSame('Prefix 03', $this->ct->calls[array_key_last($this->ct->calls)]['json']['lastName'] ?? null);
        self::assertSame([500, 501, 502], $this->persons->ids());
    }

    public function testCreateAddsThePrivacyFieldsNamedInA400AndKeepsThem(): void
    {
        $this->ct->needsPrivacy = true;

        $before = date('Y-m-d');
        self::assertSame([500, 501], $this->persons->create(2));
        $after = date('Y-m-d');

        self::assertSame(['GET person/masterdata', 'POST persons', 'POST persons', 'POST persons'], $this->ct->requests());
        $others = array_flip(['firstName', 'departmentIds', 'campusId', 'statusId']);
        foreach ([2 => 'Prefix 01', 3 => 'Prefix 02'] as $call => $lastName) {
            $sent = array_diff_key((array) $this->ct->calls[$call]['json'], $others);
            self::assertContains($sent['privacyPolicyAgreementDate'] ?? null, [$before, $after], 'The agreement date is the day of the call.');
            unset($sent['privacyPolicyAgreementDate']);
            self::assertSame(['lastName' => $lastName, 'privacyPolicyAgreementTypeId' => 3, 'privacyPolicyAgreementWhoId' => 5], $sent);
        }
        self::assertTrue($this->persons->privacyFieldsNeeded());
    }

    public function testCreateStopsWhenTheMasterDataCanNotBeRead(): void
    {
        $this->ct->masterdataStatus = 500;

        try {
            $this->persons->create(2);
            self::fail('No failure.');
        } catch (AssertionFailedError $e) {
            self::assertStringContainsString('GET person/masterdata answered 500.', $e->getMessage());
        }
        self::assertSame(['GET person/masterdata'], $this->ct->requests());
        self::assertSame([], $this->persons->ids());
    }

    public function testTeardownDeletesExactlyThePersonsItCreatedAlsoAfterAFailedCreate(): void
    {
        $this->ct->createFailsAt = 3;
        try {
            $this->persons->create(5);
            self::fail('The third create should fail.');
        } catch (AssertionFailedError $e) {
            self::assertStringContainsString('Creating person 3 failed with 500.', $e->getMessage());
        }
        self::assertSame([500, 501], $this->persons->ids());
        $this->ct->calls = [];

        $this->persons->teardown();

        self::assertSame(['DELETE persons/500', 'GET persons/500', 'DELETE persons/501', 'GET persons/501'], $this->ct->requests());
        self::assertSame([7 => false], $this->ct->people, 'Only the person that existed before is left.');
        self::assertSame(2, $this->persons->deletedCount());
        self::assertSame([], $this->persons->teardownErrors());
    }

    public function testTeardownWithoutCreatedPersonsSendsNothing(): void
    {
        $this->persons->teardown();

        self::assertSame([], $this->ct->calls);
        self::assertSame(0, $this->persons->deletedCount());
    }

    public function testArchiveAndDeleteTouchOnlyTheGivenPersons(): void
    {
        $this->persons->create(3);
        $this->ct->calls = [];

        $this->persons->archive([500]);
        $this->persons->delete([501]);

        self::assertSame(['POST persons/500/archive', 'DELETE persons/501'], $this->ct->requests());
        self::assertSame([7 => false, 500 => true, 502 => false], $this->ct->people);
    }

    public function testArchiveAndDeleteRefusePersonsTheRunDidNotCreate(): void
    {
        $this->persons->create(1);
        $this->ct->calls = [];

        foreach (['archive', 'delete'] as $action) {
            try {
                $this->persons->$action([500, 7]);
                self::fail("$action accepted a person the run didn't create.");
            } catch (\LogicException $e) {
                self::assertStringContainsString('7', $e->getMessage());
            }
        }

        self::assertSame([], $this->ct->calls, 'Nothing is sent, not even for the own person.');
        self::assertSame([7 => false, 500 => false], $this->ct->people);
    }

    public function testArchiveAndDeleteFailOnARefusal(): void
    {
        $this->persons->create(2);
        $this->ct->undeletable = 501;

        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('Deleting 501 failed.');
        $this->persons->delete([501]);
    }

    public function testArchiveFailsOnARefusal(): void
    {
        $this->persons->create(2);
        unset($this->ct->people[501]); // gone meanwhile: archiving answers 404

        $this->expectException(AssertionFailedError::class);
        $this->expectExceptionMessage('Archiving 501 failed.');
        $this->persons->archive([501]);
    }

    public function testACreateAnsweredWithoutAnIdStopsAndRemembersNoPerson(): void
    {
        $this->ct->createWithoutId = true;

        try {
            $this->persons->create(2);
            self::fail('No failure.');
        } catch (AssertionFailedError) {
        }
        self::assertSame(['GET person/masterdata', 'POST persons'], $this->ct->requests());
        self::assertSame([], $this->persons->ids());
    }

    /** An archived person can't be deleted; teardown brings them back first. */
    public function testTeardownBringsBackAnArchivedPersonBeforeDeletingThem(): void
    {
        $this->persons->create(2);
        $this->persons->archive([500]);
        $this->ct->calls = [];

        $this->persons->teardown();

        self::assertSame(
            ['DELETE persons/500', 'POST persons/500/unarchive', 'DELETE persons/500', 'GET persons/500', 'DELETE persons/501', 'GET persons/501'],
            $this->ct->requests(),
        );
        self::assertSame(2, $this->persons->deletedCount());
        self::assertSame([7 => false], $this->ct->people);
    }

    /** A person the run already deleted answers 404 and counts as gone. */
    public function testTeardownCountsAPersonTheRunAlreadyDeleted(): void
    {
        $this->persons->create(2);
        $this->persons->delete([501]);
        $this->ct->calls = [];

        $this->persons->teardown();

        self::assertSame(['DELETE persons/500', 'GET persons/500', 'DELETE persons/501', 'GET persons/501'], $this->ct->requests());
        self::assertSame(2, $this->persons->deletedCount());
        self::assertSame([], $this->persons->teardownErrors());
    }

    public function testTeardownRecordsWhatFailedAndGoesOnWithTheNextPerson(): void
    {
        $this->persons->create(3);
        $this->ct->throwsOn = 'DELETE persons/500';
        $this->ct->undeletable = 501;
        $this->ct->calls = [];

        $this->persons->teardown();

        self::assertSame([
            'DELETE persons/500',
            'DELETE persons/501', 'POST persons/501/unarchive', 'DELETE persons/501', 'GET persons/501',
            'DELETE persons/502', 'GET persons/502',
        ], $this->ct->requests());
        self::assertSame(1, $this->persons->deletedCount());
        self::assertSame([
            "person 500: DELETE persons/500: ChurchTools didn't answer after 5 attempts.",
            'person 501 still answers 200 after DELETE (403)',
        ], $this->persons->teardownErrors());
    }
}
