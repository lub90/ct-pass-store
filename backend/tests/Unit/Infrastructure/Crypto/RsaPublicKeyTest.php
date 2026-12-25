<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Infrastructure\Crypto;

use CtPassStore\Application\Exception\ConfigurationException;
use CtPassStore\Infrastructure\Crypto\RsaPublicKey;
use CtPassStore\Tests\Support\PhpProcess;
use phpseclib3\Crypt\PublicKeyLoader;
use phpseclib3\Crypt\RSA;
use phpseclib3\Math\BigInteger;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * Catalog EN-05, EN-06 (spec 5.2): each way a publicKey is rejected, with the message that tells the admin why.
 */
final class RsaPublicKeyTest extends TestCase
{
    private const KEYS = __DIR__ . '/../../../keys/';

    private static function key(string $file): string
    {
        return (string) file_get_contents(self::KEYS . $file);
    }

    public function testA4096BitRsaPublicKeyIsAccepted(): void
    {
        self::assertSame(4096, RsaPublicKey::fromPem(self::key('publicKey1.pem'))->key->getLength());
    }

    /**
     * @return iterable<string, array{string, string}>
     */
    public static function rejectedPems(): iterable
    {
        $notAPublicKey = 'must be a PEM public key (BEGIN PUBLIC KEY), not a certificate or a private key';
        yield 'certificate' => [self::key('invalid/certificate.pem'), $notAPublicKey];
        yield 'private key' => [self::key('privateKey1.pem'), $notAPublicKey];
        // A valid public key first: phpseclib reads only that, so the bundled block must be caught by the pre-check.
        yield 'public key bundled with a private key' => [self::key('publicKey1.pem') . "\n" . self::key('privateKey1.pem'), $notAPublicKey];
        yield 'public key bundled with a certificate' => [self::key('publicKey1.pem') . "\n" . self::key('invalid/certificate.pem'), $notAPublicKey];
        yield 'EC P-256' => [self::key('invalid/ec.pub.pem'), 'must be an RSA key'];
        yield 'Ed25519' => [self::key('invalid/ed25519.pub.pem'), 'must be an RSA key'];
        yield 'RSA 2048' => [self::key('invalid/rsa2048.pub.pem'), 'has 2048 bits; at least 4096 are required'];
        yield 'garbage' => ["-----BEGIN PUBLIC KEY-----\nnot base64\n-----END PUBLIC KEY-----", 'can\'t be read'];
    }

    /**
     * publicKey1's modulus with another public exponent, as a PEM public key.
     */
    private static function withExponent(int $e): string
    {
        $key = PublicKeyLoader::loadPublicKey(self::key('publicKey1.pem'));
        self::assertInstanceOf(RSA\PublicKey::class, $key);
        /** @var array{n: BigInteger, e: BigInteger} $raw */
        $raw = $key->toString('Raw');
        $other = PublicKeyLoader::loadPublicKey(['n' => $raw['n'], 'e' => new BigInteger($e)]);
        self::assertInstanceOf(RSA\PublicKey::class, $other);

        return $other->toString('PKCS8');
    }

    public function testTheExponent65537IsAccepted(): void
    {
        self::assertSame(4096, RsaPublicKey::fromPem(self::withExponent(65537))->key->getLength());
    }

    /**
     * @return iterable<string, array{int}>
     */
    public static function otherExponents(): iterable
    {
        // e = 1 leaves the plaintext readable; small exponents weaken RSA; any other one is not what the extension makes.
        yield 'e=1' => [1];
        yield 'e=3' => [3];
        yield 'e=17' => [17];
        yield 'e=65539' => [65539];
    }

    #[DataProvider('otherExponents')]
    public function testAnyOtherExponentIsRejected(int $e): void
    {
        $this->expectException(ConfigurationException::class);
        $this->expectExceptionMessage('must have the public exponent 65537');
        RsaPublicKey::fromPem(self::withExponent($e));
    }

    /** One DER element: tag, length, content. */
    private static function der(string $tag, string $content): string
    {
        $length = strlen($content);
        $bytes = $length < 128 ? chr($length) : (static fn(string $b): string => chr(0x80 | strlen($b)) . $b)(ltrim(pack('N', $length), "\x00"));

        return $tag . $bytes . $content;
    }

    private static function pem(string $der): string
    {
        return "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . '-----END PUBLIC KEY-----';
    }

    /**
     * @return iterable<string, array{string}>
     */
    public static function hostilePems(): iterable
    {
        // phpseclib before 3.0.60 ran out of memory on the nesting (GHSA-p7g3-qqpm-q8jh), a fatal error no catch sees.
        $nested = '';
        for ($i = 0; $i < 11_000; $i++) {
            $nested = self::der("\x30", $nested);
        }
        yield 'deeply nested DER' => [self::pem($nested)];
        // 32768 bits; phpseclib before 3.0.60 had no upper limit (GHSA-xhwq-rw23-wrqv).
        $rsaKey = self::der("\x30", self::der("\x02", "\x00" . str_repeat("\xff", 4096)) . self::der("\x02", "\x01\x00\x01"));
        $algorithm = self::der("\x30", (string) hex2bin('06092a864886f70d0101010500'));
        yield 'modulus of 32768 bits' => [self::pem(self::der("\x30", $algorithm . self::der("\x03", "\x00" . $rsaKey)))];
    }

    /**
     * In a process of its own with PHP's default memory limit: a regression ends it with a fatal error.
     */
    #[DataProvider('hostilePems')]
    public function testAHostileKeyIsRejectedWithoutExhaustingMemory(string $pem): void
    {
        $file = (string) tempnam(sys_get_temp_dir(), 'cps-hostile-key-');
        file_put_contents($file, $pem);
        $code = 'require $argv[1]; try { CtPassStore\Infrastructure\Crypto\RsaPublicKey::fromPem((string) file_get_contents($argv[2])); echo "accepted"; }'
            . ' catch (CtPassStore\Application\Exception\ConfigurationException $e) { echo $e->getMessage(); }';
        try {
            $result = PhpProcess::run(['-d', 'memory_limit=128M', '-r', $code, dirname(__DIR__, 4) . '/vendor/autoload.php', $file], [], sys_get_temp_dir());
        } finally {
            unlink($file);
        }

        self::assertSame('The publicKey in the encryption settings can\'t be read.', $result['output']);
        self::assertSame(0, $result['exit']);
    }

    #[DataProvider('rejectedPems')]
    public function testRejectedKeysNameTheReason(string $pem, string $reason): void
    {
        try {
            RsaPublicKey::fromPem($pem);
            self::fail('Expected a ConfigurationException.');
        } catch (ConfigurationException $e) {
            self::assertStringContainsString($reason, $e->getMessage());
        }
    }
}
