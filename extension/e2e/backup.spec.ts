/**
 * „Sicherung“ (wizard spec 8) in a real browser, over the demo scenario `backup` (a running installation, Ada the
 * operator): the download in German and English, a restore of that file after a value was changed, and a crafted file
 * that is refused before anything is written.
 */
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { hideDemoSwitch, openDemo } from './demo';

const TEXT = {
    de: {
        take: 'Sicherung herunterladen',
        done: 'Die Sicherung wurde heruntergeladen.',
        file: 'Sicherungsdatei',
        start: 'Sicherung zurückspielen',
        restored: 'Die Sicherung wurde zurückgespielt.',
        invalid: 'Die Datei ist ungültig',
        length: 'Passwortlänge',
        save: 'Speichern',
    },
    en: {
        take: 'Download backup',
        done: 'The backup was downloaded.',
        file: 'Backup file',
        start: 'Restore backup',
        restored: 'The backup was restored.',
        invalid: 'The file is invalid',
        length: 'Password length',
        save: 'Save',
    },
} as const;

/** Presses „Sicherung herunterladen“ and returns the file name and its text. */
async function download(page: Page, label: string): Promise<{ name: string; text: string }> {
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: label, exact: true }).click();
    const file = await download;
    const path = await file.path();
    return { name: file.suggestedFilename(), text: await readFile(path, 'utf8') };
}

for (const [language, locale] of [
    ['de', 'de-DE'],
    ['en', 'en-US'],
] as const) {
    test.describe(`backup (${language})`, () => {
        test.use({ locale });
        const t = TEXT[language];

        test('the download holds every stored category, without secrets', async ({ page }) => {
            await openDemo(page, 'backup', 'settings/backup');
            await hideDemoSwitch(page);
            const { name, text } = await download(page, t.take);
            await expect(page.getByText(t.done)).toBeVisible();
            expect(name).toMatch(/^ctpassstore-backup-.+-\d{4}-\d{2}-\d{2}\.json$/);
            const file = JSON.parse(text) as { format: string; formatVersion: number; layout: string; categories: Record<string, unknown[]> };
            expect(file).toMatchObject({ format: 'ctpassstore-backup', formatVersion: 1, layout: 'v2' });
            expect(Object.keys(file.categories).sort()).toEqual(['access', 'encryptionSettings', 'passwordStore', 'settings']);
            expect(file.categories.settings).toHaveLength(1);
            expect(file.categories.access).toHaveLength(1);
            expect(text).not.toMatch(/demo-passwort|Demo-Kennwort|PRIVATE KEY/);
        });
    });
}

test('a restore brings a changed value back', async ({ page }) => {
    const t = TEXT.de;
    await openDemo(page, 'backup', 'settings/backup');
    await hideDemoSwitch(page);
    const { text } = await download(page, t.take);

    // Change the password length (16 in the demo) and save it.
    await page.goto('settings/rules');
    await page.getByLabel(t.length).fill('24');
    await page.getByRole('button', { name: t.save, exact: true }).click();
    await expect(page.getByText('✓ Gespeichert')).toBeVisible();

    // A page load brings the demo switch back; on a phone it would cover the longer comparison's button.
    await page.goto('settings/backup');
    await hideDemoSwitch(page);
    await page.getByLabel(t.file).setInputFiles({ name: 'sicherung.json', mimeType: 'application/json', buffer: Buffer.from(text) });
    await expect(page.getByRole('heading', { name: 'Was sich ändert' })).toBeVisible();
    const host = (await page.getByText(/^Tippe zur Bestätigung den Namen dieser Instanz: /).textContent())!.split(': ')[1]!;
    await page.getByLabel(/^Tippe zur Bestätigung/).fill(host);
    await page.getByRole('button', { name: t.start, exact: true }).click();
    await expect(page.getByText(t.restored)).toBeVisible();

    await page.goto('settings/rules');
    await expect(page.getByLabel(t.length)).toHaveValue('16');
});

test('a crafted file is refused before anything is written', async ({ page }) => {
    const t = TEXT.de;
    await openDemo(page, 'backup', 'settings/backup');
    await hideDemoSwitch(page);
    const crafted = JSON.stringify({ format: 'ctpassstore-backup', formatVersion: '1', layout: 'v2', categories: {} });
    await page.getByLabel(t.file).setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(crafted) });
    await expect(page.getByText(t.invalid)).toBeVisible();
    await expect(page.getByRole('button', { name: t.start, exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Was sich ändert' })).toHaveCount(0);
});
