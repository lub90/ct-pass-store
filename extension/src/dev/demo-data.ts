/**
 * Invented demo data for `npm run dev` (spec 13.6): no real people, no real instance, no real secrets. Names and ids
 * are made up; the backend address uses the reserved `.invalid` domain; the machine client's key is the bytes 1 to 32,
 * an obviously fake but well-formed Ed25519 key.
 *
 * Plain data only (no imports at run time, no calls at the top level): `scripts/check-dist.js` imports this file with
 * Node to read `DEMO_STRINGS`, and a production build must be able to drop it whole.
 */
import type { Permissions } from '../ct/types';

/** Invented ChurchTools person ids of the demo admin and user. */
export const DEMO_ADMIN_ID = 9001;
export const DEMO_USER_ID = 9002;

export const DEMO_MODULE_ID = 9000;
export const DEMO_SETTINGS_CATEGORY = 9011;
export const DEMO_ACCESS_CATEGORY = 9012;
/** Only in the `reconnect` scenario (a running installation); the setup creates them. */
export const DEMO_ENCRYPTION_CATEGORY = 9013;
export const DEMO_STORE_CATEGORY = 9014;

export const DEMO_BACKEND_URL = 'https://passwoerter.demo.invalid';
export const DEMO_OAUTH_CLIENT = 'demo-oauth-client';
/**
 * The setup scenarios (`setup-needed`, `reconnect`): ChurchTools as the wizard sees it, under an `https` address (the
 * wizard refuses another), and two backend addresses the demo answers for: one waiting for its setup, one set up for
 * another ChurchTools (its answer names `DEMO_FOREIGN_CT_ORIGIN`, so the binding check fails).
 */
export const DEMO_CT_ORIGIN = 'https://gemeinde.demo.invalid';
export const DEMO_SETUP_BACKEND_URL = 'https://neues-backend.demo.invalid';
export const DEMO_FOREIGN_BACKEND_URL = 'https://fremdes-backend.demo.invalid';
export const DEMO_FOREIGN_CT_ORIGIN = 'https://andere-gemeinde.demo.invalid';
/** A placeholder, not a key: the reconnect scenario only needs `encryptionSettings` to hold a value. */
export const DEMO_PUBLIC_KEY = '-----BEGIN PUBLIC KEY-----\nDEMO-KEIN-SCHLUESSEL\n-----END PUBLIC KEY-----\n';
/**
 * Only in the `migration` scenario: a real RSA-4096 public key (exponent 65537), so the migration's backup passes the
 * restore's own check (wizard spec 8.2 step 1). Generated for the demo; its private key was never kept.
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
/** The ChurchTools password every demo person „has“ (the fake backend asks for it before a change). */
export const DEMO_CT_PASSWORD = 'demo-passwort';
/** Where the demo keeps its state (`localStorage`, development only). */
export const DEMO_STORAGE_KEY = 'cps-demo-state';

/** Only in the `migration` scenario (an old installation): the old marker category and the old API user. */
export const DEMO_SETUP_COMPLETED_CATEGORY = 9015;
export const DEMO_OLD_API_USER_ID = 9007;

const GROUPS = { users: 9101, admins: 9102 } as const;
export const DEMO_SERVICE_USER_ID = 9006;

/** The demo world. `marker` carries the demo marker (spec 13.5); everything else is what the fakes start with. */
export const DEMO_SEED = {
    marker: '__DEMO__',
    persons: [
        { id: DEMO_ADMIN_ID, firstName: 'Ada', lastName: 'Beispielmann' },
        { id: DEMO_USER_ID, firstName: 'Bruno', lastName: 'Platzhalterberg' },
        { id: 9003, firstName: 'Clara', lastName: 'Erfundenreich' },
        { id: 9004, firstName: 'Dario', lastName: 'Fiktivo' },
        { id: 9005, firstName: 'Edda', lastName: 'Ausgedachtova', archived: true },
        { id: DEMO_SERVICE_USER_ID, firstName: 'Demo', lastName: 'Dienstkonto', cmsUserId: 'ctpassstore-api', statusId: 1 },
    ],
    groups: [
        { id: GROUPS.users, name: 'Demo-Gruppe Passwortnutzer', memberIds: [DEMO_ADMIN_ID, DEMO_USER_ID, 9003, 9004, 9005] },
        { id: GROUPS.admins, name: 'Demo-Gruppe Passwortadmins', memberIds: [DEMO_ADMIN_ID] },
    ],
    /** One role per group (rights go to every role of a group). */
    groupRoles: [
        { id: 9201, groupId: GROUPS.users, isDefault: true },
        { id: 9202, groupId: GROUPS.admins, isDefault: true },
    ],
    categories: [
        { id: DEMO_SETTINGS_CATEGORY, name: 'settings', shorty: 'settings' },
        { id: DEMO_ACCESS_CATEGORY, name: 'access', shorty: 'access' },
    ],
    /** The two categories a running installation has besides (the `reconnect` scenario). */
    installedCategories: [
        { id: DEMO_ENCRYPTION_CATEGORY, name: 'encryptionSettings', shorty: 'eSett' },
        { id: DEMO_STORE_CATEGORY, name: 'passwordStore', shorty: 'pwdSt' },
    ],
    settings: {
        schema: 2,
        revision: 1,
        requirePasswordForPasswordChange: true,
        allowCustomPassword: true,
        passwordLength: 16,
        backendUrl: DEMO_BACKEND_URL,
        oauthClientId: DEMO_OAUTH_CLIENT,
    },
    access: {
        schema: 2,
        revision: 1,
        groups: {
            users: { groupId: GROUPS.users, createdBySetup: true },
            admins: { groupId: GROUPS.admins, createdBySetup: true },
        },
        serviceUser: { personId: DEMO_SERVICE_USER_ID, createdBySetup: true },
        machineClients: [
            {
                id: 'demo-lesezugriff',
                name: 'Demo-Lesezugriff',
                publicKeys: ['AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA='],
                permissions: ['entries:read'],
                createdAt: '2026-01-01',
            },
        ],
    },
    /** Stored passwords by person id (invented). */
    entries: { [DEMO_ADMIN_ID]: 'Demo-Kennwort-ada-1!' } as Record<number, string>,
    backendVersion: '0.1.0',
};

