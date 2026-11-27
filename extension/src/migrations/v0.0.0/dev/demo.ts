/**
 * The demo scenario `migration` of `npm run dev` (spec 13.6, wizard spec 7): an old installation (v0.0.0). Invented
 * data like `src/dev/demo-data.ts`; `demo-strings.ts` lists its texts for `check-dist`. `src/dev/services.ts` offers
 * it through its hook.
 *
 * Literals only at the top level (no calls, no spreads, no member access): the production build must drop this module
 * whole (check-dist).
 * `values()` carries the demo marker (`tagDemo`), so the marker is in the code wherever the scenario is bundled.
 */
import type { CtValue, Permissions } from 'ct-utils';
import {
    DEMO_ADMIN_ID,
    DEMO_BACKEND_URL,
    DEMO_ENCRYPTION_CATEGORY,
    DEMO_SETTINGS_CATEGORY,
    DEMO_STORE_CATEGORY,
    DEMO_USER_ID,
} from '@/dev/demo-data';
import { tagDemo } from '@/dev/marker';
import type { ExtraDemoScenario } from '@/dev/services';

type Grant = ExtraDemoScenario['grants'][number];

/**
 * A real RSA-4096 public key (exponent 65537), so the migration's backup passes the restore's own check (wizard spec
 * 8.2 step 1). Generated for the demo; its private key was never kept.
 */
export const DEMO_OLD_PUBLIC_KEY =
    '-----BEGIN PUBLIC KEY-----\n' +
    'MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAyTz0HhZaSycBo2vUxB7z\n' +
    'eMxpVUL6gZxoyupGIQ8SedCqdg7JYP4bAKFVgAVe93NOQ/rTIkma9w/TfPahko3H\n' +
    'KRXSYlSXXMR8pXyO52AE0ILhwre0iobTf5ZoByk6FEbVKe+1ku9KmNlXhxXKPiXJ\n' +
    'H6RRxPIl/9mMLK0v6LKVksKIh9DaCGimOPqgIWihWA9Bf1V9kV+3Oih2V2lJEKJS\n' +
    'TsT01jSEFf+RtzObxggtrUTE6vrqByUZ2Wb8OjLzqpZ5UZdp+KUJ4gkdXHXBK75h\n' +
    'keZ7/eTmwyHDgs0NyNkFTDhBqrPTs0KPQg2O7df1gs5/e1Hlel8YimBvOehwZ9q9\n' +
    'hrGJBjZ4kumJziQcHH2TomTL+vNmJBvtKtdpbajzkmDf8CKqTD9IOCK6nhCR1eRv\n' +
    'tI8owGOePtcPicdo2yvXdo08j+VBlixhJ4FZmLWihJpTVwfEj5YZ7+uEDyzd33Z7\n' +
    'GejLFPvNQcAwEYkTBKCj2svefU0iaik4NKS3Lv7iR/M3S9okmp5lGBvHMhJA1he+\n' +
    'JmcMPJ404evF4SSWYhVM9u2jo5r5mdz0oiRBnWG8kYe8Xl0vBWMTgN8+XiiML+lS\n' +
    'AaCd+LIUqcUFXNmspT6Q2HY+sq033t6XTf7nTUYZ/JWJgEcuogbRkEVy12SewylG\n' +
    'GR1sClgfiXyAnjVgexzBzFECAwEAAQ==\n' +
    '-----END PUBLIC KEY-----\n';

/** The old marker category and the old API user. */
export const DEMO_SETUP_COMPLETED_CATEGORY = 9015;
export const DEMO_OLD_API_USER_ID = 9007;
const OLD_API_USER = { id: DEMO_OLD_API_USER_ID, firstName: 'Alter', lastName: 'Altschnittstelle', cmsUserId: 'ctpassstore-alt' };

/**
 * The old installation: old `settings` (layout 1: admins, read access list, machine clients, one of them invalid, a
 * short password length), the `setupCompleted` marker, a real public key and two stored passwords; the old API user
 * (an invented person) holds write rights on the stored data.
 */
