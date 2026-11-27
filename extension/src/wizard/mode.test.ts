/** Type layer: a shared step's mode is the setup planner's mode; the migration passes `setup`. */
import { describe, expectTypeOf, it } from 'vitest';
import type { SetupMode } from '@/setup/plan';
import type { WizardMode } from './mode';

describe('WizardMode', () => {
    it('is the setup mode', () => {
        expectTypeOf<WizardMode>().toEqualTypeOf<SetupMode>();
    });
});
