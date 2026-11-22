<?php

declare(strict_types=1);

namespace CtPassStore\Infrastructure\SelfCheck;

use CtPassStore\Application\Exception\ApplicationException;
use CtPassStore\Application\SelfCheck\Check;
use CtPassStore\Application\SelfCheck\CheckOutcome;
use CtPassStore\Infrastructure\ChurchTools\ChurchToolsClient;
use CtPassStore\Infrastructure\ChurchTools\Exception\ChurchToolsException;
use CtPassStore\Infrastructure\Kv\ExtensionData;
use CtPassStore\Infrastructure\Kv\KvSchema;

/**
 * The service user may create, edit and delete values in `passwordStore` (spec 4.8). The counterpart of
 * {@see ServiceUserRightsCheck}, which only looks for too many rights. Fails closed: anything but a list containing
 * the category ID counts as missing. Messages name rights, never the person.
 */
final class ServiceUserWriteRightsCheck implements Check
{
    private const RIGHTS = ['create custom data', 'edit custom data', 'delete custom data'];

    public function __construct(
        private readonly ChurchToolsClient $client,
        private readonly ExtensionData $data,
    ) {}

    public function name(): string
    {
        return 'Service user write rights';
    }

    public function run(): CheckOutcome
    {
        try {
            $permissions = $this->client->serviceUserGlobalPermissions();
            $passwordStore = $this->data->categoryIdOf(KvSchema::PASSWORD_CATEGORY);
        } catch (ApplicationException|ChurchToolsException $e) {
            return CheckOutcome::fail('The service user\'s rights can\'t be read: ' . $e->getMessage());
        }

        $extension = $permissions->of(KvSchema::EXTENSION_KEY) ?? [];
        $missing = [];
        foreach (self::RIGHTS as $right) {
            $ids = $extension[$right] ?? null;
            if (!is_array($ids) || !in_array($passwordStore, $ids, true)) {
                $missing[] = $right;
            }
        }
        if ($missing !== []) {
            return CheckOutcome::fail('The service user can\'t write to passwordStore (missing: ' . implode(', ', $missing) . '); see docs/configuration.md.');
        }

        return CheckOutcome::ok('The service user may create, edit and delete values in passwordStore.');
    }
}
