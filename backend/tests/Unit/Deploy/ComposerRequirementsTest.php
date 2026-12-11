<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Unit\Deploy;

use CtPassStore\Infrastructure\Setup\PhpRuntimeCheck;
use PHPUnit\Framework\TestCase;

/**
 * The PHP extensions the backend needs are declared, so Composer refuses an installation without them instead of a fatal
 * error at the first machine token or log line, or a silent fallback (test catalog DP-08).
 */
final class ComposerRequirementsTest extends TestCase
{
    public function testTheExtensionsInUseAreRequired(): void
    {
        $require = $this->composerRequire();

        // sodium: Ed25519 machine clients (MachineClient, token checks); mbstring: mb_ord in the log escaping.
        foreach (['ext-mbstring', 'ext-sodium'] as $extension) {
            self::assertArrayHasKey($extension, $require, $extension);
            self::assertSame('*', $require[$extension]);
        }
    }

    /**
     * The setup pre-check and Composer name the same extensions. Without ext-curl, Guzzle falls back to its stream
     * handler, which ignores the pinned cURL options (CURLOPT_RESOLVE, CURLOPT_NOPROXY).
     */
    public function testEveryExtensionOfTheSetupPreCheckIsRequired(): void
    {
        $require = $this->composerRequire();
        $extensions = (new \ReflectionClassConstant(PhpRuntimeCheck::class, 'EXTENSIONS'))->getValue();
        self::assertIsArray($extensions);
        self::assertContains('curl', $extensions);

        foreach ($extensions as $extension) {
            self::assertIsString($extension);
            self::assertArrayHasKey('ext-' . $extension, $require, 'ext-' . $extension);
            self::assertSame('*', $require['ext-' . $extension]);
        }
    }

    /**
     * @return array<string, mixed>
     */
    private function composerRequire(): array
    {
        $composer = json_decode((string) file_get_contents(__DIR__ . '/../../../composer.json'), true, 512, JSON_THROW_ON_ERROR);
        self::assertIsArray($composer);
        self::assertIsArray($composer['require']);

        /** @var array<string, mixed> */
        return $composer['require'];
    }
}
