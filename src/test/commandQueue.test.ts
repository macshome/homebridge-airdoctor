import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandQueue, type QueuedCommand } from '../api/commandQueue.js';

describe('CommandQueue', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    const sent: { cmd: QueuedCommand; at: number }[] = [];
    const q = new CommandQueue({
      publish: async (cmd) => { sent.push({ cmd, at: Date.now() }); },
      settleMs: 400, minGapMs: 3000, replyTimeoutMs: 8000,
    });
    return { q, sent };
  };

  it('coalesces a burst of the same command into one send', async () => {
    const { q, sent } = setup();
    for (const v of [1, 2, 3, 4]) q.enqueue({ command: 'FAN-SPEED-CONTROL', value: v });
    await vi.advanceTimersByTimeAsync(500);
    expect(sent.map((s) => s.cmd.value)).toEqual([4]);
  });

  it('sends one at a time: waits for the status reply and a minimum gap', async () => {
    const { q, sent } = setup();
    const t0 = Date.now();
    q.enqueue({ command: 'SWITCH-CONTROL', value: true });
    q.enqueue({ command: 'FAN-SPEED-CONTROL', value: 3 });
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toHaveLength(1);
    q.statusReceived(); // reply after ~0.5 s
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toHaveLength(1); // still inside the 3 s gap
    await vi.advanceTimersByTimeAsync(1500);
    expect(sent).toHaveLength(2);
    expect(sent[1].at - sent[0].at).toBeGreaterThanOrEqual(3000);
    expect(sent[0].at - t0).toBe(400);
  });

  it('moves on after the reply timeout when the device stays silent', async () => {
    const { q, sent } = setup();
    q.enqueue({ command: 'SWITCH-CONTROL', value: true });
    q.enqueue({ command: 'CHILD-LOCK-CONTROL', value: true });
    await vi.advanceTimersByTimeAsync(400 + 7900);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent).toHaveLength(2);
  });

  it('replaces a queued, unsent command with the newer value', async () => {
    const { q, sent } = setup();
    q.enqueue({ command: 'SWITCH-CONTROL', value: true });
    q.enqueue({ command: 'FAN-SPEED-CONTROL', value: 2 });
    await vi.advanceTimersByTimeAsync(500);
    q.enqueue({ command: 'FAN-SPEED-CONTROL', value: 4 });
    q.statusReceived();
    await vi.advanceTimersByTimeAsync(3000);
    expect(sent.map((s) => [s.cmd.command, s.cmd.value])).toEqual([['SWITCH-CONTROL', true], ['FAN-SPEED-CONTROL', 4]]);
  });

  it('skips a command when skip() says the device already has the value', async () => {
    const { q, sent } = setup();
    q.enqueue({ command: 'CHILD-LOCK-CONTROL', value: true, skip: () => true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toHaveLength(0);
  });

  it('reports publish errors and keeps going', async () => {
    const errors: string[] = [];
    let n = 0;
    const q = new CommandQueue({
      publish: async () => { if (n++ === 0) throw new Error('offline'); },
      onError: (c, e) => errors.push(`${c.command}: ${(e as Error).message}`),
      settleMs: 0, minGapMs: 100, replyTimeoutMs: 100,
    });
    q.enqueue({ command: 'SWITCH-CONTROL', value: true });
    q.enqueue({ command: 'DIM-CONTROL', value: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(errors).toEqual(['SWITCH-CONTROL: offline']);
    expect(n).toBe(2);
  });
});
