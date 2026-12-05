import { describe, expect, it } from 'vitest';
import { fromRest, fromStatus, percentToSpeed, pmToAirQuality, speedToPercent } from '../state.js';

describe('fan speed mapping', () => {
  it('maps the four speeds to 25% steps and back', () => {
    for (const s of [1, 2, 3, 4]) expect(percentToSpeed(speedToPercent(s))).toBe(s);
  });
  it('rounds slider values up to the next step and ignores 0', () => {
    expect(percentToSpeed(0)).toBeUndefined();
    expect(percentToSpeed(1)).toBe(1);
    expect(percentToSpeed(26)).toBe(2);
    expect(percentToSpeed(100)).toBe(4);
    expect(percentToSpeed(150)).toBe(4);
  });
  it('clamps out-of-range speeds', () => {
    expect(speedToPercent(0)).toBe(25);
    expect(speedToPercent(9)).toBe(100);
  });
});

describe('air quality', () => {
  it('uses EPA PM2.5 breakpoints', () => {
    expect(pmToAirQuality(5)).toBe(1);
    expect(pmToAirQuality(14)).toBe(2);
    expect(pmToAirQuality(40)).toBe(3);
    expect(pmToAirQuality(91)).toBe(4);
    expect(pmToAirQuality(200)).toBe(5);
  });
});

describe('status parsing', () => {
  it('reads a full SENSOR-DATA-CONTROL snapshot', () => {
    const s = fromStatus({
      deviceSwitch: true, dimMode: false, ionizer: false, timer: false, remainingTime: 0, autoMode: false,
      childLock: false, fanSpeed: 2, pmvalue: 12, aqi: 1, ultraHepaRemainingPercentage: 72, ultraHepaRemainingTime: 6201,
      carbonRemainingPercentage: 80, carbonRemainingTime: 3442, runningTime: 819549, temperature: 20, humidity: 57,
    });
    expect(s).toEqual({
      deviceSwitch: true, autoMode: false, fanSpeed: 2, childLock: false, dimMode: false, ionizer: false,
      pmvalue: 12, aqi: 1, hepaPercent: 72, carbonPercent: 80, temperature: 20, humidity: 57,
    });
  });
  it('reads a periodic report without touching control state', () => {
    expect(fromStatus({ pmvalue: 14, aqi: 1, temperature: 20, humidity: 57, isPeriodicData: 'true' }))
      .toEqual({ pmvalue: 14, aqi: 1, temperature: 20, humidity: 57 });
  });
  it('reads the REST device list entry', () => {
    expect(fromRest({
      mac: 'aa', isOnline: true, deviceState: 'on', fanMode: false, fanSpeed: 1, childLock: false, dimMode: false,
      ionizer: false, pmvalue: 14, aqi: 1, filterLifeHepa: 72, filterLifeVoc: 80, temperature: 20, humidity: 58,
    })).toEqual({
      online: true, deviceSwitch: true, autoMode: false, fanSpeed: 1, childLock: false, dimMode: false, ionizer: false,
      pmvalue: 14, aqi: 1, hepaPercent: 72, carbonPercent: 80, temperature: 20, humidity: 58,
    });
    expect(fromRest({ mac: 'aa', deviceState: 'off' }).deviceSwitch).toBe(false);
  });
});
