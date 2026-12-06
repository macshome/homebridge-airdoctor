import { describe, expect, it } from 'vitest';
import { ServerClock } from '../api/clock.js';

describe('ServerClock', () => {
  const local = Date.parse('2026-12-05T15:57:28Z');

  it('learns the offset of a machine whose clock is hours behind', () => {
    const c = new ServerClock();
    const offset = c.observe('Sun, 06 Dec 2026 02:27:28 GMT', local);
    expect(offset).toBe(10.5 * 3600_000);
    expect(c.offset).toBe(10.5 * 3600_000);
  });

  it('ignores the Date header\'s whole-second rounding', () => {
    const c = new ServerClock();
    expect(c.observe('Sat, 05 Dec 2026 15:57:29 GMT', local)).toBeUndefined();
    expect(c.offset).toBe(0);
  });

  it('reports when a skew is fixed, and ignores bad headers', () => {
    const c = new ServerClock();
    c.observe('Sat, 05 Dec 2026 16:57:28 GMT', local);
    expect(c.observe('Sat, 05 Dec 2026 15:57:28 GMT', local)).toBe(0);
    expect(c.observe('not a date', local)).toBeUndefined();
    expect(c.observe(null, local)).toBeUndefined();
  });

  it('signs IoT URLs with server time', async () => {
    const { presignIotUrl } = await import('../api/aws.js');
    const c = new ServerClock();
    c.observe(new Date(Date.now() + 10 * 3600_000).toUTCString());
    const url = new URL(presignIotUrl({ accessKeyId: 'AK', secretAccessKey: 's', sessionToken: 't' }, c.date()));
    const signed = url.searchParams.get('X-Amz-Date')!;
    const signedMs = Date.parse(`${signed.slice(0, 4)}-${signed.slice(4, 6)}-${signed.slice(6, 8)}T${signed.slice(9, 11)}:${signed.slice(11, 13)}:${signed.slice(13, 15)}Z`);
    expect(Math.abs(signedMs - (Date.now() + 10 * 3600_000))).toBeLessThan(5000);
  });
});
