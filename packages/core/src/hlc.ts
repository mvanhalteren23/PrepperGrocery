/**
 * Hybrid Logical Clock — SPEC 2.2.
 *
 * Every event and field edit is stamped on the device. Ordering by HLC is used
 * for every conflict decision; server time never decides who wins.
 * Encoded form (see @pantry/contracts HlcString): "<15-digit wall ms>-<4 hex counter>-<device id>",
 * so plain string comparison gives the correct total order.
 */

export interface Hlc {
  wallMs: number;
  counter: number;
  deviceId: string;
}

const MAX_COUNTER = 0xffff;
const DEVICE_ID = /^[A-Za-z0-9_.-]{1,64}$/;

export class ClockDriftError extends Error {
  constructor(remoteMs: number, localMs: number) {
    super(`Remote clock is ${remoteMs - localMs} ms ahead of this device, beyond the allowed drift`);
    this.name = "ClockDriftError";
  }
}

export function encodeHlc(h: Hlc): string {
  if (!Number.isSafeInteger(h.wallMs) || h.wallMs < 0 || h.wallMs > 999_999_999_999_999) {
    throw new RangeError(`HLC wall time out of range: ${h.wallMs}`);
  }
  if (!Number.isInteger(h.counter) || h.counter < 0 || h.counter > MAX_COUNTER) {
    throw new RangeError(`HLC counter out of range: ${h.counter}`);
  }
  if (!DEVICE_ID.test(h.deviceId)) throw new RangeError(`Invalid device id: ${h.deviceId}`);
  return `${String(h.wallMs).padStart(15, "0")}-${h.counter.toString(16).padStart(4, "0")}-${h.deviceId}`;
}

export function decodeHlc(s: string): Hlc {
  const m = /^(\d{15})-([0-9a-f]{4})-([A-Za-z0-9_.-]{1,64})$/.exec(s);
  if (!m) throw new RangeError(`Invalid HLC string: ${s}`);
  return { wallMs: Number(m[1]), counter: parseInt(m[2]!, 16), deviceId: m[3]! };
}

/** Total order: wall time, then counter, then device id. Equivalent to string order. */
export function compareHlc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface HlcClockOptions {
  deviceId: string;
  /** Physical clock; injectable for tests. */
  now?: () => number;
  /** Reject remote timestamps further ahead than this (default 24 h). */
  maxDriftMs?: number;
  /** Restore state persisted from a previous run so time never goes backwards. */
  last?: string;
}

export class HlcClock {
  private wallMs: number;
  private counter: number;
  private readonly deviceId: string;
  private readonly physical: () => number;
  private readonly maxDriftMs: number;

  constructor(opts: HlcClockOptions) {
    if (!DEVICE_ID.test(opts.deviceId)) throw new RangeError(`Invalid device id: ${opts.deviceId}`);
    this.deviceId = opts.deviceId;
    this.physical = opts.now ?? (() => Date.now());
    this.maxDriftMs = opts.maxDriftMs ?? 24 * 60 * 60 * 1000;
    const last = opts.last ? decodeHlc(opts.last) : undefined;
    this.wallMs = last?.wallMs ?? 0;
    this.counter = last?.counter ?? 0;
  }

  /** Stamp a local event. */
  now(): string {
    const pt = this.physical();
    if (pt > this.wallMs) {
      this.wallMs = pt;
      this.counter = 0;
    } else {
      this.bump();
    }
    return this.current();
  }

  /** Merge a timestamp received from another device, then return a new local stamp after it. */
  receive(remote: string): string {
    const r = decodeHlc(remote);
    const pt = this.physical();
    if (r.wallMs - pt > this.maxDriftMs) throw new ClockDriftError(r.wallMs, pt);

    const maxWall = Math.max(this.wallMs, r.wallMs, pt);
    if (maxWall === this.wallMs && maxWall === r.wallMs) {
      this.counter = Math.max(this.counter, r.counter);
      this.bump();
    } else if (maxWall === this.wallMs) {
      this.bump();
    } else if (maxWall === r.wallMs) {
      this.wallMs = r.wallMs;
      this.counter = r.counter;
      this.bump();
    } else {
      this.wallMs = pt;
      this.counter = 0;
    }
    return this.current();
  }

  /** Last issued timestamp (persist this across app restarts). */
  current(): string {
    return encodeHlc({ wallMs: this.wallMs, counter: this.counter, deviceId: this.deviceId });
  }

  private bump(): void {
    if (this.counter >= MAX_COUNTER) {
      // Counter exhausted within one millisecond: borrow the next millisecond.
      this.wallMs += 1;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
  }
}
