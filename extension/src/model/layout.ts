const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The old layout's person lists: a value holding one of them is old, whatever `schema` it carries. */
const hasOldLists = (o: Record<string, unknown>): boolean => 'adminUsers' in o || 'readAccessUsers' in o;

/**
 * A stored `settings` value (parsed) that is layout 2: an object with a numeric `schema` and none of the old layout's
 * person lists. An old value that also carries a `schema` key (Review Focus 1, security review F4) is still old: it
 * needs the backup and the conversion (a converted value of an older installation). The one rule for startup (`isOutdatedLayout`), the backup's
 * `layout` and the migration's facts, so all three agree.
 */
export function isCurrentLayoutSettings(value: unknown): boolean {
    return isObject(value) && typeof value.schema === 'number' && !hasOldLists(value);
}

/**
 * True for the old data layout (spec 6.3): a `setupCompleted` category, or a newest `settings` value that is not
 * layout 2 and holds the old person lists (`adminUsers` or `readAccessUsers`, with or without a `schema` key).
 */
export function isOutdatedLayout(settingsRaw: unknown, categoryNames: string[]): boolean {
    if (categoryNames.includes('setupCompleted')) return true;
    return isObject(settingsRaw) && !isCurrentLayoutSettings(settingsRaw) && hasOldLists(settingsRaw);
}
