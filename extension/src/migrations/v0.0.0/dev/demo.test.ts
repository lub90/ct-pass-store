import { describe, expect, it, vi } from 'vitest';
import { EXTENSION_KEY } from '@/config';
import { DEMO_ENCRYPTION_CATEGORY, DEMO_PERMISSIONS, DEMO_SEED, DEMO_SETTINGS_CATEGORY, DEMO_STORAGE_KEY, DEMO_STORE_CATEGORY, DEMO_STRINGS as CORE_DEMO_STRINGS } from '@/dev/demo-data';
import { createDemoServices, demoScenarios, mountDemoSwitch, type DemoEnv } from '@/dev/services';
import { DEMO_MIGRATION_PERMISSIONS, DEMO_OLD_PUBLIC_KEY, DEMO_OLD_SEED, DEMO_SETUP_COMPLETED_CATEGORY, V000_DEMO } from './demo';
import { DEMO_STRINGS } from './demo-strings';

class MemoryStorage {
    map = new Map<string, string>();
    getItem(k: string) {
        return this.map.get(k) ?? null;
    }
    setItem(k: string, v: string) {
        this.map.set(k, String(v));
    }
    removeItem(k: string) {
        this.map.delete(k);
    }
}

function migrationEnv(): DemoEnv {
    const storage = new MemoryStorage();
    storage.setItem(DEMO_STORAGE_KEY, JSON.stringify({ scenario: 'migration' }));
    return { storage, origin: 'http://localhost:5173', reload: vi.fn(), now: () => 1_800_000_000_000, appVersion: '1.4.2+abc' };
}

/**
 * Every text of the old seed a reader could recognise, which `check-dist` must therefore find in a build. Not the broken
 * client's key `zu-kurz` (an ordinary word, found through the client's name and id next to it).
 */
function oldSeedTexts(): string[] {
    return [
        DEMO_OLD_SEED.oldApiUser.lastName,
        DEMO_OLD_SEED.oldApiUser.cmsUserId,
        ...DEMO_OLD_SEED.settings.machineClients.flatMap((c) => [c.id, c.name, ...c.publicKeys.filter((k) => k !== 'zu-kurz')]),
        DEMO_OLD_SEED.settings.backendUrl,
        DEMO_OLD_PUBLIC_KEY,
    ];
}

/** The texts of the core demo seed (`DEMO_SEED`). */
const coreSeedText = JSON.stringify(DEMO_SEED);

describe('the demo scenario of the old installation (v0.0.0)', () => {
    it('is offered by the demo switch with its label', () => {
        expect(V000_DEMO.id).toBe('migration');
        expect(demoScenarios()).toContain('migration');
        const el = mountDemoSwitch(document, { scenario: 'migration', setScenario: vi.fn(), reset: vi.fn() });
        const select = el.querySelector('select')!;
        expect(select.value).toBe('migration');
        expect(select.selectedOptions[0]!.textContent).toBe('Datenumstellung (alte Installation)');
        el.remove();
    });

    it('migration: an old installation (layout 1 settings, marker, key, passwords), the old API user holds write rights, writes not kept', async () => {
        const env = migrationEnv();
        const services = createDemoServices('de', env);
        expect(services.demo.scenario).toBe('migration');
        const moduleId = (await services.ct.moduleId(EXTENSION_KEY))!;
        const names = (await services.ct.categories(moduleId)).map((c) => c.name).sort();
        expect(names).toEqual(['encryptionSettings', 'passwordStore', 'settings', 'setupCompleted']);
        const settings = (await services.ct.categories(moduleId)).find((c) => c.name === 'settings')!;
        const old = JSON.parse((await services.ct.values(moduleId, settings.id))[0]!.value) as Record<string, unknown>;
        expect(old).toHaveProperty('adminUsers');
        expect(old).not.toHaveProperty('schema');
        const catalog = await services.ct.permissionDefinitions();
        const holders = await services.ct.permissionHolders(catalog.get('ctpassstore:edit custom data')!, settings.id);
        expect(holders.map((h) => h.personId)).toContain(DEMO_OLD_SEED.oldApiUser.id);
        // Writes are not kept: the next load starts from the old installation again.
        await services.ct.createValue(moduleId, settings.id, '{"x":1}');
        const again = createDemoServices('de', env);
        expect(await again.ct.values(moduleId, settings.id)).toHaveLength(1);
    });

    it('gives Ada the demo admin\'s rights on the old installation\'s four categories (written out: literals only)', () => {
        const old = [DEMO_SETTINGS_CATEGORY, DEMO_ENCRYPTION_CATEGORY, DEMO_STORE_CATEGORY, DEMO_SETUP_COMPLETED_CATEGORY];
        expect(DEMO_MIGRATION_PERMISSIONS).toEqual({
            ...DEMO_PERMISSIONS.admin,
            'view custom category': old,
            'view custom data': old,
            'create custom data': old,
            'edit custom data': old,
            'delete custom data': old,
        });
        expect(V000_DEMO.permissions).toBe(DEMO_MIGRATION_PERMISSIONS);
    });

    it('lists every recognisable text of the old seed in the migration\'s DEMO_STRINGS', () => {
        for (const text of oldSeedTexts()) {
            const own = DEMO_STRINGS.some((s) => text.includes(s));
            // Texts the core seed shares (the read client, the backend address) are the core list's job.
            const shared = CORE_DEMO_STRINGS.some((s) => text.includes(s) && coreSeedText.includes(s));
            expect(own || shared, text).toBe(true);
        }
    });

    it('lists only strings of the old seed, none the core list has already', () => {
        const oldSeedText = JSON.stringify(DEMO_OLD_SEED) + DEMO_OLD_PUBLIC_KEY;
        for (const s of DEMO_STRINGS) {
            expect(oldSeedText.includes(s), s).toBe(true);
            expect(CORE_DEMO_STRINGS, s).not.toContain(s);
            expect(coreSeedText.includes(s), s).toBe(false);
            expect(s.length, s).toBeGreaterThanOrEqual(7);
        }
    });

    it('lists a distinctive fragment of the real public key (m69), not the PEM frame', () => {
        const fragments = DEMO_STRINGS.filter((s) => DEMO_OLD_PUBLIC_KEY.includes(s));
        expect(fragments.length).toBeGreaterThan(0);
        for (const s of fragments) expect(s).not.toMatch(/BEGIN|END|PUBLIC KEY|^MII/);
    });
});
