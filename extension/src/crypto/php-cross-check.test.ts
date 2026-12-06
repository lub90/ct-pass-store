import { describe, expect, it } from 'vitest';
import { phpCrossCheckMode } from './php-cross-check';

describe('phpCrossCheckMode', () => {
    it("runs when CPS_PHP_CROSS_CHECK is exactly '1', whatever is installed", () => {
        for (const hasPhp of [true, false]) {
            for (const hasVendor of [true, false]) {
                expect(phpCrossCheckMode({ CPS_PHP_CROSS_CHECK: '1' }, hasPhp, hasVendor)).toBe('run');
            }
        }
    });

    it('runs without the opt-in when PHP and backend/vendor are both there', () => {
        expect(phpCrossCheckMode({}, true, true)).toBe('run');
    });

    it('skips without the opt-in when PHP or backend/vendor is missing', () => {
        expect(phpCrossCheckMode({}, true, false)).toBe('skip');
        expect(phpCrossCheckMode({}, false, true)).toBe('skip');
        expect(phpCrossCheckMode({}, false, false)).toBe('skip');
    });

    it.each(['0', 'true', '', ' 1', '11'])('%j is not the opt-in', (value) => {
        expect(phpCrossCheckMode({ CPS_PHP_CROSS_CHECK: value }, false, false)).toBe('skip');
        expect(phpCrossCheckMode({ CPS_PHP_CROSS_CHECK: value }, true, true)).toBe('run');
    });

    it('CI plays no role', () => {
        expect(phpCrossCheckMode({ CI: 'true' }, false, false)).toBe('skip');
        expect(phpCrossCheckMode({ CI: 'false' }, false, false)).toBe('skip');
    });
});
