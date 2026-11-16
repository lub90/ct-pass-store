import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { throttle } from './throttle';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('throttle', () => {
    it('starts at most perSecond calls in any rolling 1000 ms window', async () => {
        const schedule = throttle(9);
        const starts: number[] = [];
        const all = Promise.all(Array.from({ length: 40 }, () => schedule(async () => void starts.push(Date.now()))));
        await vi.runAllTimersAsync();
        await all;
        expect(starts).toHaveLength(40);
        for (let i = 9; i < starts.length; i++) expect(starts[i]! - starts[i - 9]!).toBeGreaterThanOrEqual(1000);
    });

    it('the first calls start at once', async () => {
        const schedule = throttle(9);
        const fn = vi.fn(async () => 1);
        const all = Array.from({ length: 9 }, () => schedule(fn));
        await vi.advanceTimersByTimeAsync(0);
        expect(fn).toHaveBeenCalledTimes(9);
        await Promise.all(all);
    });

    it('starts in FIFO order and returns each result', async () => {
        const schedule = throttle(2);
        const order: number[] = [];
        const all = Promise.all([1, 2, 3, 4, 5].map((n) => schedule(async () => (order.push(n), n * 2))));
        await vi.runAllTimersAsync();
        expect(await all).toEqual([2, 4, 6, 8, 10]);
        expect(order).toEqual([1, 2, 3, 4, 5]);
    });

    it('a rejected call rejects its own promise only', async () => {
        const schedule = throttle(9);
        const bad = schedule(async () => Promise.reject(new Error('x')));
        const good = schedule(async () => 'ok');
        await expect(bad).rejects.toThrow('x');
        await expect(good).resolves.toBe('ok');
    });
});