/** What the demo person may do: the admin everything on both categories, the user only read the settings. */
export const DEMO_PERMISSIONS: { admin: Permissions; user: Permissions } = {
    admin: {
        view: true,
        'create custom category': true,
        'view custom category': [DEMO_SETTINGS_CATEGORY, DEMO_ACCESS_CATEGORY],
        'edit custom category': [],
        'delete custom category': [],
        'view custom data': [DEMO_SETTINGS_CATEGORY, DEMO_ACCESS_CATEGORY],
        'create custom data': [DEMO_SETTINGS_CATEGORY, DEMO_ACCESS_CATEGORY],
        'edit custom data': [DEMO_SETTINGS_CATEGORY, DEMO_ACCESS_CATEGORY],
        'delete custom data': [DEMO_SETTINGS_CATEGORY, DEMO_ACCESS_CATEGORY],
    },
    user: {
        view: true,
        'create custom category': false,
        'view custom category': [DEMO_SETTINGS_CATEGORY],
        'edit custom category': [],
        'delete custom category': [],
        'view custom data': [DEMO_SETTINGS_CATEGORY],
        'create custom data': [],
        'edit custom data': [],
        'delete custom data': [],
    },
};

/** The operator of the `reconnect` scenario (O1: everything on all four categories, wizard spec 3.4). */
const ALL_CATEGORIES = [DEMO_SETTINGS_CATEGORY, DEMO_ACCESS_CATEGORY, DEMO_ENCRYPTION_CATEGORY, DEMO_STORE_CATEGORY];
export const DEMO_OPERATOR_PERMISSIONS: Permissions = {
    ...DEMO_PERMISSIONS.admin,
    'view custom category': ALL_CATEGORIES,
    'view custom data': ALL_CATEGORIES,
    'create custom data': ALL_CATEGORIES,
    'edit custom data': ALL_CATEGORIES,
    'delete custom data': ALL_CATEGORIES,
};

/** The groups the demo admin has the „view group“ right on. */
export const DEMO_ADMIN_VIEW_GROUPS: number[] = [GROUPS.users, GROUPS.admins];

/**
 * Texts of the demo data that must never appear in a production build (`check-dist`). `demo-data.test.ts` checks
 * that every name of the seed is listed here.
 */
export const DEMO_STRINGS: string[] = [
    'Beispielmann',
    'Platzhalterberg',
    'Erfundenreich',
    'Dienstkonto',
    'Fiktivo',
    'Ausgedachtova',
    'Demo-Gruppe',
    'Demo-Lesezugriff',
    'demo-lesezugriff',
    'Demo-Kennwort',
    'demo.invalid',
    DEMO_OAUTH_CLIENT,
    DEMO_CT_PASSWORD,
    DEMO_STORAGE_KEY,
    'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA',
    'DEMO-KEIN-SCHLUESSEL',
    // DEMO_OLD_PUBLIC_KEY (m69): a piece of the key itself, not of the PEM frame every key shares.
    'yTz0HhZaSycBo2vUxB7z',
    'Altschnittstelle',
    'ctpassstore-alt',
    'Defekter Client',
    'defekter-client',
];

/**
 * The `migration` scenario (wizard spec 7): an old installation. Old `settings` (layout 1: admins, read access list,
 * machine clients, one of them invalid, a short password length), the `setupCompleted` marker, a real public key and
 * two stored passwords; the old API user (an invented person) holds write rights on the stored data.
 */
// Literals only, no member access on DEMO_SEED: the production build must drop this module whole (check-dist).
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
    oldApiUser: { id: DEMO_OLD_API_USER_ID, firstName: 'Alter', lastName: 'Altschnittstelle', cmsUserId: 'ctpassstore-alt' },
};

/** What the old API user holds: write rights on the settings and the stored data, and a view right. */
export const DEMO_OLD_API_GRANTS = [
    { domainType: 'person', domainId: DEMO_OLD_API_USER_ID, right: 'edit custom data', ids: [DEMO_SETTINGS_CATEGORY, DEMO_STORE_CATEGORY] },
    { domainType: 'person', domainId: DEMO_OLD_API_USER_ID, right: 'create custom data', ids: [DEMO_ENCRYPTION_CATEGORY, DEMO_STORE_CATEGORY] },
    { domainType: 'person', domainId: DEMO_OLD_API_USER_ID, right: 'view custom data', ids: [DEMO_SETTINGS_CATEGORY] },
] as const;

/** The operator of the `migration` scenario: the rights on the old installation's four categories. */
const OLD_CATEGORIES = [DEMO_SETTINGS_CATEGORY, DEMO_ENCRYPTION_CATEGORY, DEMO_STORE_CATEGORY, DEMO_SETUP_COMPLETED_CATEGORY];
export const DEMO_MIGRATION_PERMISSIONS: Permissions = {
    ...DEMO_PERMISSIONS.admin,
    'view custom category': OLD_CATEGORIES,
    'view custom data': OLD_CATEGORIES,
    'create custom data': OLD_CATEGORIES,
    'edit custom data': OLD_CATEGORIES,
    'delete custom data': OLD_CATEGORIES,
};
