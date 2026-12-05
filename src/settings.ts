export const PLATFORM_NAME = 'AirDoctor';
export const PLUGIN_NAME = 'homebridge-airdoctor';

export interface AirDoctorConfig {
  name?: string;
  email?: string;
  password?: string;
  /** Minutes between REST state refreshes, a backstop for missed MQTT messages. */
  refreshMinutes?: number;
  temperatureSensor?: boolean;
  humiditySensor?: boolean;
  ionizerSwitch?: boolean;
  dimSwitch?: boolean;
  /** Filter life percentage at or below which HomeKit shows "replace filter". */
  filterChangeThreshold?: number;
  debug?: boolean;
}
