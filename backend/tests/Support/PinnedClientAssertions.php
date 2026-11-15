<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Support;

use CtPassStore\Infrastructure\ChurchTools\Exception\InvalidResponseException;
use CtPassStore\Infrastructure\ChurchTools\GuzzleChurchToolsClient;
use CtPassStore\Infrastructure\Setup\InstanceAddress;
use GuzzleHttp\Client;
use GuzzleHttp\RequestOptions;
use PHPUnit\Framework\Assert;

/**
 * Checks that a Guzzle client built by the production wiring is really pinned to the checked address (spec 4.10.6):
 * the connection goes to the checked IP, no proxy is used, the body is limited and not decompressed. Dropping `pin:`
 * anywhere in the wiring must fail a test that uses this.
 */
final class PinnedClientAssertions
{
    public static function assertPinned(mixed $http, InstanceAddress $pin): void
    {
        Assert::assertInstanceOf(Client::class, $http);
        $curl = $http->getConfig('curl');
        Assert::assertIsArray($curl);
        Assert::assertSame(["{$pin->host}:{$pin->port}:{$pin->ip}"], $curl[CURLOPT_RESOLVE]);
        Assert::assertSame('*', $curl[CURLOPT_NOPROXY]);
        Assert::assertSame('', $http->getConfig(RequestOptions::PROXY));
        Assert::assertFalse($http->getConfig(RequestOptions::DECODE_CONTENT));

        $progress = $http->getConfig(RequestOptions::PROGRESS);
        Assert::assertIsCallable($progress);
        $progress(0, GuzzleChurchToolsClient::MAX_PINNED_RESPONSE_BYTES);
        try {
            $progress(0, GuzzleChurchToolsClient::MAX_PINNED_RESPONSE_BYTES + 1);
            Assert::fail('The progress callback must abort above 1 MiB.');
        } catch (InvalidResponseException) {
            // expected
        }
    }
}
