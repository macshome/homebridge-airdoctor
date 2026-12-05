import { describe, expect, it } from 'vitest';
import { presignIotUrl } from '../api/aws.js';
import { commandPayload, correlationId, parseTopic } from '../api/cloud.js';

describe('topics', () => {
  it('parses event and cmd topics', () => {
    expect(parseTopic('aws/4827e2650a98/event/SENSOR-DATA-CONTROL')).toEqual({ mac: '4827e2650a98', kind: 'event', name: 'SENSOR-DATA-CONTROL' });
    expect(parseTopic('aws/4827e2650a98/cmd/FAN-SPEED-CONTROL')?.kind).toBe('cmd');
    expect(parseTopic('something/else')).toBeUndefined();
  });
});

describe('command payloads', () => {
  it('builds the app-style envelope with a single key', () => {
    const p = JSON.parse(commandPayload('FAN-SPEED-CONTROL', 3, new Date('2026-12-05T11:14:25.461Z')));
    expect(p.msgVer).toBe('1.0');
    expect(p.body).toEqual({ fanSpeed: 3 });
    expect(p.correlationID).toMatch(/^2026-12-05 11:14:25\.461\d{3}$/);
  });
  it('refuses commands outside the allow-list (resets included)', () => {
    for (const c of ['HEPA-RESET', 'VOC-RESET', 'FACTORY-RESET', 'PERIODIC_DATA_REQ']) {
      expect(() => commandPayload(c as never, true)).toThrow(/unknown command/);
    }
  });
  it('correlation ids look like the app\'s', () => {
    expect(correlationId(new Date('2026-01-02T03:04:05.006Z'))).toMatch(/^2026-01-02 03:04:05\.006\d{3}$/);
  });
});

describe('presigned IoT URL', () => {
  it('signs for iotdevicegateway and appends the token after the signature', () => {
    const url = new URL(presignIotUrl({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret', sessionToken: 'tok/en+=' }, new Date('2026-12-05T12:00:00Z')));
    expect(url.protocol).toBe('wss:');
    expect(url.hostname).toBe('a23l0j4mqy0z7x-ats.iot.us-east-1.amazonaws.com');
    expect(url.searchParams.get('X-Amz-Credential')).toBe('AKIDEXAMPLE/20261205/us-east-1/iotdevicegateway/aws4_request');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(url.search.indexOf('X-Amz-Security-Token')).toBeGreaterThan(url.search.indexOf('X-Amz-Signature'));
    expect(url.searchParams.get('X-Amz-Security-Token')).toBe('tok/en+=');
  });
});
