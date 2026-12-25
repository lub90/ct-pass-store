<?php

declare(strict_types=1);

namespace CtPassStore\Tests\Api;

use CtPassStore\Tests\Support\CredentialsFile;
use CtPassStore\Tests\Support\PhpProcess;
use PHPUnit\Framework\TestCase;

/**
 * Catalog ER-08 (spec 4.1): PHP warnings never reach a response body, even if the host's php.ini shows them; they go
 * to the error log. Catalog CF-08 (spec 3.1): nor does anything `credentials.php` prints, above all the file itself
 * when its opening PHP tag is missing. Runs the real public/index.php in a fresh PHP with display_errors=1.
 */
final class PhpOutputApiTest extends TestCase
{
    private string $root;

    protected function setUp(): void
    {
        // A copy of the deploy layout: public/index.php, vendor, and a config whose loading raises a warning.
        $this->root = sys_get_temp_dir() . '/ctps-php-' . bin2hex(random_bytes(6));
        mkdir($this->root . '/public', 0o700, true);
        mkdir($this->root . '/config', 0o700);
        copy(__DIR__ . '/../../public/index.php', $this->root . '/public/index.php');
        symlink(realpath(__DIR__ . '/../../vendor'), $this->root . '/vendor');
        file_put_contents($this->root . '/config/credentials.php', "<?php\n\$none = [];\n\$unused = \$none['warning-trigger'];\nreturn 'not an array';\n");
    }

    protected function tearDown(): void
    {
        $this->remove($this->root);
    }

    private function remove(string $path): void
    {
        if (is_link($path) || is_file($path)) {
            unlink($path);

            return;
        }
        foreach (scandir($path) ?: [] as $name) {
            if ($name !== '.' && $name !== '..') {
                $this->remove($path . '/' . $name);
            }
        }
        rmdir($path);
    }

    public function testWarningsGoToTheLogNotIntoTheResponse(): void
    {
        $result = $this->request();

        self::assertStringStartsWith('{', $result['output'], 'Nothing but the problem details may be sent.');
        $body = json_decode($result['output'], true);
        self::assertIsArray($body, $result['output']);
        self::assertStringEndsWith('#misconfigured', (string) $body['type']);
        self::assertStringNotContainsString('Warning', $result['output']);
        self::assertStringNotContainsString('warning-trigger', $result['output']);
        self::assertStringContainsString('warning-trigger', (string) @file_get_contents($this->root . '/php-errors.log'), 'The warning went to the log.');
    }

    public function testCredentialsWithoutTheOpeningTagAreNotPrinted(): void
    {
        file_put_contents($this->root . '/config/credentials.php', substr(CredentialsFile::valid(), strlen("<?php\n")));

        $result = $this->request();

        self::assertStringStartsWith('{', $result['output'], 'Nothing but the problem details may be sent.');
        $body = json_decode($result['output'], true);
        self::assertIsArray($body, $result['output']);
        self::assertStringEndsWith('#misconfigured', (string) $body['type']);
        self::assertSame(500, $body['status']);
        self::assertSame('credentials.php must return an array.', $body['detail']);
        $log = (string) file_get_contents($this->root . '/php-errors.log');
        self::assertStringContainsString('credentials.php must return an array.', $log);
        foreach (CredentialsFile::SECRETS as $secret) {
            self::assertStringNotContainsString($secret, $result['output']);
            self::assertStringNotContainsString($secret, $log);
        }
    }

    public function testTextBeforeTheOpeningTagIsNotPrintedWhenTheFileThrows(): void
    {
        file_put_contents($this->root . '/config/credentials.php', "old-secret-before-the-tag\n<?php throw new RuntimeException('secret-in-the-message');");

        $result = $this->request();

        self::assertStringStartsWith('{', $result['output'], 'Nothing but the problem details may be sent.');
        $body = json_decode($result['output'], true);
        self::assertIsArray($body, $result['output']);
        self::assertStringEndsWith('#misconfigured', (string) $body['type']);
        self::assertStringNotContainsString('secret', $result['output']);
        $log = (string) file_get_contents($this->root . '/php-errors.log');
        self::assertStringContainsString('credentials.php failed to load: RuntimeException', $log, 'Only the class is logged.');
        self::assertStringNotContainsString('secret', $log);
    }

    public function testTextBeforeTheOpeningTagIsDroppedAndTheBackendWorks(): void
    {
        file_put_contents($this->root . '/config/credentials.php', "\xEF\xBB\xBFold-secret-before-the-tag\n" . CredentialsFile::valid());

        $result = $this->request();

        self::assertStringStartsWith('{', $result['output'], 'Nothing but the problem details may be sent.');
        $body = json_decode($result['output'], true);
        self::assertIsArray($body, $result['output']);
        // The normal mode answers: the values were loaded, only the token of the request is missing.
        self::assertSame(401, $body['status']);
        self::assertStringNotContainsString('old-secret-before-the-tag', $result['output']);
    }

    public function testTextBeforeTheOpeningTagIsNotPrintedWhenTheFileEndsTheScript(): void
    {
        file_put_contents($this->root . '/config/credentials.php', "old-secret-before-the-tag\n<?php exit(7);");

        // The exit code proves that the file ran.
        self::assertSame(['exit' => 7, 'output' => ''], $this->request());
    }

    /**
     * @return array{exit: int, output: string}
     */
    private function request(): array
    {
        return PhpProcess::run(
            ['-d', 'display_errors=1', '-d', 'display_startup_errors=1', '-d', 'error_reporting=-1', '-d', 'log_errors=1', '-d', 'error_log=' . $this->root . '/php-errors.log', $this->root . '/public/index.php'],
            ['REQUEST_METHOD' => 'GET', 'REQUEST_URI' => '/v1/entries/1', 'HTTPS' => 'on', 'PATH' => (string) getenv('PATH')],
            $this->root,
        );
    }
}
