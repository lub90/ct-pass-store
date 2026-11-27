import * as v from 'valibot';

/**
 * Schemas of the values only the old installation (v0.0.0) has (wizard spec 8.1). Unknown fields are allowed, like the
 * live schemas do.
 */

const PersonId = v.pipe(v.number(), v.safeInteger(), v.minValue(1));

/** The old unversioned `settings` value. The old `machineClients` entries are checked by the migration, not here. */
export const OldSettingsSchema = v.looseObject({
    requirePasswordForPasswordChange: v.boolean(),
    allowCustomPassword: v.boolean(),
    adminUsers: v.array(PersonId),
    readAccessUsers: v.array(PersonId),
    passwordLength: v.pipe(v.number(), v.integer(), v.minValue(8)),
    backendUrl: v.string(),
    machineClients: v.optional(v.array(v.unknown())),
});

/** The old installation's marker category. */
export const SetupCompletedSchema = v.looseObject({ setupCompleted: v.boolean() });
