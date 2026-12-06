import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import mqtt, { type MqttClient } from 'mqtt';
import { AuthError, CognitoAuth } from './auth.js';
import { attachIotPolicy, getAwsCredentials, presignIotUrl } from './aws.js';
import { ServerClock } from './clock.js';
import { CommandQueue, type QueuedCommand } from './commandQueue.js';
import { API_BASE, COMMANDS, type CommandName } from './constants.js';
import type { RestDevice } from './types.js';

export interface Log {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
  debug(msg: string): void;
}

export interface CloudEvents {
  /** A REST device-list entry (startup and periodic refresh). */
  device: [device: RestDevice];
  /** body of event/SENSOR-DATA-CONTROL or SENSOR-DATA-PERIODIC */
  status: [mac: string, body: Record<string, unknown>, periodic: boolean];
  online: [mac: string, online: boolean];
}

export interface ParsedTopic {
  mac: string;
  kind: 'event' | 'cmd';
  name: string;
}

export function parseTopic(topic: string): ParsedTopic | undefined {
  const m = /^aws\/([^/]+)\/(event|cmd)\/([^/]+)$/.exec(topic);
  return m ? { mac: m[1], kind: m[2] as 'event' | 'cmd', name: m[3] } : undefined;
}

/** correlationID in the app's style, e.g. "2026-12-05 11:14:25.461582". */
export function correlationId(now = new Date()): string {
  return now.toISOString().replace('T', ' ').replace('Z', '') + String(Math.floor(Math.random() * 1000)).padStart(3, '0');
}

export function commandPayload(command: CommandName, value: boolean | number, now = new Date()): string {
  const key = COMMANDS[command];
  if (!key) throw new Error(`refusing unknown command ${command}`);
  return JSON.stringify({ correlationID: correlationId(now), msgVer: '1.0', body: { [key]: value } });
}

const RECONNECT_MIN_MS = 5_000;
const RECONNECT_MAX_MS = 5 * 60_000;
/** Rotate the connection this long before the AWS credentials expire. */
const ROTATE_EARLY_MS = 5 * 60_000;

/**
 * Talks to the AirDoctor cloud: Cognito login, the REST device list, and AWS IoT MQTT over WebSocket
 * for live status and commands. Reconnects with backoff and rotates the connection before the
 * temporary AWS credentials expire.
 */
export class AirDoctorCloud extends EventEmitter<CloudEvents> {
  private readonly auth: CognitoAuth;
  private readonly clock = new ServerClock();
  private client?: MqttClient;
  private macs: string[] = [];
  private readonly queues = new Map<string, CommandQueue>();
  private rotateTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private refreshTimer?: NodeJS.Timeout;
  private reconnectDelay = RECONNECT_MIN_MS;
  private connecting = false;
  private stopped = false;
  private policyAttached = false;

  constructor(email: string, password: string, private readonly log: Log, private readonly refreshMinutes = 10) {
    super();
    this.auth = new CognitoAuth(email, password, this.clock);
  }

