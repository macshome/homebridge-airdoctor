/**
 * A clock corrected by the AirDoctor server's Date header. The IoT WebSocket URL is SigV4-signed with
 * the local time, and AWS rejects signatures more than 5 minutes off, so a Homebridge machine with a
 * wrong clock (common in VMs) could log in and read the device list but never connect for live
 * updates. The AWS SDK corrects its own requests; this does the same for the URL we sign ourselves.
 */
export class ServerClock {
  private offsetMs = 0;

  /** Milliseconds to add to the local clock to get server time. */
  get offset(): number {
    return this.offsetMs;
  }

  now(): number {
    return Date.now() + this.offsetMs;
  }

  date(): Date {
    return new Date(this.now());
  }

  /**
   * Update from an HTTP Date header (one-second resolution). Returns the new offset when it moved by
   * more than a few seconds, so the caller can log it.
   */
  observe(dateHeader: string | null | undefined, localMs = Date.now()): number | undefined {
    const server = dateHeader ? Date.parse(dateHeader) : NaN;
    if (!Number.isFinite(server)) return undefined;
    // The header is truncated to whole seconds, so ignore differences under 2 s.
    const offset = Math.abs(server - localMs) < 2000 ? 0 : server - localMs;
    const changed = Math.abs(offset - this.offsetMs) > 5000;
    this.offsetMs = offset;
    return changed ? offset : undefined;
  }
}
