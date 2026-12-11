# Chrome Web Store listing: Pi Hub (copy and paste these)

**Visibility:** Unlisted (anyone with the link can install it; it does not appear in search).
**Category:** Developer Tools
**Language:** English

## Name
Pi Hub

## Summary (max 132 characters)
Open your own Pi Hub gateway (SSH terminal, remote desktop, files, launcher) in a tab or the side panel.

## Detailed description
Pi Hub gives you one place to reach your Raspberry Pi devices from Chrome.

Pi Hub needs the free Pi Hub gateway running on a Raspberry Pi you own (source: github.com/KRAN-K/PiHub). This extension is the shortcut: enter your gateway address once, then open Pi Hub in a tab or in Chrome's side panel.

What you get inside Pi Hub:
- SSH terminal with phone-friendly keys, copy and paste, reconnect
- Remote desktop (VNC) in the browser
- File browser (upload, download, rename, delete)
- Live status for each Pi: temperature, load, memory, disk, uptime
- Launcher for the apps and services you host
- Works over Tailscale, so nothing is exposed to the public internet

The extension itself collects no data and has no analytics.

## Single purpose
Open the user's own Pi Hub gateway in a browser tab or the side panel.

## Permission justifications
- **storage:** remembers the gateway address the user enters in Options.
- **sidePanel:** lets the user open Pi Hub in Chrome's side panel.
- No host permissions, no remote code, no content scripts.

## Privacy practices (Developer Dashboard form)
- Does the extension collect user data? **No.** Tick none of the data categories.
- Certify: not sold, not used for unrelated purposes, not used for creditworthiness.
- Privacy policy URL: https://github.com/KRAN-K/PiHub/blob/main/PRIVACY.md
- Support / homepage URL: https://github.com/KRAN-K/PiHub

## Images
- Icon 128x128: already inside the package (icons/icon128.png)
- Screenshots (1280x800): store/screenshots/1-home.png, 2-terminal.png, 3-settings.png
- Small promo tile (440x280): store/promo-small-440x280.png

## Upload
Upload `PiHub-Chrome-Extension-v2.0.zip` (the release asset).
