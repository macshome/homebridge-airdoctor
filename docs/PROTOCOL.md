# AirDoctor AD3500i cloud protocol: live findings (2026-12-05)

Verified live on an AD3500i (Wi-Fi fw 1.0.18, MCU SW-V1.21) on 2026-12-05.

## Auth

- **Do not use REST `auth/login`.** It only emails a one-time code and returns no tokens.
- **Cognito SRP works directly** (`amazon-cognito-identity-js`, pool `us-east-1_VxQz0LChc`, client `1tdlgru5j6h8p36kdunu3fae97`). No MFA challenge came up. This is the plugin's login path.
- **REST** calls send the raw **accessToken**: `authorization: <accessToken>`, with no `Bearer`.
- The **identity pool** (`us-east-1:47951093-0dc5-4a81-9cc8-2fe623b6648e`) takes the **idToken**. The policy was already attached, so no `AttachPolicy` was needed. Keep it as a fallback for new accounts.

## Device list

`GET https://api.airdoctorpro.com/device/ownerDeviceList` returns `{status, message, data: {devices: [...], airStation: [], sharedUserDevices: []}}`. Each device has the full current state: `mac`, `deviceName`, `deviceType`, `isOnline`, `fanSpeed`, `fanMode`, `pmvalue`, `aqi`, `filterLifeHepa`, `filterLifeVoc`, `temperature`, `humidity` and more. **Use this for the initial state.** No MQTT request was found that makes the device report on demand.

## IoT connection

- **Host: `a23l0j4mqy0z7x-ats.iot.us-east-1.amazonaws.com`.** The app's non-ATS host serves a legacy Symantec-chain certificate that Node rejects ("unable to get local issuer certificate").
- MQTT 3.1.1 over WSS with a SigV4-presigned URL (service `iotdevicegateway`). Add `X-Amz-Security-Token` **after** signing.
- The policy allows subscribing to **`aws/<mac>/#`**, which covers everything below, including the app's own `cmd/*` publishes. Overlapping subscriptions deliver every message twice, so use only the wildcard.

## Status (device to cloud)

| Topic | When | Body |
|---|---|---|
| `event/SENSOR-DATA-CONTROL` | 1 to 8 s after any state change; also after a reconnect | Full state: `deviceSwitch`, `autoMode`, `fanSpeed`, `childLock`, `dimMode`, `ionizer`, `timer`, `remainingTime`, `pmvalue`, `aqi`, `ultraHepaRemainingPercentage`, `ultraHepaRemainingTime`, `carbonRemainingPercentage`, `carbonRemainingTime`, `runningTime`, `temperature`, `humidity` |
| `event/SENSOR-DATA-PERIODIC` | every ~4 min | `msgVer` "2.0"; `pmvalue`, `aqi`, `temperature`, `humidity`, `isPeriodicData: "true"` (a string) |
| `event/DEVICE-STATUS` | online/offline | `{"isOnline": false}` / `true`. Not a state report. |
| `event/PERIODIC_DATA_REQ` | device publishes `{"dataRequest": true}` after power-on | This is **device to cloud**, which is why publishing it ourselves never triggered a reply. |
| `event/PERIODIC_DATA_ACK` | cloud reply `{"dataSaved": true}` | |
| `event/WELCOME`, `MCU-VERSION`, `MCU-MODEL-ID`, `GET-SCHEDULER`, `TIME-ZONE-TOPIC` | on Wi-Fi reconnect | firmware and model info |

All device messages use `correlationID: "111-222-333-444-555"`. While a device is in auto mode, `fanSpeed` reports the speed it is actually running at.

## Commands (cloud to device): all verified

Publish `{"correlationID": "<YYYY-MM-DD HH:MM:SS.ffffff>", "msgVer": "1.0", "body": {<one key>}}` to `aws/<mac>/cmd/<COMMAND>`. A body with only the changed key is what the app itself sends, and it works.

| Command | Body | Result |
|---|---|---|
| `FAN-SPEED-CONTROL` | `fanSpeed`: 1 to 4 | Works. **Also turns auto mode off.** |
| `AUTO-MODE-CONTROL` | `autoMode` bool | Works. Turning auto off left the fan at 1. |
| `SWITCH-CONTROL` | `deviceSwitch` bool | Works. **Power-on came back in auto mode** (fan 2), not the previous manual speed. |
| `DIM-CONTROL` | `dimMode` bool | Works |
| `IONIZER-CONTROL` | `ionizer` bool | Works |
| `CHILD-LOCK-CONTROL` | `childLock` bool | Works |
| `TIMER-ENABLED` | `timerEnabled`: hours | `1` gave `timer: true, remainingTime: 60`, so `remainingTime` is in minutes. |
| `TIMER-CLOSE` | `timerClose: true` | Cancels the timer |
| `HEPA-RESET`, `VOC-RESET`, `FACTORY-RESET` | | **Not tested on purpose** (can't be undone) |

Re-sending the current value (such as `fanSpeed` 2 when it is already 2) gets **no** status reply, so it can't be used as a poll.

## Caution for the plugin

- **The Wi-Fi module went offline about 1 minute after the device was sent unknown command topics** (`cmd/PERIODIC_DATA_REQ` and `cmd/SENSOR-DATA-CONTROL` with empty bodies), plus a burst of 8 commands 6 s apart. Commands sent in that window got no status reply. It rebooted itself about 13 s later (`DEVICE-STATUS isOnline:false`, then `WELCOME`). Once it was back, commands spaced 10 s apart were all fine.
- **Never publish to unknown `cmd/` topics**, and **send commands one at a time**: wait for the matching `SENSOR-DATA-CONTROL` (or about 3 s) before sending the next.
- The connection uses temporary AWS credentials (about 1 hour). Refresh the Cognito session and reconnect before they expire.

## HomeKit mapping (updated)

- Active → `SWITCH-CONTROL`. CurrentAirPurifierState comes from `deviceSwitch`.
- TargetAirPurifierState AUTO/MANUAL → `AUTO-MODE-CONTROL`.
- RotationSpeed → `fanSpeed` 1 to 4 (25/50/75/100%). Setting it switches to manual, which matches HomeKit's behaviour.
- LockPhysicalControls → `childLock`.
- AirQualitySensor: PM2_5Density ← `pmvalue`. AirQuality ← `aqi` (seen as 1 to 3; 1 when PM2.5 is around 12, 3 when around 91).
- FilterMaintenance: FilterLifeLevel ← `ultraHepaRemainingPercentage` and `carbonRemainingPercentage`.
- Temperature (°C) and humidity sensors are available from the same status messages.
