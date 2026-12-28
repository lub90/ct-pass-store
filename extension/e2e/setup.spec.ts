/**
 * The setup wizard (wizard spec 5, 6) in a real browser, over the demo: the operator Ada runs it from the
 * requirements to „Fertig“ on a fresh instance (scenario `setup-needed`), in German and English; the key files are
 * caught as downloads. A backend that answers for another ChurchTools stops the run at the binding check, before
 * `backendUrl` is written. The `reconnect` scenario runs steps 2 and 6–10 against a backend that lost its credentials
 * (config/credentials.php deleted, same address).
 *
 * The demo's key generation is the real one (RSA 4096 through WebCrypto); its popup login is a stand-in that answers
 * like ChurchTools after a login (the demo has no OAuth).
 */
import { expect, test, type Page } from '@playwright/test';
import { DEMO_BACKEND_URL, DEMO_FOREIGN_BACKEND_URL, DEMO_SETUP_BACKEND_URL, hideDemoSwitch, openDemo } from './demo';

/** RSA 4096 in the browser plus the rest of the run; generation alone can take several seconds on a busy machine. */
const RUN_TIMEOUT = 120_000;
const KEY_TIMEOUT = 60_000;

const TEXT = {
    de: {
        step: (n: number, total: number, name: string) => `Schritt ${n} von ${total}: ${name}`,
        backend: 'Backend',
        categories: 'Kategorien',
        serviceUser: 'Dienstnutzer',
        binding: 'Bindungsprüfung',
        done: 'Fertig',
        check: 'Backend prüfen',
        createCategories: 'Kategorien anlegen',
        generate: 'Schlüsselpaar erzeugen',
        downloadPublic: 'Öffentlichen Schlüssel herunterladen',
        downloadPrivate: 'Privaten Schlüssel herunterladen',
        confirm: 'Ich habe den privaten Schlüssel und das Passwort sicher und getrennt gespeichert.',
        next: 'Weiter',
        groups: 'Gruppen einrichten',
        service: 'Dienstnutzer einrichten',
        oauth: 'OAuth-Client anlegen',
        connect: 'Backend verbinden',
        login: 'Anmelden und prüfen',
        finish: 'Einrichtung abschließen',
        finished: 'CtPassStore ist eingerichtet.',
        someoneElse: 'Jemand anderes hat dieses Backend eingerichtet.',
        restart: 'Mit Schritt 2 neu beginnen',
    },
    en: {
        step: (n: number, total: number, name: string) => `Step ${n} of ${total}: ${name}`,
        backend: 'Backend',
        categories: 'Categories',
        serviceUser: 'Service user',
        binding: 'Binding check',
        done: 'Done',
        check: 'Check backend',
        createCategories: 'Create categories',
        generate: 'Generate key pair',
        downloadPublic: 'Download public key',
        downloadPrivate: 'Download private key',
        confirm: 'I have stored the private key and the password safely and separately.',
        next: 'Next',
        groups: 'Set up groups',
        service: 'Set up service user',
        oauth: 'Create OAuth client',
        connect: 'Connect backend',
        login: 'Log in and check',
        finish: 'Finish setup',
        finished: 'CtPassStore is set up.',
        someoneElse: 'Someone else has set up this backend.',
        restart: 'Start again with step 2',
    },
} as const;
type Texts = (typeof TEXT)[keyof typeof TEXT];

const heading = (page: Page) => page.locator('.cps-setup__step');

/** Opens the demo; the demo switch is not part of the app and on a phone it would cover the wizard's buttons. */
async function open(page: Page, scenario: 'setup-needed' | 'reconnect', path?: string): Promise<void> {
    await openDemo(page, scenario, path);
    await hideDemoSwitch(page);
}
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

