/**
 * Wizard spec 8.3: after an old-layout restore the backup page opens the migration with step 2 marked done (the
 * restored file is the backup). The mark lives only in this tab's memory, is taken once by the next migration view and
 * never goes to any storage: a page reload drops it, and the migration then asks for the backup again (the safe side).
 */
let restored = false;

/** The backup page restored an old-layout file in this tab. */
export function markBackupRestored(): void {
    restored = true;
}

/** Whether a restore was marked; clears the mark. */
export function takeBackupRestored(): boolean {
    const was = restored;
    restored = false;
    return was;
}
