<?php

declare(strict_types=1);

namespace CtPassStore\Http\Controller;

use CtPassStore\Application\Port\Installer;
use CtPassStore\Application\Setup\SetupValues;
use CtPassStore\Http\JsonBody;
use CtPassStore\Http\Problem\ProblemException;
use CtPassStore\Http\Problem\ProblemType;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;

/**
 * `GET` and `POST /v1/setup` of the setup mode (spec 4.10). No authentication: there's nothing to authenticate against yet.
 */
final class SetupController
{
    private const FIELDS = ['serviceLogin' => 'string', 'servicePassword' => 'string', 'oauthClientId' => 'string', 'oauthClientSecret' => 'string'];

    public function __construct(private readonly Installer $installer) {}

    public function get(ServerRequestInterface $request, ResponseInterface $response): ResponseInterface
    {
        $report = $this->installer->precheck();

        return $this->json($response, 200, ['state' => 'unconfigured', 'version' => $report->version, 'tests' => $report->tests]);
    }

    public function post(ServerRequestInterface $request, ResponseInterface $response): ResponseInterface
    {
        $origin = $request->getHeaderLine('Origin');
        $ip = (string) ($request->getServerParams()['REMOTE_ADDR'] ?? '');

        $body = JsonBody::parse($request, self::FIELDS);
        foreach (array_keys(self::FIELDS) as $field) {
            if (($body[$field] ?? '') === '') {
                throw new ProblemException(ProblemType::InvalidBody, sprintf('%s is required.', $field));
            }
        }

        $report = $this->installer->install(
            $origin,
            new SetupValues($body['serviceLogin'], $body['servicePassword'], $body['oauthClientId'], $body['oauthClientSecret']),
            $ip,
        );

        $answer = [
            'instanceUrl' => $report->instanceUrl,
            'oauthClientId' => $report->oauthClientId,
            'version' => $report->version,
            'tests' => $report->tests,
        ];
        if ($report->cleanupToken !== null) {
            $answer['cleanupToken'] = $report->cleanupToken;
        }

        return $this->json($response, 201, $answer);
    }

    /**
     * @param array<string, mixed> $data
     */
    private function json(ResponseInterface $response, int $status, array $data): ResponseInterface
    {
        $response->getBody()->write(json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));

        return $response->withHeader('Content-Type', 'application/json')->withStatus($status);
    }
}
