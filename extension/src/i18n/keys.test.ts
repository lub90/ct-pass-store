import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import de from './de';
import en from './en';

function keys(obj: Record<string, unknown>, prefix = ''): string[] {
    return Object.entries(obj).flatMap(([k, v]) =>
        typeof v === 'object' && v !== null ? keys(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`],
    );
}

describe('message files', () => {
    it('have the same keys in de and en', () => {
        expect(keys(en).sort()).toEqual(keys(de).sort());
    });
    it('use one apostrophe in English: the typographic ’, like the “ ” quotes', () => {
        for (const key of keys(en)) {
            const value = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], en);
            expect(value, key).not.toContain("'");
        }
    });
    it('name an encrypted upload (SFTP or FTPS), never plain FTP (operator guide, „Hosting the backend“)', () => {
        const value = (messages: Record<string, unknown>, key: string): string => String(key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], messages));
        for (const messages of [de, en]) for (const key of keys(messages)) expect(value(messages, key), key).not.toMatch(/\bFTP\b/);
        expect(en.setup.backend.configuredCauses).toContain('delete config/credentials.php on the server (by SFTP or FTPS)');
        expect(en.setup.reconnect.guide).toContain('First delete config/credentials.php on the server (by SFTP or FTPS)');
        expect(de.setup.reconnect.guide).toContain('Lösche zuerst config/credentials.php auf dem Server (per SFTP oder FTPS)');
    });
    it('have no empty messages', () => {
        for (const messages of [de, en]) {
            for (const key of keys(messages)) {
                const value = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], messages);
                expect(value, key).not.toBe('');
            }
        }
    });
    it('never say the setup assistant isn’t there yet: it is (wizard spec part A); only migration and backup are to come', () => {
        const value = (messages: Record<string, unknown>, key: string): string => String(key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], messages));
        for (const key of keys(de)) expect(value(de, key), key).not.toMatch(/sobald es ihn gibt|Einrichtungsassistent[^.]*es gibt ihn noch nicht/);
        for (const key of keys(en)) expect(value(en, key), key).not.toMatch(/setup assistant[^.]*(once it’s available|isn’t available yet)/);
    });
    it('point the operator to the real operations heading when the web-cron address was missed (de and en)', () => {
        expect(en.setup.done.cronMissed).toBe(
            'The web-cron address with the token wasn’t shown here: the backend had already saved the connection, and its first answer got lost. If you need the clean-up by web cron, set CLEANUP_TOKEN by hand in config/credentials.php (backend/docs/operations.md, “Clean up entries of gone persons”).',
        );
        for (const text of [de.setup.done.cronMissed, en.setup.done.cronMissed]) {
            expect(text).toContain('CLEANUP_TOKEN');
            expect(text).toContain('backend/docs/operations.md');
        }
        const operations = readFileSync(resolve(process.cwd(), '../backend/docs/operations.md'), 'utf8');
        const heading = /“([^”]+)”\)\.$/.exec(en.setup.done.cronMissed)?.[1];
        expect(heading).toBeTruthy();
        expect(operations).toMatch(new RegExp(`^## ${heading}(?: \\(.*\\))?$`, 'm'));
    });
});
