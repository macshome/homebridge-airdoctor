# homebridge-airdoctor

A [Homebridge](https://homebridge.io) plugin that brings AirDoctor Wi-Fi air purifiers into Apple Home. Built and tested with the **AD3500i**; other AirDoctor Wi-Fi models that use the same app should work.

The purifier has no local API (it only talks to the AirDoctor cloud), so this plugin signs in to your AirDoctor account the same way the app does and talks to the purifier through AWS IoT. You get live updates within a few seconds of any change.

## What shows up in Home

| HomeKit | AirDoctor |
|---|---|
| Air Purifier: on/off | Power |
| Air Purifier: Auto / Manual | Auto mode |
| Air Purifier: fan speed (25/50/75/100 %) | Fan speeds 1 to 4. Picking a speed switches to manual, like the remote does. |
| Air Purifier: lock physical controls | Child lock |
| Air Quality sensor | PM2.5 (µg/m³), with the HomeKit rating from the US EPA breakpoints |
| Filter Maintenance ×2 | HEPA and carbon filter life; "replace" at 5 % by default |
| Temperature and humidity sensors | The purifier's built-in sensors (can be turned off) |
| Ionizer and dim-display switches | Optional, off by default |

Turning the purifier on brings it back in auto mode, which is what the purifier itself does.

Filter resets are deliberately not exposed: they can't be undone, so do them in the AirDoctor app after you change a filter.

## Setup

1. Install the plugin in Homebridge (from this folder for now: `npm install -g <path-to-this-folder>` or `npm link`).
2. In the plugin settings, enter the email and password you use for the AirDoctor app. Your purifiers are found automatically.

```json
{
  "platform": "AirDoctor",
  "name": "AirDoctor",
  "email": "you@example.com",
  "password": "…"
}
```

Optional settings: `temperatureSensor`, `humiditySensor` (default `true`), `ionizerSwitch`, `dimSwitch` (default `false`), `filterChangeThreshold` (default `5`), `refreshMinutes` (default `10`) and `debug`.

Your password stays in Homebridge's config. The plugin keeps tokens in memory only and never writes them to disk.

## How it works

- **Sign-in**: Cognito SRP against the AirDoctor user pool (the app's REST `auth/login` only emails a one-time code). Tokens refresh automatically; if the refresh token runs out, the plugin signs in again.
- **Starting state**: the REST device list (`device/ownerDeviceList`), which is also re-read every 10 minutes as a backstop.
- **Live updates and control**: MQTT over WebSocket to AWS IoT with temporary identity-pool credentials. The plugin subscribes to `aws/<mac>/#` and publishes the same one-field commands the app sends. The connection is rebuilt with fresh credentials before they expire, and reconnects with backoff if it drops.
- **Gentle on the purifier**: commands go out one at a time, at least 3 seconds apart, each waiting for the purifier's status reply. A dragged slider is coalesced into a single command. Only the commands the app itself uses are allowed. (A burst of commands plus unknown topics once made the purifier's Wi-Fi module reboot.)

Protocol notes are in [docs/PROTOCOL.md](docs/PROTOCOL.md).

## Development

```sh
npm install
npm test          # unit tests
npm run build     # compile to dist/
npm run watch     # build, then run a local Homebridge using ./.homebridge-dev
```

For `npm run watch`, put a `config.json` with your AirDoctor login in `.homebridge-dev/` (git ignores that folder).

## Disclaimer

Not affiliated with or endorsed by AirDoctor. This uses the same cloud service as the official app, which could change without notice.
