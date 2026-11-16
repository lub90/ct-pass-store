/**
 * Which wizard a shared step (`src/wizard/steps/`) runs in: the setup (wizard spec 5), the reconnect (6) or the
 * migration (7). A step that has no migration-specific behaviour treats `migration` like `setup`.
 */
import type { SetupMode } from '@/setup/plan';

export type WizardMode = SetupMode | 'migration';

/** The part A planner's mode for a step that behaves in the migration as in the setup. */
export const setupModeOf = (mode: WizardMode): SetupMode => (mode === 'migration' ? 'setup' : mode);
