// Values from the AirDoctor app, verified live on 2026-12-05.
export const REGION = 'us-east-1';
export const API_BASE = 'https://api.airdoctorpro.com/';
export const USER_POOL_ID = 'us-east-1_VxQz0LChc';
export const CLIENT_ID = '1tdlgru5j6h8p36kdunu3fae97';
export const IDENTITY_POOL_ID = 'us-east-1:47951093-0dc5-4a81-9cc8-2fe623b6648e';
// The app's legacy (non-ATS) host serves a Symantec-era certificate that Node no longer trusts.
export const IOT_HOST = 'a23l0j4mqy0z7x-ats.iot.us-east-1.amazonaws.com';
export const IOT_POLICY = 'devicePolicy_prod';

/**
 * The only command topics the plugin may publish. The unit's Wi-Fi module rebooted after it was
 * sent unknown command topics, so anything outside this list is refused.
 * HEPA-RESET, VOC-RESET and FACTORY-RESET are deliberately absent.
 */
export const COMMANDS = {
  'SWITCH-CONTROL': 'deviceSwitch',
  'FAN-SPEED-CONTROL': 'fanSpeed',
  'AUTO-MODE-CONTROL': 'autoMode',
  'CHILD-LOCK-CONTROL': 'childLock',
  'DIM-CONTROL': 'dimMode',
  'IONIZER-CONTROL': 'ionizer',
} as const;

export type CommandName = keyof typeof COMMANDS;
export type CommandKey = (typeof COMMANDS)[CommandName];
