import type { PurifierState, RestDevice } from './api/types.js';

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};
const bool = (v: unknown): boolean | undefined =>
  typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : undefined;

/** Drops undefined values so a partial update never clears known state. */
function compact<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function fromRest(d: RestDevice): Partial<PurifierState> {
  return compact<Partial<PurifierState>>({
    online: bool(d.isOnline),
    deviceSwitch: typeof d.deviceState === 'string' ? d.deviceState.toLowerCase() === 'on' : undefined,
    autoMode: bool(d.fanMode),
    fanSpeed: num(d.fanSpeed),
    childLock: bool(d.childLock),
    dimMode: bool(d.dimMode),
    ionizer: bool(d.ionizer),
    pmvalue: num(d.pmvalue),
    aqi: num(d.aqi),
    hepaPercent: num(d.filterLifeHepa),
    carbonPercent: num(d.filterLifeVoc),
    temperature: num(d.temperature),
    humidity: num(d.humidity),
  });
}

/** Body of event/SENSOR-DATA-CONTROL (full snapshot) or event/SENSOR-DATA-PERIODIC (sensors only). */
export function fromStatus(b: Record<string, unknown>): Partial<PurifierState> {
  return compact<Partial<PurifierState>>({
    deviceSwitch: bool(b.deviceSwitch),
    autoMode: bool(b.autoMode),
    fanSpeed: num(b.fanSpeed),
    childLock: bool(b.childLock),
    dimMode: bool(b.dimMode),
    ionizer: bool(b.ionizer),
    pmvalue: num(b.pmvalue),
    aqi: num(b.aqi),
    hepaPercent: num(b.ultraHepaRemainingPercentage),
    carbonPercent: num(b.carbonRemainingPercentage),
    temperature: num(b.temperature),
    humidity: num(b.humidity),
  });
}

export const DEFAULT_STATE: PurifierState = {
  online: true,
  deviceSwitch: false,
  autoMode: false,
  fanSpeed: 1,
  childLock: false,
  dimMode: false,
  ionizer: false,
  pmvalue: 0,
  aqi: 0,
  hepaPercent: 100,
  carbonPercent: 100,
  temperature: 20,
  humidity: 50,
};

// ---- HomeKit mapping helpers ----

/** Fan speed 1..4 to HomeKit RotationSpeed (25/50/75/100). */
export const speedToPercent = (speed: number): number => Math.min(4, Math.max(1, Math.round(speed))) * 25;

/** HomeKit RotationSpeed to fan speed 1..4, or undefined for 0 (HomeKit sends Active=0 for that). */
export function percentToSpeed(percent: number): number | undefined {
  if (!(percent > 0)) return undefined;
  return Math.min(4, Math.max(1, Math.ceil(percent / 25)));
}

/**
 * PM2.5 (µg/m³) to HomeKit AirQuality (1 Excellent … 5 Poor), using the US EPA breakpoints
 * (Good ≤ 12, Moderate ≤ 35.4, Unhealthy for sensitive groups ≤ 55.4, Unhealthy ≤ 150.4).
 */
export function pmToAirQuality(pm: number): 1 | 2 | 3 | 4 | 5 {
  if (pm <= 12) return 1;
  if (pm <= 35.4) return 2;
  if (pm <= 55.4) return 3;
  if (pm <= 150.4) return 4;
  return 5;
}

export const clampPercent = (v: number): number => Math.min(100, Math.max(0, Math.round(v)));
