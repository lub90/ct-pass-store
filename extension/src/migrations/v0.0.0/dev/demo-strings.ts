/**
 * Texts of the old installation's demo scenario (`demo.ts`) that must never appear in a production build
 * (`check-dist`), besides those of `src/dev/demo-data.ts`. `demo.test.ts` checks that every recognisable text of the
 * old seed is listed here or in the core list.
 *
 * Plain data, no imports: `scripts/check-dist.js` imports this file with Node to read `DEMO_STRINGS`.
 */
export const DEMO_STRINGS: string[] = [
    // DEMO_OLD_PUBLIC_KEY (m69): a piece of the key itself, not of the PEM frame every key shares.
    'yTz0HhZaSycBo2vUxB7z',
    'Altschnittstelle',
    'ctpassstore-alt',
    'Defekter Client',
    'defekter-client',
    // The start of the admin's stored password (base64 of an invented word, "demo-eintrag-ad…").
    'ZGVtby1laW50cmFnLWFk',
];
