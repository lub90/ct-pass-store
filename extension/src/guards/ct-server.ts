/**
 * Test-only helper of the leak guard (imported by tests only): a local HTTP server that answers like ChurchTools for the
 * module lookup, the categories and the CSRF token and fails every other request, so the error path of the real
 * ct-utils client runs. Cookie-based like the browser: no login token.
 */
import http from 'node:http';
import type { Socket } from 'node:net';
import util from 'node:util';
import { asText } from '../views/settings/storage-spy';

/** Invented secrets of the leak guard; the server hands the CSRF sentinel out, the guard plants the other. */
export const SENTINEL_CSRF = 'SENTINEL-csrf-token-5f1c';
export const SENTINEL_PASSWORD = 'SENTINEL-pw-Zq7!';

export type Failure = '401' | '403' | '404' | '500' | 'drop' | 'hang';

export interface TestCt {
    baseUrl: string;
    /** The bodies of the writes (not GET, not OPTIONS) that reached the failure branch. */
    writes: string[];
    close(): Promise<void>;
}

const CATEGORIES = ['settings', 'access', 'encryptionSettings', 'passwordStore'];

export async function startTestCt(failure: Failure): Promise<TestCt> {
    const sockets = new Set<Socket>();
    const writes: string[] = [];
    const server = http.createServer((req, res) => {
        if (req.headers.origin) res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', String(req.headers['access-control-request-headers'] ?? ''));
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE');
        res.setHeader('content-type', 'application/json');
        const url = req.url ?? '';
        if (req.method === 'OPTIONS') return void res.writeHead(204).end();
        if (req.method === 'GET' && url === '/api/custommodules/ctpassstore') return void res.end(JSON.stringify({ data: { id: 7, shorty: 'ctpassstore' } }));
        if (req.method === 'GET' && url === '/api/custommodules/7/customdatacategories') {
            return void res.end(JSON.stringify({ data: CATEGORIES.map((name, i) => ({ id: i + 11, name, shorty: name })) }));
        }
        if (req.method === 'GET' && /\/customdatacategories\/\d+\/customdatavalues$/.test(url)) return void res.end(JSON.stringify({ data: [] }));
        if (url === '/api/csrftoken') return void res.end(JSON.stringify({ data: SENTINEL_CSRF }));
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
            if (req.method !== 'GET') writes.push(Buffer.concat(chunks).toString('utf8'));
            if (failure === 'drop') return void req.socket.destroy();
            if (failure === 'hang') return; // the client's timeout ends it
            res.statusCode = Number(failure);
            res.end(JSON.stringify({ message: `ChurchTools said ${failure}` }));
        });
    });
    server.on('connection', (s) => {
        sockets.add(s);
        s.on('close', () => sockets.delete(s));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    return {
        baseUrl: `http://127.0.0.1:${port}`,
        writes,
        close: () =>
            new Promise((resolve) => {
                sockets.forEach((s) => s.destroy());
                server.close(() => resolve());
            }),
    };
}

/** Every rendering of a value that could end up in a log, a dialog or the console. */
export function renderings(value: unknown): string[] {
    const out = [util.inspect(value, { depth: null }), util.inspect(value, { depth: null, showHidden: true }), util.format('%O', value), util.format('%s', value), asText(value)];
    try {
        out.push(JSON.stringify(value) ?? '');
    } catch {
        out.push('(not serializable)');
    }
    if (value instanceof Error) out.push(value.message, value.stack ?? '', value.name);
    return out;
}

/** The secrets that must not be in any rendering: the sentinels, and a header named `Authorization`, `CSRF-Token` or `Cookie`. */
export function leaksIn(texts: string[], secrets: string[]): string[] {
    const hits: string[] = [];
    for (const text of texts) {
        for (const s of secrets) if (text.includes(s)) hits.push(s);
        // A header named so (`Authorization: ...`, `'CSRF-Token': ...`, `"authorization":`), not the word in a method name or text.
        if (/['"]?authorization['"]?\s*[:=]/i.test(text)) hits.push('Authorization header');
        if (/['"]?csrf-token['"]?\s*[:=]/i.test(text)) hits.push('CSRF-Token header');
        if (/['"]?cookie['"]?\s*[:=]/i.test(text)) hits.push('Cookie header');
    }
    return [...new Set(hits)];
}
