# Pi Hub

One gateway on your Pi, three ways in: **web app**, **Chrome extension**, **Android app**.
Each gives you an SSH terminal, an SFTP file browser (browse, upload, download, rename, delete), a VNC remote desktop, and a launcher for services hosted on the Pi.

```
Phone / Chrome / browser ──HTTPS──> 2pct.app tunnel ──> gateway (Pi :8787) ──> SSH / VNC on any LAN host
```

The gateway serves the web app and bridges WebSockets to SSH (via `ssh2`) and VNC (raw TCP to noVNC).
It only connects to hosts you have saved, so it cannot be used as an open proxy.

## 1. Install the gateway on the Pi
Needs Node 20+ (`node -v`). Build the web client once (on the Pi or your PC) and copy `gateway/public`.

```bash
cd ~/pi-hub/web     && npm install && npm run build   # writes ../gateway/public
cd ~/pi-hub/gateway && npm install --omit=dev
node server.js                                       # first run prints a login password ONCE
```
Run it as a service: edit paths in `pihub.service`, then
`sudo cp pihub.service /etc/systemd/system/ && sudo systemctl enable --now pihub`.
Set your own password instead of the generated one with `PIHUB_PASSWORD=... node server.js` on the *first* run.
Config lives in `gateway/data/config.json` (mode 600; saved SSH secrets are AES-256-GCM encrypted).

## 2. Put it on 2pct.app
The gateway binds to 127.0.0.1 only. Point a subdomain (e.g. `pi.2pct.app`) at `http://127.0.0.1:8787`
using whatever already serves 2pct.app from the Pi (Cloudflare Tunnel, Caddy, nginx...).
It MUST be HTTPS (the login token and terminal traffic ride on it). WebSocket upgrade must be enabled on the proxy.

### Optional: a faster path over your own Wi-Fi
The tunnel above always works, but it's a round trip through the internet even when your
phone/PC and the Pi are on the same Wi-Fi. To skip that round trip on your home network:
1. On the Pi, change `Environment=BIND=127.0.0.1` to `Environment=BIND=0.0.0.0` in the installed
   `/etc/systemd/system/pihub.service`, then `sudo systemctl daemon-reload && sudo systemctl restart pihub`.
   This makes the gateway answer plain HTTP on your LAN too, in addition to the tunnel -- fine for
   a home network, but note it's unencrypted and reachable by anything on that Wi-Fi (not just your
   own devices), unlike the tunnel.
2. Find the Pi's LAN IP (`hostname -I` on the Pi, or your router's device list).
3. In Pi Hub's Settings (web app or Android app -- it's saved per device), set "Local network
   address" to `http://<that LAN IP>:8787`. Leave it blank to never use it.

When that address is reachable, Pi Hub uses it automatically instead of the tunnel; otherwise it
falls straight back to the tunnel address with barely a delay.

## 3. On the Pi, enable what you want to reach
- SSH: `sudo systemctl enable --now ssh`
- Desktop: Pi OS Bookworm/Trixie -> `sudo raspi-config` -> Interface Options -> VNC (RealVNC, port 5900). In RealVNC server options set
  authentication to "VNC password" (noVNC cannot do RealVNC's own account login).
- Other devices (your second Pi 5, Pi 4 Android boxes): add them as hosts using their LAN IP.

## 4. Chrome extension
`chrome://extensions` -> Developer mode -> Load unpacked -> choose `extension/`.
Open Settings, enter `https://pi.2pct.app`. The popup opens Pi Hub in a tab or the side panel.

## 5. Android app
`android/` is a small Kotlin WebView app. Build in Android Studio, or push this repo to GitHub: the workflow in
`.github/workflows/build.yml` builds `app-debug.apk` as a downloadable artifact. On first launch it asks for the server address;
a "Server" button in the web header changes it later.
Debug builds are signed with a throwaway key; for updates-in-place later, add a fixed release keystore.

## Security notes
- Login is rate limited (5 failures then backoff). Use a long password.
- Tokens last 30 days; "Sign out" clears it on that device only. Delete `secret` in config.json and restart to revoke all tokens (this also invalidates saved SSH passwords).
- Consider also putting Cloudflare Access (or similar) in front of the subdomain.

## Not built yet
Recursive folder delete/download, multiple users, 2FA, tmux-style session persistence across reconnects.


## Adding a new device
On a new Raspberry Pi OS machine: `curl -fsSL https://raw.githubusercontent.com/KRAN-K/PiHub/main/install/pihub-pi.sh | bash`
On Android (KonstaKANG build) in Termux: `curl -fsSL https://raw.githubusercontent.com/KRAN-K/PiHub/main/install/pihub-android.sh | bash`

## Find My Pi
`findmypi/` is a standalone companion system -- locate and remotely lock a Pi from an
Android phone via a separate polling relay (not part of the gateway above). See
`findmypi/README.md` for the relay, agent, USB installer and app.

## Support

Pi Hub is free. If it is useful to you, you can [buy me a coffee](https://buymeacoffee.com/whited).
