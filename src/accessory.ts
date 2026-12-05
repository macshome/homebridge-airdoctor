import type { CharacteristicValue, PlatformAccessory, Service, WithUUID } from 'homebridge';

type ServiceType = WithUUID<typeof Service>;
import type { CommandName } from './api/constants.js';
import type { DeviceInfo, PurifierState } from './api/types.js';
import type { AirDoctorPlatform } from './platform.js';
import { DEFAULT_STATE, clampPercent, percentToSpeed, pmToAirQuality, speedToPercent } from './state.js';

/** How long an unconfirmed HomeKit change is shown before reverting to the device's reported state. */
const OPTIMISTIC_HOLD_MS = 45_000;

export interface AccessoryContext {
  device: DeviceInfo;
  state?: PurifierState;
}

/** One AirDoctor purifier: AirPurifier plus air-quality, filter and optional sensor/switch services. */
export class PurifierAccessory {
  /** What HomeKit is shown: the device's state plus not-yet-confirmed changes from HomeKit. */
  private state: PurifierState;
  /** The device's last reported state. Commands are skipped when it already matches. */
  private confirmed: PurifierState;
  private lastReportAt = 0;
  private revertTimer?: NodeJS.Timeout;
  private readonly purifier: Service;
  private readonly airQuality: Service;
  private readonly hepa: Service;
  private readonly carbon: Service;
  private readonly temperature?: Service;
  private readonly humidity?: Service;
  private readonly ionizer?: Service;
  private readonly dim?: Service;

  constructor(
    private readonly platform: AirDoctorPlatform,
    readonly accessory: PlatformAccessory<AccessoryContext>,
  ) {
    const { Service: S, Characteristic: C } = platform.api.hap;
    const cfg = platform.config;
    const dev = accessory.context.device;
    this.state = { ...DEFAULT_STATE, ...accessory.context.state };
    this.confirmed = { ...this.state };

    accessory.getService(S.AccessoryInformation)!
      .setCharacteristic(C.Manufacturer, 'AirDoctor')
      .setCharacteristic(C.Model, dev.model)
      .setCharacteristic(C.SerialNumber, dev.mac)
      .setCharacteristic(C.FirmwareRevision, dev.firmware ?? '1.0.0');

    // ---- Air purifier ----
    this.purifier = this.service(S.AirPurifier, dev.name);
    this.purifier.setPrimaryService(true);
    this.purifier.getCharacteristic(C.Active)
      .onGet(() => this.read(() => (this.state.deviceSwitch ? 1 : 0)))
      .onSet((v) => this.setActive(v));
    this.purifier.getCharacteristic(C.CurrentAirPurifierState)
      .onGet(() => this.read(() => this.currentPurifierState()));
    this.purifier.getCharacteristic(C.TargetAirPurifierState)
      .onGet(() => this.read(() => (this.state.autoMode ? C.TargetAirPurifierState.AUTO : C.TargetAirPurifierState.MANUAL)))
      .onSet((v) => this.setTargetState(v));
    this.purifier.getCharacteristic(C.RotationSpeed)
      .setProps({ minValue: 0, maxValue: 100, minStep: 25 })
      .onGet(() => this.read(() => (this.state.deviceSwitch ? speedToPercent(this.state.fanSpeed) : 0)))
      .onSet((v) => this.setSpeed(v));
    this.purifier.getCharacteristic(C.LockPhysicalControls)
      .onGet(() => this.read(() => (this.state.childLock ? 1 : 0)))
      .onSet((v) => this.command('CHILD-LOCK-CONTROL', 'childLock', v === 1));

    // ---- Air quality ----
    this.airQuality = this.service(S.AirQualitySensor, `${dev.name} Air Quality`, 'air-quality');
    this.airQuality.getCharacteristic(C.AirQuality).onGet(() => this.read(() => pmToAirQuality(this.state.pmvalue)));
    this.airQuality.getCharacteristic(C.PM2_5Density).onGet(() => this.read(() => Math.min(1000, Math.max(0, this.state.pmvalue))));

    // ---- Filters ----
    this.hepa = this.filter('hepa', `${dev.name} HEPA Filter`, () => this.state.hepaPercent);
    this.carbon = this.filter('carbon', `${dev.name} Carbon Filter`, () => this.state.carbonPercent);

    // ---- Optional sensors and switches ----
    this.temperature = this.optional(cfg.temperatureSensor ?? true, S.TemperatureSensor, `${dev.name} Temperature`, 'temperature');
    this.temperature?.getCharacteristic(C.CurrentTemperature).onGet(() => this.read(() => this.state.temperature));
    this.humidity = this.optional(cfg.humiditySensor ?? true, S.HumiditySensor, `${dev.name} Humidity`, 'humidity');
    this.humidity?.getCharacteristic(C.CurrentRelativeHumidity).onGet(() => this.read(() => clampPercent(this.state.humidity)));
    this.ionizer = this.optional(cfg.ionizerSwitch ?? false, S.Switch, `${dev.name} Ionizer`, 'ionizer');
    this.ionizer?.getCharacteristic(C.On)
      .onGet(() => this.read(() => this.state.ionizer))
      .onSet((v) => this.command('IONIZER-CONTROL', 'ionizer', v === true));
    this.dim = this.optional(cfg.dimSwitch ?? false, S.Switch, `${dev.name} Dim Display`, 'dim');
    this.dim?.getCharacteristic(C.On)
      .onGet(() => this.read(() => this.state.dimMode))
      .onSet((v) => this.command('DIM-CONTROL', 'dimMode', v === true));

    for (const s of [this.airQuality, this.hepa, this.carbon, this.temperature, this.humidity, this.ionizer, this.dim]) {
      if (s) this.purifier.addLinkedService(s);
    }
  }

