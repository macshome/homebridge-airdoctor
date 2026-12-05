import type { CommandName } from './constants.js';

export interface QueuedCommand {
  command: CommandName;
  value: boolean | number;
  /** Return true to drop the command at send time (for example, the device already has that value). */
  skip?: () => boolean;
}

export interface QueueOptions {
  publish: (cmd: QueuedCommand) => Promise<void>;
  /** Wait this long before the first send, so bursts (a dragged slider) coalesce. */
  settleMs?: number;
  /** Minimum gap between two sends. */
  minGapMs?: number;
  /** Longest wait for the device's status reply before moving on. */
  replyTimeoutMs?: number;
  onError?: (cmd: QueuedCommand, err: unknown) => void;
}

/**
 * Sends one command at a time to a single device. The AirDoctor Wi-Fi module rebooted after a burst
 * of commands, so each send waits for the device's status reply (or a timeout) and a minimum gap.
 * A queued command that has not been sent yet is replaced by a newer one for the same topic.
 */
export class CommandQueue {
  private pending: QueuedCommand[] = [];
  private running = false;
  private lastSent = 0;
  private replyWaiter?: () => void;
  private readonly settleMs: number;
  private readonly minGapMs: number;
  private readonly replyTimeoutMs: number;

  constructor(private readonly opts: QueueOptions) {
    this.settleMs = opts.settleMs ?? 400;
    this.minGapMs = opts.minGapMs ?? 3000;
    this.replyTimeoutMs = opts.replyTimeoutMs ?? 8000;
  }

  get size(): number {
    return this.pending.length;
  }

  enqueue(cmd: QueuedCommand): void {
    const i = this.pending.findIndex((p) => p.command === cmd.command);
    if (i >= 0) this.pending[i] = cmd;
    else this.pending.push(cmd);
    if (!this.running) void this.run();
  }

  /** Call when the device reports its state (event/SENSOR-DATA-CONTROL). */
  statusReceived(): void {
    this.replyWaiter?.();
  }

  clear(): void {
    this.pending = [];
    this.replyWaiter?.();
  }

  private async run(): Promise<void> {
    this.running = true;
    try {
      await sleep(this.settleMs);
      while (this.pending.length) {
        const wait = this.lastSent + this.minGapMs - Date.now();
        if (wait > 0) await sleep(wait);
        const cmd = this.pending.shift();
        if (!cmd) break;
        if (cmd.skip?.()) continue;
        const reply = new Promise<void>((resolve) => {
          const t = setTimeout(resolve, this.replyTimeoutMs);
          this.replyWaiter = () => { clearTimeout(t); resolve(); };
        });
        try {
          this.lastSent = Date.now();
          await this.opts.publish(cmd);
          await reply;
        } catch (err) {
          this.opts.onError?.(cmd, err);
        } finally {
          this.replyWaiter = undefined;
        }
      }
    } finally {
      this.running = false;
    }
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
