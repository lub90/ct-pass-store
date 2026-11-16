/**
 * A scheduler that starts at most `perSecond` calls in any rolling 1000 ms window (a sliding window of start times),
 * in FIFO order. The restore uses it for every ChurchTools request (9 per second, under the ~600 per minute limit).
 * A call's own result or error goes to its caller only; the queue goes on.
 */
export function throttle(perSecond: number): <T>(call: () => Promise<T>) => Promise<T> {
    const starts: number[] = [];
    let gate: Promise<void> = Promise.resolve();
    return <T>(call: () => Promise<T>): Promise<T> => {
        const started = gate.then(async () => {
            for (;;) {
                const now = Date.now();
                while (starts.length > 0 && now - starts[0]! >= 1000) starts.shift();
                if (starts.length < perSecond) break;
                await new Promise((resolve) => setTimeout(resolve, 1000 - (now - starts[0]!)));
            }
            starts.push(Date.now());
        });
        gate = started;
        return started.then(call);
    };
}