  /** Logs in, fetches devices, and connects to IoT. Returns the REST device list. */
  async start(): Promise<RestDevice[]> {
    this.stopped = false;
    const devices = await this.listDevices();
    this.macs = devices.map((d) => d.mac).filter(Boolean);
    await this.connect();
    this.refreshTimer = setInterval(() => void this.refresh(), Math.max(5, this.refreshMinutes) * 60_000);
    return devices;
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.rotateTimer);
    clearTimeout(this.reconnectTimer);
    clearInterval(this.refreshTimer);
    for (const q of this.queues.values()) q.clear();
    this.client?.end(true);
    this.client = undefined;
  }

  /** GET device/ownerDeviceList. The REST API takes the raw access token, with no "Bearer". */
  async listDevices(retry = true): Promise<RestDevice[]> {
    const { accessToken } = await this.auth.tokens();
    const res = await fetch(API_BASE + 'device/ownerDeviceList', {
      headers: { authorization: accessToken, accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    this.noteClock(res.headers.get('date'));
    if ((res.status === 401 || res.status === 403) && retry) {
      await this.auth.tokens(300, true);
      return this.listDevices(false);
    }
    if (!res.ok) throw new Error(`device list failed: HTTP ${res.status}`);
    const json = (await res.json()) as { data?: { devices?: RestDevice[]; sharedUserDevices?: RestDevice[] } };
    const list = [...(json.data?.devices ?? []), ...(json.data?.sharedUserDevices ?? [])].filter((d) => d && d.mac);
    const seen = new Set<string>();
    return list.filter((d) => !seen.has(d.mac) && seen.add(d.mac));
  }

  private noteClock(dateHeader: string | null): void {
    const offset = this.clock.observe(dateHeader);
    if (offset === undefined) return;
    if (offset === 0) this.log.info('This machine\'s clock now matches the AirDoctor server.');
    else this.log.warn(`This machine's clock is off by ${fmtOffset(offset)} from the AirDoctor server. The plugin corrects for it, but you should fix the clock (enable NTP) on the Homebridge machine.`);
  }

  /** Queue a command for a device. Sends are spaced out and wait for the device's status reply. */
  send(mac: string, command: CommandName, value: boolean | number, skip?: () => boolean): void {
    this.queue(mac).enqueue({ command, value, skip });
  }

  private queue(mac: string): CommandQueue {
    let q = this.queues.get(mac);
    if (!q) {
      q = new CommandQueue({
        publish: (cmd) => this.publish(mac, cmd),
        onError: (cmd, err) => this.log.warn(`Could not send ${cmd.command} to ${mac}: ${errMsg(err)}`),
      });
      this.queues.set(mac, q);
    }
    return q;
  }

  private async publish(mac: string, cmd: QueuedCommand): Promise<void> {
    const client = this.client;
    if (!client?.connected) throw new Error('not connected to AirDoctor cloud');
    const payload = commandPayload(cmd.command, cmd.value);
    this.log.debug(`-> ${mac} ${cmd.command} ${payload}`);
    await client.publishAsync(`aws/${mac}/cmd/${cmd.command}`, payload, { qos: 0 });
  }

  private async refresh(): Promise<void> {
    try {
      for (const d of await this.listDevices()) this.emit('device', d);
    } catch (err) {
      this.log.warn(`Refreshing AirDoctor devices failed: ${errMsg(err)}`);
    }
  }

  private async connect(): Promise<void> {
    if (this.connecting || this.stopped) return;
    this.connecting = true;
    try {
      // Signing the URL needs a correct clock: refresh the server-time offset first.
      await this.syncClock();
      const { idToken } = await this.auth.tokens();
      const creds = await getAwsCredentials(idToken);
      let client: MqttClient;
      try {
        client = await this.open(presignIotUrl(creds, this.clock.date()));
      } catch (err) {
        if (this.policyAttached) throw err;
        this.log.debug(`IoT connect failed (${errMsg(err)}); attaching the IoT policy as the app does, then retrying`);
        await attachIotPolicy(creds, this.clock.offset);
        this.policyAttached = true;
        client = await this.open(presignIotUrl(creds, this.clock.date()));
      }
      this.policyAttached = true;
      for (const mac of this.macs) {
        // The wildcard covers status, online/offline and the app's own commands. Overlapping
        // subscriptions would deliver everything twice, so it is the only subscription.
        const granted = await client.subscribeAsync(`aws/${mac}/#`, { qos: 0 });
        if (granted.some((g) => g.qos === 128)) this.log.warn(`AirDoctor cloud refused the subscription for ${mac}`);
      }
      // Make before break: the old connection (if this is a rotation) is closed only now.
      const old = this.client;
      this.client = client;
      this.wire(client);
      old?.end(true); // its close handler ignores it, since it is no longer this.client
      this.reconnectDelay = RECONNECT_MIN_MS;
      const rotateIn = Math.max(60_000, creds.expiration.getTime() - this.clock.now() - ROTATE_EARLY_MS);
      clearTimeout(this.rotateTimer);
      this.rotateTimer = setTimeout(() => void this.connect(), rotateIn);
      this.log.debug(`Connected to AirDoctor IoT; next credential rotation in ${Math.round(rotateIn / 60_000)} min`);
      // We may have missed messages while disconnected.
      void this.refresh();
    } catch (err) {
      if (err instanceof AuthError && err.fatal) {
        this.log.error(`${err.message}. Fix the login in the plugin settings and restart Homebridge.`);
        return;
      }
      this.log.warn(`AirDoctor cloud connection failed: ${errMsg(err)}`);
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private async syncClock(): Promise<void> {
    try {
      const res = await fetch(API_BASE, { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
      this.noteClock(res.headers.get('date'));
    } catch {
      // Keep the last known offset.
    }
  }

  private open(url: string): Promise<MqttClient> {
    return new Promise((resolve, reject) => {
      const client = mqtt.connect(url, {
        clientId: `hb-airdoctor-${crypto.randomBytes(6).toString('hex')}`,
        protocolVersion: 4,
        reconnectPeriod: 0, // we reconnect ourselves, with fresh credentials
        connectTimeout: 20_000,
        keepalive: 60,
        clean: true,
      });
      // mqtt.js registers its own listeners on the client, so remove only ours.
      const cleanup = () => {
        client.off('connect', onConnect);
        client.off('error', fail);
        client.off('close', onClose);
      };
      const onConnect = () => { cleanup(); resolve(client); };
      const fail = (err: Error) => { cleanup(); client.end(true); reject(err); };
      const onClose = () => fail(new Error('AWS IoT closed the connection before accepting it (usually a rejected signature or credentials)'));
      client.on('connect', onConnect);
      client.on('error', fail);
      client.on('close', onClose);
    });
  }

  private wire(client: MqttClient): void {
    client.on('message', (topic, payload) => this.onMessage(topic, payload));
    client.on('error', (err) => this.log.debug(`MQTT error: ${err.message}`));
    client.on('close', () => {
      if (this.client !== client || this.stopped) return;
      this.log.info('Lost the AirDoctor cloud connection; reconnecting');
      this.client = undefined;
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(RECONNECT_MAX_MS, this.reconnectDelay * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.connect();
    }, delay);
  }

  private onMessage(topic: string, payload: Buffer): void {
    const t = parseTopic(topic);
    if (!t || t.kind !== 'event') return; // cmd/* are our own and the app's publishes
    let msg: { body?: Record<string, unknown> };
    try {
      msg = JSON.parse(payload.toString());
    } catch {
      return;
    }
    const body = msg?.body ?? {};
    this.log.debug(`<- ${t.mac} ${t.name} ${JSON.stringify(body)}`);
    switch (t.name) {
      case 'SENSOR-DATA-CONTROL':
        this.queues.get(t.mac)?.statusReceived();
        this.emit('online', t.mac, true);
        this.emit('status', t.mac, body, false);
        break;
      case 'SENSOR-DATA-PERIODIC':
        this.emit('online', t.mac, true);
        this.emit('status', t.mac, body, true);
        break;
      case 'DEVICE-STATUS':
        if (typeof body.isOnline === 'boolean') this.emit('online', t.mac, body.isOnline);
        break;
      case 'WELCOME':
        this.emit('online', t.mac, true);
        break;
    }
  }
}

const fmtOffset = (ms: number): string => {
  const s = Math.round(Math.abs(ms) / 1000);
  const text = s >= 3600 ? `${(s / 3600).toFixed(1)} h` : s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`;
  return `${text} ${ms > 0 ? 'behind' : 'ahead'}`;
};

export const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));