export const DEMO_OLD_SEED = {
    settings: {
        requirePasswordForPasswordChange: true,
        allowCustomPassword: true,
        passwordLength: 8,
        backendUrl: DEMO_BACKEND_URL,
        adminUsers: [DEMO_ADMIN_ID, 9003, 9999],
        readAccessUsers: [DEMO_USER_ID],
        machineClients: [
            { id: 'demo-lesezugriff', name: 'Demo-Lesezugriff', publicKeys: ['AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA='], permissions: ['entries:read'], createdAt: '2026-01-01' },
            { id: 'defekter-client', name: 'Defekter Client', publicKeys: ['zu-kurz'], permissions: ['entries:read'], createdAt: '2026-01-01' },
        ],
    },
    setupCompleted: { setupCompleted: true },
    /** Two stored passwords (not real: the text is base64 of an invented word). */
    passwordStore: [
        { personId: DEMO_ADMIN_ID, secondaryPwd: 'ZGVtby1laW50cmFnLWFkYQ==' },
        { personId: DEMO_USER_ID, secondaryPwd: 'ZGVtby1laW50cmFnLWJydW5v' },
    ],
    oldApiUser: OLD_API_USER,
};

/** What the old API user holds: write rights on the settings and the stored data, and a view right. */
export const DEMO_OLD_API_GRANTS: Grant[] = [
    { domainType: 'person', domainId: DEMO_OLD_API_USER_ID, right: 'edit custom data', ids: [DEMO_SETTINGS_CATEGORY, DEMO_STORE_CATEGORY] },
    { domainType: 'person', domainId: DEMO_OLD_API_USER_ID, right: 'create custom data', ids: [DEMO_ENCRYPTION_CATEGORY, DEMO_STORE_CATEGORY] },
    { domainType: 'person', domainId: DEMO_OLD_API_USER_ID, right: 'view custom data', ids: [DEMO_SETTINGS_CATEGORY] },
];

/** The operator: the demo admin's rights (`DEMO_PERMISSIONS.admin`), on the old installation's four categories. */
const OLD_CATEGORIES = [DEMO_SETTINGS_CATEGORY, DEMO_ENCRYPTION_CATEGORY, DEMO_STORE_CATEGORY, DEMO_SETUP_COMPLETED_CATEGORY];
export const DEMO_MIGRATION_PERMISSIONS: Permissions = {
    view: true,
    'create custom category': true,
    'view custom category': OLD_CATEGORIES,
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': OLD_CATEGORIES,
    'create custom data': OLD_CATEGORIES,
    'edit custom data': OLD_CATEGORIES,
    'delete custom data': OLD_CATEGORIES,
};

/** The old installation's values (layout 1), see `DEMO_OLD_SEED`. */
function oldValues(): CtValue[] {
    return tagDemo([
        { id: 1, dataCategoryId: DEMO_SETTINGS_CATEGORY, value: JSON.stringify(DEMO_OLD_SEED.settings) },
        { id: 2, dataCategoryId: DEMO_SETUP_COMPLETED_CATEGORY, value: JSON.stringify(DEMO_OLD_SEED.setupCompleted) },
        { id: 3, dataCategoryId: DEMO_ENCRYPTION_CATEGORY, value: JSON.stringify({ publicKey: DEMO_OLD_PUBLIC_KEY }) },
        ...DEMO_OLD_SEED.passwordStore.map((entry, i) => ({ id: 4 + i, dataCategoryId: DEMO_STORE_CATEGORY, value: JSON.stringify(entry) })),
    ]);
}

export const V000_DEMO: ExtraDemoScenario<'migration'> = {
    id: 'migration',
    label: 'Datenumstellung (alte Installation)',
    values: oldValues,
    persons: [OLD_API_USER],
    categories: [
        { id: DEMO_SETTINGS_CATEGORY, name: 'settings', shorty: 'settings' },
        { id: DEMO_ENCRYPTION_CATEGORY, name: 'encryptionSettings', shorty: 'eSett' },
        { id: DEMO_STORE_CATEGORY, name: 'passwordStore', shorty: 'pwdSt' },
        { id: DEMO_SETUP_COMPLETED_CATEGORY, name: 'setupCompleted', shorty: 'setupC' },
    ],
    permissions: DEMO_MIGRATION_PERMISSIONS,
    grants: DEMO_OLD_API_GRANTS,
    viewAllGroups: true,
};
