# 2pctfindmypi: Handoff

Written 2026-12-16. Owner: Doug White. Repo (not yet pushed): github.com/KRAN-K/2pctfindmypi

## 1. What it is
Locate and remotely lock a Raspberry Pi from an Android phone.

    Pi agent --(POST check-in every 15s)--> Relay server <--(GET devices / POST command)-- Android app

- The Pi never accepts inbound connections. It polls the relay, so it works behind any home router/NAT.
- The app never talks to the Pi directly. It only talks to the relay.
- One shared bearer token authenticates everything (agent and app).

## 2. Decisions made (and why)
| Decision | Choice | Reason |
|---|---|---|
| App to Pi connection | Relay server | Works from anywhere, even off the home network |
| Location source | Public-IP geolocation (ipwho.is) + local network info | No extra hardware; city-level accuracy |
| Lock model | Two levels: lock, lockdown | Lock is reversible and light; lockdown blocks new logins |
| Lockdown mechanism | `/etc/nologin` + `loginctl lock-sessions` | Standard Linux, blocks all non-root logins (console, SSH, desktop) |
| Dependencies | Python stdlib only (server, agent); zero Android libraries | No pip/Gradle dependency drift, tiny APK (~830 KB) |
| Installer trust | Stick token must match Pi token after first install | Stops a random stick from running as root |
| "iOS" in the last request | Interpreted as **Pi OS** | Context was the Pi; confirm if iPhone was meant (not built) |

## 3. File layout
    2pctfindmypi/
      README.md                  quick start
      server/server.py           relay (ThreadingHTTPServer, JSON file store)
      pi-agent/findmypi_agent.py agent (runs as root via systemd)
      pi-agent/install.sh        manual install: sudo ./install.sh URL TOKEN [name]
      android/                   Kotlin app, Views only (no AndroidX/Compose)
        app/src/main/java/app/pct/findmypi/MainActivity.kt
        app/build.gradle.kts, build.gradle.kts, settings.gradle.kts
      usb-installer/
        findmypi.json            EDIT: server, token, name
        install-usb.sh           installer/updater, writes STATUS.txt
        Install Find My Pi.desktop   double-click launcher
        setup-autorun.sh         one-time udev + systemd autorun setup
        findmypi_agent.py        copy of the agent (keep in sync with pi-agent/)
        README.txt

## 4. Relay API (all need `Authorization: Bearer <token>`, except /health)
| Method + path | Caller | Purpose |
|---|---|---|
| GET /health | anyone | liveness |
| POST /api/checkin | agent | body `{id,name,lock_state,info?}`; stores info if present; returns `{commands:[...]}` and clears the queue |
| GET /api/devices | app | list devices (queue omitted) |
| GET /api/device/<id> | app | one device |
| POST /api/device/<id>/command | app | body `{"cmd": locate|lock|lockdown|unlock}`, appended to queue |

Device record: `id, name, lock_state, last_seen, info_at, info{...}, queue[]`.
`info` keys: `hostname, interface, local_ip, connection (wifi|ethernet), ssid, bssid, mac, public_ip, lat, lon, city, region, country, isp, accuracy, reported`.
Storage: `devices.json` (path via `FINDMYPI_DB`), whole-file rewrite under a lock. Fine for a handful of devices.
Server refuses to start unless `FINDMYPI_TOKEN` is 16+ characters.

## 5. Agent behaviour
- Config: `/etc/findmypi.json` `{server, token, id, name}` (mode 600). State: `/var/lib/findmypi_state` (`unlocked|locked|lockdown`).
- Loop: poll every 15 s. Full location report every 300 s, or immediately after a `locate` command.
- `lock`: `loginctl lock-sessions`, repeated every poll while locked.
- `lockdown`: write `/etc/nologin`, lock sessions, repeat locking.
- `unlock`: remove `/etc/nologin`, state back to unlocked.
- Commands take up to about 15 s to arrive. Check-in failures are logged to stderr and retried.

