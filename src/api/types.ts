/** Normalised purifier state, built from the REST device list and MQTT status messages. */
export interface PurifierState {
  online: boolean;
  deviceSwitch: boolean;
  autoMode: boolean;
  /** 1 to 4. In auto mode this is the speed the fan is actually running at. */
  fanSpeed: number;
  childLock: boolean;
  dimMode: boolean;
  ionizer: boolean;
  pmvalue: number;
  aqi: number;
  hepaPercent: number;
  carbonPercent: number;
  /** °C */
  temperature: number;
  /** % relative humidity */
  humidity: number;
}

/** The fields of a REST device-list entry the plugin uses. */
export interface RestDevice {
  mac: string;
  deviceName?: string;
  deviceType?: string;
  wifiFirmware?: string;
  mcuFirmware?: string;
  isOnline?: boolean;
  deviceState?: string;
  fanMode?: boolean;
  fanSpeed?: number;
  childLock?: boolean;
  dimMode?: boolean;
  ionizer?: boolean;
  pmvalue?: number;
  aqi?: number;
  filterLifeHepa?: number;
  filterLifeVoc?: number;
  temperature?: number;
  humidity?: number;
  [key: string]: unknown;
}

export interface DeviceInfo {
  mac: string;
  name: string;
  model: string;
  firmware?: string;
}
