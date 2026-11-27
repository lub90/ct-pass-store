/**
 * Which wizard a shared step (`src/wizard/steps/`) runs in: the setup (wizard spec 5) or the reconnect (6). The
 * migration (7) runs them as in the setup and adds its own parts through the steps' props and slots.
 */
import type { SetupMode } from '@/setup/plan';

export type WizardMode = SetupMode;
