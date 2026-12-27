/**
 * The migration wizard (wizard spec 7) in a real browser, over the demo scenario `migration` (an old installation: old
 * `settings` with admins, a read-access list and machine clients, one of them invalid; the `setupCompleted` marker; a
 * key and a few stored passwords; an old API user with write rights). The operator Ada runs it from the backup to the
 * deleted old API user, in German and English. The backup step needs the download and the ticked checkbox.
 */
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { DEMO_BACKEND_URL, hideDemoSwitch, openDemo } from '../demo';

const RUN_TIMEOUT = 120_000;

const TEXT = {
    de: {
        step: (n: number, name: string) => `Schritt ${n} von 11: ${name}`,
        names: {
            backup: 'Sicherung',
            backend: 'Backend',
            categories: 'Kategorien',
            groups: 'Gruppen',
            clients: 'Maschinen-Clients',
            rights: 'Rechte aufräumen',
            serviceUser: 'Dienstnutzer',
            binding: 'Bindungsprüfung',
            done: 'Fertig',
            oldUser: 'Alter API-Nutzer',
        },
        createBackup: 'Sicherung erstellen und herunterladen',
        confirmBackup: 'Ich habe die Sicherung heruntergeladen und sicher abgelegt.',
        next: 'Weiter',
        check: 'Backend prüfen',
        prepare: 'Kategorien vorbereiten',
        groups: 'Gruppen einrichten',
        clients: 'Maschinen-Clients übernehmen',
        removeRights: 'Ausgewählte Rechte entfernen',
        confirmRemove: 'Entfernen',
        service: 'Dienstnutzer einrichten',
        oauth: 'OAuth-Client anlegen',
        connect: 'Backend verbinden',
        login: 'Anmelden und prüfen',
        finish: 'Datenumstellung abschließen',
        toOldUser: 'Weiter zum alten API-Nutzer',
        search: 'Alten API-Nutzer suchen',
        deletePerson: 'Person löschen',
        typeName: 'Zur Bestätigung den Nachnamen eingeben',
        confirmDelete: 'Löschen',
        raised: 'Die Mindestlänge für Passwörter steigt auf 12; gespeicherte Passwörter bleiben gültig.',
        dropped: 'Werden verworfen:',
        complete: 'Die Datenumstellung ist abgeschlossen.',
    },
    en: {
        step: (n: number, name: string) => `Step ${n} of 11: ${name}`,
        names: {
            backup: 'Backup',
            backend: 'Backend',
            categories: 'Categories',
            groups: 'Groups',
            clients: 'Machine clients',
            rights: 'Clean up rights',
            serviceUser: 'Service user',
            binding: 'Binding check',
            done: 'Done',
            oldUser: 'Old API user',
        },
        createBackup: 'Create and download the backup',
        confirmBackup: 'I downloaded the backup and stored it in a safe place.',
        next: 'Next',
        check: 'Check backend',
        prepare: 'Prepare categories',
        groups: 'Set up groups',
        clients: 'Take over machine clients',
        removeRights: 'Remove selected rights',
        confirmRemove: 'Remove',
        service: 'Set up service user',
        oauth: 'Create OAuth client',
        connect: 'Connect backend',
        login: 'Log in and check',
        finish: 'Complete the migration',
        toOldUser: 'Next: the old API user',
        search: 'Search the old API user',
        deletePerson: 'Delete person',
        typeName: 'Type the last name to confirm',
        confirmDelete: 'Delete',
        raised: 'The minimum password length rises to 12; stored passwords stay valid.',
        dropped: 'Dropped:',
        complete: 'The migration is complete.',
    },
} as const;

const OLD_USER = { lastName: 'Altschnittstelle', id: 9007 };

const heading = (page: Page) => page.locator('.cps-setup__step');
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

for (const [language, locale] of [
    ['de', 'de-DE'],
    ['en', 'en-US'],
] as const) {
    test.describe(`migration (${language})`, () => {
        test.use({ locale });

        test('the operator runs the migration from the backup to the deleted old API user', async ({ page }) => {
            test.setTimeout(RUN_TIMEOUT);
            const t = TEXT[language];
            await openDemo(page, 'migration');
            await hideDemoSwitch(page);

            // Step 2: no „Weiter“ before the download and the checkbox.
            await expect(heading(page)).toHaveText(t.step(2, t.names.backup));
            await expect(page.getByRole('button', { name: t.next, exact: true })).toBeDisabled();
            await expect(page.getByLabel(t.confirmBackup)).toBeDisabled();
            const download = page.waitForEvent('download');
            await press(page, t.createBackup);
            const file = await download;
            const text = await readFile((await file.path())!, 'utf8');
            const backup = JSON.parse(text) as { layout: string; categories: Record<string, unknown[]> };
            expect(backup.layout).toBe('old');
            expect(Object.keys(backup.categories).sort()).toEqual(['encryptionSettings', 'passwordStore', 'settings', 'setupCompleted']);
            expect(backup.categories.passwordStore).toHaveLength(2);
            await expect(page.getByRole('button', { name: t.next, exact: true })).toBeDisabled();
            await page.getByLabel(t.confirmBackup).check();
            await press(page, t.next);

            // Step 3: the old backend address is prefilled; the new backend waits for its setup.
            await expect(heading(page)).toHaveText(t.step(3, t.names.backend));
            await expect(page.locator('#cps-setup-backend-url')).toHaveValue(DEMO_BACKEND_URL);
            await press(page, t.check);

            // Step 4 (the key stays), 5, 6.
            await expect(heading(page)).toHaveText(t.step(4, t.names.categories));
            await press(page, t.prepare);
            await expect(heading(page)).toHaveText(t.step(5, t.names.groups));
            await press(page, t.groups);
            await expect(heading(page)).toHaveText(t.step(6, t.names.clients));
            await expect(page.getByText(t.dropped)).toBeVisible();
            await press(page, t.clients);

            // Step 7: the old API user's write rights are preselected.
            await expect(heading(page)).toHaveText(t.step(7, t.names.rights));
            await expect(page.locator('.cps-migration__right input:checked').first()).toBeVisible();
            await press(page, t.removeRights);
            await page.getByRole('alertdialog').getByRole('button', { name: t.confirmRemove, exact: true }).click();

            // Steps 8 and 9.
            await expect(heading(page)).toHaveText(t.step(8, t.names.serviceUser));
            await page.locator('#cps-setup-service-status').selectOption({ index: 1 });
            await press(page, t.service);
            await press(page, t.oauth);
            await press(page, t.connect);
            await expect(page.getByText(t.raised)).toBeVisible();
            await page.locator('.cps-setup__cron-confirm input').check();
            await press(page, t.next);
            await expect(heading(page)).toHaveText(t.step(9, t.names.binding));
            await press(page, t.login);

            // Step 10, then 11: the old API user is deleted after typing the last name.
            await expect(heading(page)).toHaveText(t.step(10, t.names.done));
            await press(page, t.finish);
            await press(page, t.toOldUser);
            await expect(heading(page)).toHaveText(t.step(11, t.names.oldUser));
            const search = page.getByRole('combobox', { name: t.search });
            await search.fill('Schnittstelle');
            await page.getByRole('option', { name: new RegExp(OLD_USER.lastName) }).click();
            await press(page, t.deletePerson);
            const dialog = page.getByRole('alertdialog');
            await dialog.getByLabel(t.typeName).fill(OLD_USER.lastName);
            await dialog.getByRole('button', { name: t.confirmDelete, exact: true }).click();
            await expect(page.getByText(t.complete)).toBeVisible();
        });
    });
}