/** Steps 2 to 8 of the setup, up to the binding check. */
async function runToBinding(page: Page, t: Texts, backendUrl: string): Promise<void> {
    await expect(heading(page)).toHaveText(t.step(2, 10, t.backend));
    await page.locator('#cps-setup-backend-url').fill(backendUrl);
    await press(page, t.check);
    await expect(heading(page)).toHaveText(t.step(3, 10, t.categories));
    await press(page, t.createCategories);

    await press(page, t.generate);
    const publicKey = page.waitForEvent('download');
    await page.getByRole('button', { name: t.downloadPublic }).click({ timeout: KEY_TIMEOUT });
    expect((await publicKey).suggestedFilename()).toBe('ctpassstore-public-key.pem');
    const privateKey = page.waitForEvent('download');
    await press(page, t.downloadPrivate);
    const privateDownload = await privateKey;
    expect(privateDownload.suggestedFilename()).toBe('ctpassstore-private-key.pem');
    // The download carries the encrypted key, never a plain one.
    const stream = await privateDownload.createReadStream();
    let pem = '';
    for await (const chunk of stream) pem += String(chunk);
    expect(pem).toContain('-----BEGIN ENCRYPTED PRIVATE KEY-----');
    await page.getByLabel(t.confirm).check();
    await press(page, t.next);

    await press(page, t.groups);
    await expect(heading(page)).toHaveText(t.step(6, 10, t.serviceUser));
    await page.locator('#cps-setup-service-status').selectOption({ index: 1 });
    await press(page, t.service);
    await press(page, t.oauth);
    await press(page, t.connect);
    await page.locator('.cps-setup__cron-confirm input').check();
    await press(page, t.next);
    await expect(heading(page)).toHaveText(t.step(9, 10, t.binding));
}

for (const [language, locale] of [
    ['de', 'de-DE'],
    ['en', 'en-US'],
] as const) {
    test.describe(`setup (${language})`, () => {
        test.use({ locale });

        test('the operator runs the wizard from the requirements to done', async ({ page }) => {
            test.setTimeout(RUN_TIMEOUT);
            const t = TEXT[language];
            await open(page, 'setup-needed');
            await runToBinding(page, t, DEMO_SETUP_BACKEND_URL);
            await press(page, t.login);
            await expect(heading(page)).toHaveText(t.step(10, 10, t.done));
            await press(page, t.finish);
            await expect(page.getByText(t.finished)).toBeVisible();
        });
    });
}

test('a backend set up for another ChurchTools stops at the binding check, before backendUrl', async ({ page }) => {
    test.setTimeout(RUN_TIMEOUT);
    const t = TEXT.de;
    await open(page, 'setup-needed');
    await runToBinding(page, t, DEMO_FOREIGN_BACKEND_URL);
    await expect(page.getByText(t.someoneElse)).toBeVisible();
    // No login is offered and the last step (the only one writing backendUrl) can't be reached.
    await expect(page.getByRole('button', { name: t.login })).toHaveCount(0);
    await expect(page.getByRole('button', { name: t.finish })).toHaveCount(0);
    await press(page, t.restart);
    await expect(heading(page)).toHaveText(t.step(2, 10, t.backend));
});

test('reconnect: steps 2 and 6–10 with a new service password and OAuth client, same address', async ({ page }) => {
    const t = TEXT.de;
    await open(page, 'reconnect', 'settings/setup');
    await expect(heading(page)).toHaveText(t.step(2, 7, t.backend));
    await page.locator('#cps-setup-backend-url').fill(DEMO_BACKEND_URL);
    await press(page, t.check);
    await expect(heading(page)).toHaveText(t.step(3, 7, t.serviceUser));
    await press(page, t.service);
    await press(page, t.oauth);
    await press(page, t.connect);
    await page.locator('.cps-setup__cron-confirm input').check();
    await press(page, t.next);
    await press(page, t.login);
    await expect(heading(page)).toHaveText(t.step(7, 7, t.done));
    await press(page, t.finish);
    await expect(page.getByText(t.finished)).toBeVisible();
});

// Wizard spec 6 item 2: the binding login to a changed address moves the token to the new backend while the stored
// settings still name the old one; the app state holds the configured backend's login until step 10.
test('reconnect to a moved backend (a new address) reaches step 10 and finishes', async ({ page }) => {
    const t = TEXT.de;
    await open(page, 'reconnect', 'settings/setup');
    await page.locator('#cps-setup-backend-url').fill(DEMO_SETUP_BACKEND_URL);
    await press(page, t.check);
    await press(page, t.service);
    await press(page, t.oauth);
    await press(page, t.connect);
    await page.locator('.cps-setup__cron-confirm input').check();
    await press(page, t.next);
    await press(page, t.login);
    await expect(heading(page)).toHaveText(t.step(7, 7, t.done));
    await press(page, t.finish);
    await expect(page.getByText(t.finished)).toBeVisible();
});