  get mac(): string {
    return this.accessory.context.device.mac;
  }

  /** Apply a state change from the cloud and push it to HomeKit. */
  update(patch: Partial<PurifierState>, fullReport = false): void {
    const before = this.confirmed;
    this.confirmed = { ...this.confirmed, ...patch };
    this.accessory.context.state = this.confirmed;
    if (fullReport) {
      // A full snapshot from the device supersedes anything optimistic.
      this.lastReportAt = Date.now();
      this.state = { ...this.confirmed };
    } else {
      this.state = { ...this.state, ...patch };
    }
    if (before.online !== this.confirmed.online) {
      this.platform.log.info(`${this.accessory.displayName} is ${this.state.online ? 'online' : 'offline'}`);
    }
    this.push();
  }

  // ---- HomeKit set handlers ----

  private setActive(v: CharacteristicValue): void {
    const on = v === 1 || v === true;
    // Power-on resumes in auto mode on the device; the status reply will confirm.
    this.command('SWITCH-CONTROL', 'deviceSwitch', on, on ? { autoMode: true } : {});
  }

  private setTargetState(v: CharacteristicValue): void {
    const auto = v === this.platform.api.hap.Characteristic.TargetAirPurifierState.AUTO;
    this.command('AUTO-MODE-CONTROL', 'autoMode', auto);
  }

  private setSpeed(v: CharacteristicValue): void {
    const speed = percentToSpeed(Number(v));
    if (speed === undefined) return; // 0%: HomeKit also sends Active=0
    // Setting a speed turns auto mode off on the device, which matches HomeKit's manual mode.
    this.platform.cloud.send(this.mac, 'FAN-SPEED-CONTROL', speed, () => !this.confirmed.autoMode && this.confirmed.fanSpeed === speed);
    this.optimistic({ fanSpeed: speed, autoMode: false });
  }

  private command<K extends keyof PurifierState>(command: CommandName, key: K, value: PurifierState[K] & (boolean | number), extra: Partial<PurifierState> = {}): void {
    this.assertOnline();
    this.platform.cloud.send(this.mac, command, value, () => this.confirmed[key] === value);
    this.optimistic({ [key]: value, ...extra } as Partial<PurifierState>);
  }

  /**
   * Show the change right away. The device's status report replaces it within seconds. If no report
   * arrives (the command failed or was skipped), fall back to the last confirmed state.
   */
  private optimistic(patch: Partial<PurifierState>): void {
    this.assertOnline();
    this.state = { ...this.state, ...patch };
    setImmediate(() => this.push());
    const at = Date.now();
    clearTimeout(this.revertTimer);
    this.revertTimer = setTimeout(() => {
      if (this.lastReportAt < at) {
        this.state = { ...this.confirmed };
        this.push();
      }
    }, OPTIMISTIC_HOLD_MS);
  }

