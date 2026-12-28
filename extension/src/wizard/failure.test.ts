import { CtForbiddenError, CtHttpError, CtRateLimitedError } from 'ct-utils';
import { describe, expect, it } from 'vitest';
import { BackendProblem, UnexpectedResponse } from '@/backend/problems';
import { createAppI18n } from '@/i18n';
import { failureText, StoredValueError, unusable } from './failure';

const i18n = { de: createAppI18n('de'), en: createAppI18n('en') };
const text = (error: unknown, lang: 'de' | 'en' = 'de', key?: string) => failureText(i18n[lang].global.t, error, key);

describe('failureText', () => {
    it.each([
        [new CtHttpError(500, 'SECRET server message'), '(CtHttpError, HTTP 500)'],
        [new UnexpectedResponse(502), '(UnexpectedResponse, HTTP 502)'],
        [new BackendProblem('internal-error', 500), '(BackendProblem, HTTP 500)'],
        [new TypeError('SECRET'), '(TypeError)'],
        [Object.assign(new Error('SECRET'), { name: 'AxiosError', status: undefined }), '(AxiosError)'],
    ])('names the class and, if known, the HTTP status: %s', (error, cause) => {
        const shown = text(error);
        expect(shown).toContain('Das hat nicht geklappt:');
        expect(shown).toContain('Versuch es noch einmal.');
        expect(shown).toContain(cause);
        expect(shown).not.toContain('SECRET');
        expect(text(error, 'en')).toContain(cause);
    });

    it('never shows a message, a response body, the backend’s detail or anything odd in the name or status', () => {
        const problem = Object.assign(new BackendProblem('internal-error', 500), { detail: 'SECRET detail', response: { data: 'SECRET body' } });
        expect(text(problem)).not.toContain('SECRET');
        for (const error of ['SECRET', { message: 'SECRET' }, null, undefined, Object.assign(new Error('x'), { name: 'SECRET <b>name</b>' }), Object.assign(new Error('x'), { status: 'SECRET' })]) {
            expect(text(error)).toMatch(/Das hat nicht geklappt:.*\((?:unbekannter Fehler|Error)\)$/);
        }
        for (const status of [0, 99, 600, 1.5, Number.NaN]) expect(text(Object.assign(new Error('x'), { status }))).toMatch(/\(Error\)$/);
    });

    it('a missing right keeps its own text', () => {
        expect(text(new CtForbiddenError('SECRET'))).toBe('ChurchTools hat den Schritt abgelehnt: Dir fehlt dafür ein Recht.');
    });

    it('a rate limit has its own text with the wait, from ChurchTools and from the backend', () => {
        expect(text(new CtRateLimitedError(60_000))).toBe('ChurchTools bremst gerade. Versuch es in einer Minute noch einmal.');
        expect(text(new CtRateLimitedError(180_000), 'en')).toBe('ChurchTools is slowing down requests. Try again in 3 minutes.');
        expect(text(Object.assign(new BackendProblem('too-many-attempts', 429), { retryAfter: 120 }))).toBe('Zu viele Versuche. Versuch es in 2 Minuten noch einmal.');
        expect(text(new BackendProblem('too-many-attempts', 429))).toBe('Zu viele Versuche. Versuch es in einer Minute noch einmal.');
        expect(text(new UnexpectedResponse(429))).toBe('Zu viele Versuche. Versuch es in einer Minute noch einmal.');
        expect(text(new CtHttpError(429))).toBe('Zu viele Versuche. Versuch es in einer Minute noch einmal.');
    });

    it('takes another general text, with the same cause', () => {
        const shown = text(new CtHttpError(503), 'de', 'setup.loadFailed');
        expect(shown).toMatch(/^Was schon eingerichtet ist, konnte nicht gelesen werden\..*\(CtHttpError, HTTP 503\)$/);
    });

    it.each([
        ['duplicates', 'mehrere Werte'],
        ['newer', 'neuere'],
        ['unreadable', 'nicht lesbar'],
        ['missing', 'fehlt'],
        ['noServiceUser', 'Dienstnutzer'],
        ['changed', 'geändert'],
    ] as const)('a stored value that a retry can’t fix (%s) says what is wrong, never “try again”', (problem, word) => {
        const de = text(new StoredValueError('access', problem));
        expect(de).toContain(word);
        expect(de).toContain('„access“');
        expect(de).not.toMatch(/versuch/i);
        const en = text(new StoredValueError('settings', problem), 'en');
        expect(en).toContain('“settings”');
        expect(en).not.toMatch(/try again/i);
    });

    it.each([
        ['duplicates', 'duplicates'],
        ['newer', 'newer'],
        ['invalid', 'unreadable'],
        ['missing', 'missing'],
    ] as const)('the read state %s becomes the problem %s', (state, problem) => {
        expect(unusable('access', state)).toMatchObject({ category: 'access', problem });
    });
});
