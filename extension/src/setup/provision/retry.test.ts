import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CtForbiddenError, CtHttpError } from '@/ct/errors';
import { withRightsRetry } from './retry';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('withRightsRetry', () => {
    it('retries a 403 right after granting, waiting 1, 2 and 4 seconds', async () => {
        const call = vi.fn().mockRejectedValueOnce(new CtForbiddenError()).mockRejectedValueOnce(new CtForbiddenError()).mockResolvedValue('ok');
        const result = withRightsRetry(call);
        await vi.advanceTimersByTimeAsync(0);
        expect(call).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(999);
        expect(call).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(call).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1999);
        expect(call).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1);
        await expect(result).resolves.toBe('ok');
        expect(call).toHaveBeenCalledTimes(3);
    });

    it('rethrows the last 403 when every wait is used up', async () => {
        const call = vi.fn().mockRejectedValue(new CtForbiddenError('nope', 'view group'));
        const result = withRightsRetry(call);
        const settled = result.catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000);
        expect(await settled).toMatchObject({ name: 'CtForbiddenError', missing: 'view group' });
        expect(call).toHaveBeenCalledTimes(4);
    });

    it("other errors aren't retried", async () => {
        const call = vi.fn().mockRejectedValue(new CtHttpError(500));
        await expect(withRightsRetry(call)).rejects.toMatchObject({ status: 500 });
        expect(call).toHaveBeenCalledTimes(1);
    });

    it('takes its own waits and its own retry condition', async () => {
        const call = vi.fn().mockRejectedValueOnce(new Error('later')).mockResolvedValue(7);
        const result = withRightsRetry(call, [10], (e) => e instanceof Error && e.message === 'later');
        await vi.advanceTimersByTimeAsync(10);
        await expect(result).resolves.toBe(7);
        const none = vi.fn().mockRejectedValue(new CtForbiddenError());
        await expect(withRightsRetry(none, [])).rejects.toBeInstanceOf(CtForbiddenError);
        expect(none).toHaveBeenCalledTimes(1);
    });
});
