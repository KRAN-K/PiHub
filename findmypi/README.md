# 2pctfindmypi

Locate and remotely lock a Raspberry Pi from an Android phone.

    Pi agent --(POST check-in every 15s)--> Relay server <--(GET devices / POST command)-- Android app

- The Pi never accepts inbound connections. It polls the relay, so it works behind any home router/NAT.
- The app never talks to the Pi directly. It only talks to the relay.
- One shared bearer token authenticates everything (agent and app).

## Quick start

### 1. Run the relay server
Needs only Python 3 (stdlib only, no pip installs).

    cd server
    FINDMYPI_TOKEN="pick a random 16+ character secret" python3 server.py
    # listens on 0.0.0.0:8900 by default; override with --port / --host
    # devices.json (in the current directory, or wherever --db points) stores device state

For anything beyond your own LAN, put this behind HTTPS (Cloudflare Tunnel, Caddy, nginx) --
the token travels in a plain `Authorization: Bearer ...` header.

### 2. Install the agent on the Pi

    cd pi-agent
    sudo ./install.sh https://your-relay-url TOKEN "My Pi"

This installs `/usr/local/sbin/findmypi_agent.py`, writes `/etc/findmypi.json`
(mode 600), and starts it as a systemd service (`findmypi.service`) that
polls the relay every 15 seconds from then on.

Prefer a USB stick instead of SSH? See `usb-installer/README.txt` -- edit
one `findmypi.json`, then either double-click the included `.desktop`
launcher on the Pi's desktop, or set up fully automatic installs whenever
a labelled stick is plugged in.

### 3. Install the Android app
A debug-signed APK is built from `android/` with Gradle:

    cd android
    echo "sdk.dir=$ANDROID_HOME" > local.properties
    gradle assembleDebug
    # output: app/build/outputs/apk/debug/app-debug.apk

Install it, open it, enter your relay's URL and token, tap "Save and
refresh". From there: Locate, Open in Maps, Lock, Lockdown, Unlock.

This build tracks whichever Pi the relay saw check in first -- it's built
for one Pi at a time, not a device list. See the handoff doc's "Suggested
next steps" for extending this to several devices.

## Two levels of locking
- **Lock** -- reversible, light. Runs `loginctl lock-sessions` on every poll
  while locked, so a fresh login screen can't slip through.
- **Lockdown** -- also writes `/etc/nologin`, blocking *all* non-root logins
  (console, SSH, desktop) until you send Unlock. This is a deterrent, not
  full-disk security -- a thief with physical access can still pull the SD
  card or boot another OS.

## File layout
    server/server.py           relay (ThreadingHTTPServer, JSON file store)
    pi-agent/findmypi_agent.py agent (runs as root via systemd)
    pi-agent/install.sh        manual install: sudo ./install.sh URL TOKEN [name]
    android/                   Kotlin app, Views only (no AndroidX/Compose)
    usb-installer/             USB-stick install/update/unlock flow

## Known limits
- IP geolocation (ipwho.is) is city-level and wrong behind VPNs/CGNAT or mobile hotspots.
- Single shared token for everything -- no per-device auth, no rate limiting, no token rotation.
- Lockdown does not block root or protect the SD card from a thief with physical access.
- Relay on plain HTTP exposes the token -- use HTTPS for anything beyond your own LAN.

See the original handoff doc (shared alongside this repo) for the full list of
decisions, the relay API reference, and suggested next steps.
