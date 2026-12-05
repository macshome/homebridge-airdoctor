import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig } from 'homebridge';
import { PurifierAccessory, type AccessoryContext } from './accessory.js';
import { AuthError } from './api/auth.js';
import { AirDoctorCloud, errMsg } from './api/cloud.js';
import type { DeviceInfo, RestDevice } from './api/types.js';
import { PLATFORM_NAME, PLUGIN_NAME, type AirDoctorConfig } from './settings.js';
import { fromRest, fromStatus } from './state.js';

const START_RETRY_MIN_MS = 30_000;
const START_RETRY_MAX_MS = 30 * 60_000;

export class AirDoctorPlatform implements DynamicPlatformPlugin {
  readonly config: AirDoctorConfig;
  readonly cloud!: AirDoctorCloud;
  private readonly cached = new Map<string, PlatformAccessory<AccessoryContext>>();
  private readonly purifiers = new Map<string, PurifierAccessory>();
  private retryDelay = START_RETRY_MIN_MS;
  private retryTimer?: NodeJS.Timeout;

  constructor(readonly log: Logging, config: PlatformConfig, readonly api: API) {
    this.config = config as AirDoctorConfig;
    if (!this.config.email || !this.config.password) {
      log.error('Set your AirDoctor email and password in the plugin settings.');
      return;
    }
    const debug = this.config.debug ? (m: string) => log.info(`[debug] ${m}`) : (m: string) => log.debug(m);
    this.cloud = new AirDoctorCloud(this.config.email, this.config.password, {
      info: (m) => log.info(m), warn: (m) => log.warn(m), error: (m) => log.error(m), debug,
    }, this.config.refreshMinutes ?? 10);

    this.cloud.on('device', (d) => this.purifiers.get(d.mac)?.update(fromRest(d)));
    this.cloud.on('status', (mac, body, periodic) => this.purifiers.get(mac)?.update(fromStatus(body), !periodic));
    this.cloud.on('online', (mac, online) => this.purifiers.get(mac)?.update({ online }));

    api.on('didFinishLaunching', () => void this.start());
    api.on('shutdown', () => {
      clearTimeout(this.retryTimer);
      this.cloud.stop();
    });
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.cached.set(accessory.UUID, accessory as PlatformAccessory<AccessoryContext>);
  }

  private async start(): Promise<void> {
    try {
      const devices = await this.cloud.start();
      this.retryDelay = START_RETRY_MIN_MS;
      this.sync(devices);
    } catch (err) {
      this.cloud.stop();
      if (err instanceof AuthError && err.fatal) {
        this.log.error(`${err.message}. Check the email and password in the plugin settings, then restart Homebridge.`);
        return;
      }
      this.log.error(`Could not reach the AirDoctor cloud: ${errMsg(err)}. Retrying in ${Math.round(this.retryDelay / 1000)} s.`);
      this.retryTimer = setTimeout(() => void this.start(), this.retryDelay);
      this.retryDelay = Math.min(START_RETRY_MAX_MS, this.retryDelay * 2);
    }
  }

  private sync(devices: RestDevice[]): void {
    const keep = new Set<string>();
    for (const d of devices) {
      const info: DeviceInfo = {
        mac: d.mac,
        name: d.deviceName || `AirDoctor ${d.mac.slice(-4)}`,
        model: d.deviceType || 'AirDoctor',
        firmware: typeof d.wifiFirmware === 'string' ? d.wifiFirmware : undefined,
      };
      const uuid = this.api.hap.uuid.generate(`airdoctor:${d.mac}`);
      keep.add(uuid);
      let accessory = this.cached.get(uuid);
      const isNew = !accessory;
      if (!accessory) {
        accessory = new this.api.platformAccessory<AccessoryContext>(info.name, uuid, this.api.hap.Categories.AIR_PURIFIER);
        this.log.info(`Adding ${info.name} (${info.model})`);
      }
      accessory.context.device = info;
      const purifier = new PurifierAccessory(this, accessory);
      this.purifiers.set(d.mac, purifier);
      if (isNew) {
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        this.cached.set(uuid, accessory);
      } else {
        this.api.updatePlatformAccessories([accessory]);
      }
      purifier.update(fromRest(d));
    }
    const stale = [...this.cached.entries()].filter(([uuid]) => !keep.has(uuid));
    if (stale.length) {
      this.log.info(`Removing ${stale.length} AirDoctor accessor${stale.length === 1 ? 'y' : 'ies'} no longer on the account`);
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale.map(([, a]) => a));
      for (const [uuid] of stale) this.cached.delete(uuid);
    }
  }
}