## 6. Android app
- Package `app.pct.findmypi`, minSdk 24, target/compile 34, AGP 8.7.3, Kotlin 2.0.21, Gradle 8.14, JDK 17+.
- Single Activity, programmatic UI. Prefs file `findmypi` stores server URL + token.
- Buttons: Save and refresh, Locate now, Open in Maps (`geo:` intent), Lock, Lockdown (confirm dialog), Unlock.
- Cleartext HTTP is allowed (`usesCleartextTraffic`) so a LAN `http://` server works. **Turn this off for a public server.**
- The built APK is **debug-signed**. Release needs your own keystore (same signing-key concern as in the 2%Ai project).

## 7. Rebuilding the APK from scratch (cloud workspace recipe that worked)
    # SDK (dl.google.com was reachable through the proxy)
    curl -O https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
    unzip -> $ANDROID_HOME/cmdline-tools/latest
    yes | sdkmanager --licenses
    sdkmanager "platforms;android-34" "build-tools;34.0.0" "platform-tools"
    echo "sdk.dir=$ANDROID_HOME" > android/local.properties
    cd android && gradle --no-daemon assembleDebug
    # output: app/build/outputs/apk/debug/app-debug.apk
Windows: install Android Studio, open `android/`, Build > Build APK.

## 8. USB installer
- One click: double-click the `.desktop` file. Terminal alternative: `bash install-usb.sh`.
- First install needs a real `findmypi.json` (placeholders are rejected). Later runs require the stick token to equal `/etc/findmypi.json` token.
- Writes `STATUS.txt` on the stick: hostname, IPs, Wi-Fi, SSH, agent state, server.
- An empty `UNLOCK` file on the stick lifts a lockdown (token still must match).
- Autorun: `sudo bash setup-autorun.sh` once per Pi. It installs a udev rule (label `FINDMYPI`), a `findmypi-usb@.service` template, and `/usr/local/sbin/findmypi-usb-run`, which mounts, runs `install-usb.sh`, unmounts.
- Pi OS does not autorun USB by default, so the one-time step cannot be skipped.

## 9. What was tested vs not
Tested (sandbox): relay endpoints, command queue, bad-token 401, bad-command 400; installer first-install, update, wrong-token refusal, UNLOCK, placeholder rejection; shell syntax; APK compiles.
**Not tested:** APK on a phone; agent on a real Pi (ipwho.is call, `loginctl lock-sessions`, `/etc/nologin` effect); `.desktop` launcher in Pi OS; udev autorun end to end; HTTPS exposure of the relay.

## 10. Known limits and risks
- IP geolocation is city-level and wrong behind VPNs/CGNAT or mobile hotspots.
- Lockdown does not block root. A thief with physical access can pull the SD card or boot another OS; this is a deterrent, not full-disk security.
- If the Pi is offline, commands wait in the queue and run at next check-in.
- Single shared token for everything; no per-device or per-user auth, no rate limiting, no token rotation.
- Anyone holding a stick with your token can run the USB installer as root (after autorun is enabled).
- Relay on plain HTTP exposes the token. Use HTTPS (Cloudflare Tunnel, Caddy, nginx).
- Autorun script mounts any partition labelled FINDMYPI.
- The agent copy in `usb-installer/` must be kept in sync with `pi-agent/`.

## 11. Suggested next steps
1. Deploy the relay on the 2pct.app home server behind HTTPS; set `FINDMYPI_TOKEN`; run as a systemd service.
2. Push to KRAN-K/2pctfindmypi (the cloud session could not reach the repo).
3. Real-Pi test: install via USB, then Locate, Lock, Lockdown, Unlock from the phone.
4. Release signing for the APK; remove cleartext once HTTPS is in place.
5. Optional: GPS dongle or Wi-Fi BSSID lookup for better accuracy; push notifications when a Pi comes online; per-device tokens; Tailscale as an alternative transport; an iPhone client if "iOS" was meant literally.

## 12. Reusable pieces for another project
- **Poll-and-command pattern** (agent POSTs state, receives queued commands): `server.py` + `findmypi_agent.py`. Works for any remote-control job on devices behind NAT.
- **Zero-dependency Android client** with HttpURLConnection and prefs: `MainActivity.kt`.
- **Token-gated root USB installer with status report-back**: `usb-installer/`.
- **Cloud APK build recipe**: section 7.
- Same Pi family as the other 2% projects (Pi 5 home server, Pi Task Cleaner, Pi Connect Launcher); the relay could be shared with them.
