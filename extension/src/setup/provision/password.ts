/**
 * The service user's password (wizard spec 5 step 6, W8): 32 characters from `[A-Za-z0-9]`, at least one upper case
 * letter, one lower case letter and one digit, and no part of the person's name (`ctpassstore`, `api`, any case: the
 * ChurchTools name rule). It exists only in memory: never logged, stored or put into an error message.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const LENGTH = 32;
/** The largest multiple of 62 that fits in a byte: bytes from here on are dropped, so every character is equally likely. */
const LIMIT = 256 - (256 % ALPHABET.length);
const FORBIDDEN = ['ctpassstore', 'api'];
/** A valid candidate comes up in over 99 % of draws; this many failures mean the randomness is broken. */
const MAX_CANDIDATES = 100;

const valid = (password: string): boolean =>
    /[A-Z]/.test(password) && /[a-z]/.test(password) && /[0-9]/.test(password) && !FORBIDDEN.some((part) => password.toLowerCase().includes(part));

const cryptoRandom = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));

/** `random(n)` returns `n` random bytes (default `crypto.getRandomValues`); every byte is used in order. */
export function generateServicePassword(random: (n: number) => Uint8Array = cryptoRandom): string {
    let pool: Uint8Array = new Uint8Array(0);
    let next = 0;
    const char = (): string => {
        for (;;) {
            if (next >= pool.length) {
                pool = random(LENGTH);
                next = 0;
            }
            const byte = pool[next++]!;
            if (byte < LIMIT) return ALPHABET[byte % ALPHABET.length]!;
        }
    };
    for (let attempt = 0; attempt < MAX_CANDIDATES; attempt++) {
        let candidate = '';
        while (candidate.length < LENGTH) candidate += char();
        if (valid(candidate)) return candidate;
    }
    throw new Error('Could not generate a valid service-user password; the random source looks broken');
}