  // ---- helpers ----

  private push(): void {
    const { Characteristic: C } = this.platform.api.hap;
    const s = this.state;
    if (!s.online) {
      const err = new this.platform.api.hap.HapStatusError(this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      this.purifier.updateCharacteristic(C.Active, err);
      return;
    }
    this.purifier.updateCharacteristic(C.Active, s.deviceSwitch ? 1 : 0);
    this.purifier.updateCharacteristic(C.CurrentAirPurifierState, this.currentPurifierState());
    this.purifier.updateCharacteristic(C.TargetAirPurifierState, s.autoMode ? 1 : 0);
    this.purifier.updateCharacteristic(C.RotationSpeed, s.deviceSwitch ? speedToPercent(s.fanSpeed) : 0);
    this.purifier.updateCharacteristic(C.LockPhysicalControls, s.childLock ? 1 : 0);
    this.airQuality.updateCharacteristic(C.AirQuality, pmToAirQuality(s.pmvalue));
    this.airQuality.updateCharacteristic(C.PM2_5Density, Math.min(1000, Math.max(0, s.pmvalue)));
    this.pushFilter(this.hepa, s.hepaPercent);
    this.pushFilter(this.carbon, s.carbonPercent);
    this.temperature?.updateCharacteristic(C.CurrentTemperature, s.temperature);
    this.humidity?.updateCharacteristic(C.CurrentRelativeHumidity, clampPercent(s.humidity));
    this.ionizer?.updateCharacteristic(C.On, s.ionizer);
    this.dim?.updateCharacteristic(C.On, s.dimMode);
  }

  private currentPurifierState(): number {
    const { CurrentAirPurifierState } = this.platform.api.hap.Characteristic;
    return this.state.deviceSwitch ? CurrentAirPurifierState.PURIFYING_AIR : CurrentAirPurifierState.INACTIVE;
  }

  private filter(subtype: string, name: string, life: () => number): Service {
    const { Service: S, Characteristic: C } = this.platform.api.hap;
    const svc = this.service(S.FilterMaintenance, name, subtype);
    svc.getCharacteristic(C.FilterLifeLevel).onGet(() => this.read(() => clampPercent(life())));
    svc.getCharacteristic(C.FilterChangeIndication).onGet(() => this.read(() => this.changeIndication(life())));
    // No ResetFilterIndication on purpose: a filter reset can't be undone, so it stays in the AirDoctor app.
    return svc;
  }

  private pushFilter(svc: Service, life: number): void {
    const { Characteristic: C } = this.platform.api.hap;
    svc.updateCharacteristic(C.FilterLifeLevel, clampPercent(life));
    svc.updateCharacteristic(C.FilterChangeIndication, this.changeIndication(life));
  }

  private changeIndication(life: number): number {
    return life <= (this.platform.config.filterChangeThreshold ?? 5) ? 1 : 0;
  }

  private service(type: ServiceType, name: string, subtype?: string): Service {
    const { Characteristic: C } = this.platform.api.hap;
    const existing = subtype ? this.accessory.getServiceById(type, subtype) : this.accessory.getService(type);
    // Every HAP service subclass takes (displayName, subtype); the base type's signature is wider.
    const svc = existing ?? this.accessory.addService(type as unknown as typeof this.platform.api.hap.Service.AirPurifier, name, subtype);
    svc.setCharacteristic(C.Name, name);
    if (!svc.testCharacteristic(C.ConfiguredName)) svc.addOptionalCharacteristic(C.ConfiguredName);
    if (!existing) svc.setCharacteristic(C.ConfiguredName, name);
    return svc;
  }

  private optional(enabled: boolean, type: ServiceType, name: string, subtype: string): Service | undefined {
    if (enabled) return this.service(type, name, subtype);
    const stale = this.accessory.getServiceById(type, subtype);
    if (stale) this.accessory.removeService(stale);
    return undefined;
  }

  private read<T extends CharacteristicValue>(get: () => T): T {
    this.assertOnline();
    return get();
  }

  private assertOnline(): void {
    if (!this.state.online) {
      throw new this.platform.api.hap.HapStatusError(this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
  }
}
