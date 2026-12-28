# Changelog
Every change gets a version named v1.0, v1.2, v1.3 and so on. Bump with `node scripts/bump.mjs v1.2`; the version is shown in the web app header, the extension popup and the Android app, and is in the APK file name.

## v3.22
- The Terminal's Copy/Paste/Esc/Ctrl key bar now shows on every device, not just touchscreens -- dragging to highlight text in the terminal is unreliable on touch (xterm.js only really understands a mouse drag) and sometimes on a trackpad too, so the on-screen Copy button is the one dependable way to get text out. Copy now also falls back to grabbing everything currently on screen when nothing is selected, instead of silently doing nothing, and flashes "Copied" / "Nothing to copy" / "Copy failed" so it's obvious whether it worked.

## v3.21
- The gateway now detects its own LAN address (skipping Tailscale/Docker/loopback interfaces) and the "Local network address" field in Settings pre-fills with it, so setting up the faster same-Wi-Fi connection is just opening Settings and tapping Save instead of hunting for the IP yourself.

## v3.20
- Added "Never require a PIN for this card" to a host's Edit dialog -- turns off both the manual Lock button and theft-watch auto-lock for that card specifically, and immediately unlocks it if it was locked. Other cards and the main PIN lock are unaffected.
- Relabeled Settings' "Lock Pi Hub after being idle" -> "Never" option to make clear it means staying unlocked once you've entered the PIN, since that was already there but easy to miss.

## v3.19
- Added a "Local network address" setting (Settings, saved per device) so Pi Hub can skip the tunnel entirely and talk to the Pi directly over Wi-Fi when you're on the same network -- web app, Chrome extension and Android app all benefit (the Android app's in-app browser now also allows navigating to a LAN address, not just the tunnel one, instead of kicking it out to the system browser). Requires setting `BIND=0.0.0.0` on the Pi's gateway service; see README. Leave the setting blank to keep using the tunnel only, as before.

## v3.18
- Smoothed out dragging a card to reorder it on desktop: the card now actually lifts and follows your mouse in real time (with a subtle shadow and a dashed placeholder marking where it'll land), and the other cards glide out of the way instead of jump-cutting into their new spots. Previously the card just teleported between slots as you crossed into them, which read as glitchy.

## v3.17
- Added ▲/▼ move-up/move-down arrows next to each card's drag grip, so you can reorder cards one step at a time without dragging -- the Android app's WebView doesn't support drag-and-drop.

## v3.16
- Moved the device card's hide (✕) control out of the title strip -- where it sat right next to the collapse arrow and drag handle, an easy miss-click -- down into the row of action buttons as "🙈 Hide", and added a one-step confirm before it actually hides the card. (Hiding was always reversible from "Hidden devices" below the device list; it just wasn't easy to notice.)

## v3.15
- Gave up fighting SourceForge for TigerVNC: its download site 403'd a scripted fetch from three different places (this build server, GitHub's own CI runners, and Doug's PC), so no User-Agent trick or re-hosting plan was ever going to be reliable. When no VNC viewer is found now, PiScreen opens TigerVNC's download page in your actual browser instead -- which isn't blocked -- so you can install it once, then click Connect again.

## v3.14
- Fixed TigerVNC auto-download for good: SourceForge's download site sits behind bot-protection that can return an HTML "verify you're a browser" page to a scripted request even with a convincing User-Agent, which is what was still happening in v3.13. CI now fetches the TigerVNC Windows installer once at build time (where it isn't bot-blocked) and re-hosts it as a plain Pi Hub release asset; PiScreen downloads it from there -- a normal GitHub download, nothing to fight. SourceForge is kept only as a fallback for the rare case a build didn't manage to re-fetch it.

## v3.13
- Fixed the v3.12 TigerVNC download still failing ("corrupted and unreadable" when launched): the direct CDN link from SourceForge's best_release.json needs a browser User-Agent or it can hand back a mirror-picker web page saved with an .exe name instead of the real installer. Now downloads through SourceForge's own files/.../download redirect with a browser User-Agent, and checks the file is a real .exe (size + MZ header) before trying to run it, with a clear message instead of a confusing crash if it isn't.

## v3.12
- Fixed PiScreen's Wi-Fi/Ethernet "Connect" failing every time with "No Windows download found in the latest release": TigerVNC's GitHub releases don't carry any Windows binaries at all (never have -- they publish to SourceForge instead), so the auto-download was always doomed to fail. It now pulls the Windows installer from SourceForge's own release-info endpoint, which actually has it.

## v3.11
- PiScreen's device picker: double-clicking a device now connects right away, and pressing Enter (from the list or the address field) connects too -- no longer need to find and click the Connect button separately.

## v3.10
- The three Windows downloads (PiHub-Setup.exe, PiHub-FixLogin.exe, PiScreen.exe) are now published with their version in the filename (e.g. PiScreen-v3.10.exe), same as the APKs. The `/install/...exe` links keep their old plain names so nothing breaks, but now look up the actual versioned asset in the latest release and redirect there, so the download you get is correctly named.
- Fixed PiScreen's own "Check for update" (and the silent check on launch) to match the new versioned asset name instead of an exact "PiScreen.exe", which the previous rename would otherwise have broken.
- Note: the "Could not load devices: ... 404 Not Found" some of you may have hit after the last update was the Pi Hub gateway itself running older code (it needs to pull this release, not just the Windows tools) -- see below.

## v3.09
- PiScreen's device picker (Wi-Fi / Android buttons) no longer needs any Pi Hub login at all to list devices -- it hits a new public, no-auth `GET /api/public/hosts` (name/address/kind only, never a password) so it loads instantly every time, same as browsing the add-device screen in Pi Hub itself. Your Pi Hub password is still asked for, once per run at most, only when something sensitive is actually needed (View password / Reset password).
- Also fixed older Pi cards with no "kind of device" set not showing up in the Wi-Fi picker -- they're now included there (just not in the Android picker) instead of being silently filtered out.

## v3.08
- PiScreen: its own version number now matches Pi Hub's (shown as "PiScreen v3.08" -- previously it had a separate 1.x counter that didn't line up with the Pi Hub release it shipped in).
- PiScreen: added a "View password" button next to Reset password at the top of the window, so you can see what's currently saved in Pi Hub for this PC without going through Reset first.
- PiScreen: you're now asked for your Pi Hub password at most once per run -- it's kept in memory (never written to disk) and reused automatically after that by View password, Reset password, and the Wi-Fi/Android device picker, instead of asking again each time.
- PiScreen: the device picker now loads your Pi Hub devices automatically as soon as it opens (asking for your Pi Hub password first only if it isn't already cached), instead of requiring a separate password + Load click.
- PiScreen: fixed a possible staleness bug in the self-install step -- it now compares the downloaded file's contents, not its timestamp, so a freshly downloaded build always replaces the installed one.

## v3.07
- PiScreen's Wi-Fi and Android (scrcpy) buttons now open a picker: type your Pi Hub password, click "Load my devices from Pi Hub," and pick from the matching cards (Pi OS cards for Wi-Fi, Android cards for scrcpy) instead of typing an address from memory -- or still type one by hand if you'd rather. v1.6.

## v3.06
- PiScreen now checks for updates automatically on launch (quietly, no download), and shows a status message inviting you to click "Check for update" if a newer build is published. Clicking the button still does the actual download/install/restart as before. v1.5.

## v3.05
- New: retrieve a card's already-saved password instead of only resetting it. Added `GET /api/hosts/:id/reveal` (owner-only, password-auth cards only) and a 👁 View password button on each card in the web app. PiScreen's Reset-password dialog gained a matching "View saved password" button that looks it up from Pi Hub using the Pi Hub password already typed there.

## v3.04
- New: PiScreen.exe is now built and hosted alongside the other installers (linked from "Add a new device" > Windows PC). It's Doug's tool for viewing/controlling a Raspberry Pi's screen from a Windows PC over Wi-Fi or a direct Ethernet link (VNC) or Android (scrcpy) -- a real dark-themed window instead of a console, installs itself to the Start Menu/Desktop, downloads TigerVNC Viewer and scrcpy as needed, auto-configures the direct-Ethernet adapter, has its own Windows-password reset (with optional push into the matching Pi Hub card), and can update itself from this repo's releases.

## v3.03
- Fixed: the 🔑 Password and 🔁 Reset login dialogs no longer dump you back to the home screen when the attempt fails. A failed attempt now shows Retry (fix the password and try again, right there) instead of only Done.

## v3.02
- Improved: PiHub-FixLogin now shows the Windows username more prominently (boxed, in the window title, and repeated right before it closes), and always saves it to the local text file even if you choose not to reset the password.

## v3.01
- New: Fix-Android-Key.cmd / pihub-android-keyfix.ps1 -- the Android equivalent of the login-recovery tools, for when an already-added Android Pi box's card stops working because its SSH key is gone or wrong (reset, re-flash, never saved right). Run from a Windows PC on the same network as the box: re-reads the key over ADB and saves it onto the box's existing card (matched by its Tailscale address), instead of creating a duplicate. Linked from the Edit dialog on Android cards. (Android boxes sign in with this key, not a password, so there's no APK-based "forgot my password" tool for them -- this is the actual equivalent.)

## v3.00
- New: PiHub-FixLogin.exe (Windows) and pihub-fixlogin.sh (Pi OS/Linux) -- standalone, self-elevating recovery tools for when a device is signed in (facial recognition, a saved session) but the actual password is forgotten. Run them on the device itself: they show the sign-in username, can set a brand new known password without needing the old one, and push the result straight onto that device's own Pi Hub card. Linked from the 🔑 Password dialog on Windows and Pi OS cards, and built by CI alongside the other installers.

## v2.99
- New: 🔁 Reset login button on each card (Pi OS and Windows; not shown for Android, which signs in with a key, or for a card with no saved password/key yet). Changes the sign-in password on the device itself, over the connection Pi Hub already has, then updates the saved password here to match. This is for rotating a password that still works -- a card that's actually locked out needs the device-side recovery step first (see Edit).

## v2.98
- The 🔑 Password dialog (test/save a password) no longer closes and flashes back to the home screen while it checks the login. The result (worked / didn't work, in green or red) now shows right in the same dialog, with a Done button, instead of popping a second dialog afterward.

## v2.97
- Tapping anywhere on a closed card now opens it, not just the small ▸ chevron (the icon, drag handle, and hide ✕ still do their own thing instead).

## v2.96
- Fixed: a collapsed card next to an open one in the same row used to stretch to match the open card's height, leaving a big empty dark box under its title. Collapsed cards now sit at their own natural (compact) height regardless of what else is in that row.

## v2.95
- Host cards now default to collapsed on every card that hasn't been explicitly expanded, instead of starting expanded until you collapsed one -- a fresh Pi Hub load (or a newly added device) now shows everything collapsed by default. Expanding a card still remembers that choice.
- Collapsed cards now look like a proper compact row instead of a half-empty card: tighter padding, a hover highlight so it's clear the row is clickable, a bigger chevron, and the device-type/OS chip now stays visible when collapsed instead of disappearing (the "Locked" / "You are here" / "Last used" badges already did).

## v2.94
- The Pi OS installer's "Pi Hub" desktop shortcut now opens Pi Hub as its own app window (no browser tabs or address bar, via Chromium's `--app=` mode, with a Firefox fallback) instead of a plain browser tab, and gives it a proper icon instead of a generic one. Pi Hub already ships as an installable app (manifest + service worker); this just makes the auto-created shortcut use that instead of a bookmark. Re-run the installer on an already-set-up Pi to upgrade its shortcut too.

## v2.93
- Added ⟳ Restart and ⏻ Shut down buttons to every card. Works the same way the Lock button does (honors a card's PIN lock first, and asks you to confirm before acting). Raspberry Pi / Linux boxes go through sudo (using the saved login password, or passwordless sudo if that's set up and no password is saved); Windows runs its own `shutdown`; Android goes through `su`. All three report back honestly if the device actually refused the command (wrong sudo password, no root, no shutdown rights) instead of just assuming it worked.

## v2.92
- Fixed: the 💻 Terminal dropping its connection whenever a phone switches away to another app and back, which used to kill the whole remote shell -- fatal if a build was running in it. The gateway now keeps a disconnected terminal's actual SSH session alive for a few minutes (with its output held in a buffer), so reconnecting resumes exactly where you left off -- same shell, same running command, nothing missed from while you were away -- instead of opening a brand-new one. The Terminal also now reconnects on its own (immediately when the tab comes back to the foreground, with a short retry after that if needed) instead of needing a manual tap.
- If you're still seeing drops often on Android, it's worth turning off battery optimization for Pi Hub in your phone's Settings -- some phones kill background app network activity more aggressively than stock Android, and that's outside what the app itself can control.

## v2.91
- New: theft watch. If a Pi you've added goes unreachable for a full day straight, Pi Hub now locks that card on its own -- the same PIN gate the 🔒 Lock button sets, so Terminal, Files and Desktop stay blocked in Pi Hub until you enter the PIN, and its screen gets the lock-screen treatment too if it's actually reachable at the moment this fires. It never touches SSH itself, so even a false alarm (a power cut, a router reboot, your ISP having a bad day) can always be undone the normal way the moment the Pi is back -- nothing it does can lock Pi Hub itself out of a device.
- Set a Gmail address and an app password in Settings (make one at myaccount.google.com/apppasswords -- it's not your real Gmail password) and Pi Hub will email you once a self-locked Pi reconnects, so you find out it came back online even if you're not watching the app. No email set up means no emails, but the auto-lock itself still works and shows right on the card either way.
- Needs a main PIN set (🔒 PIN and lock) to do anything -- without one there's nothing for the lock to gate.
- Honest limit: this is a software lock, same as the manual one. It stops someone from just picking the Pi up and using what's running on it, but it can't stop someone determined enough to pull the SD card and re-image it from scratch -- no software-only protection can, on a device whose storage isn't encrypted (and encrypting it would bring back the exact "no way back in remotely" risk this whole feature is built to avoid).

## v2.90
- 📍 Locate now automatically switches on a Pi's Wi-Fi radio (just the radio, not its actual network connection) before scanning, if it was off. This is the fix for v2.89's "no Wi-Fi networks found" case on any Pi that's wired over Ethernet but still has working Wi-Fi hardware -- which was most of them -- so the free automatic location fix (v2.88, or Google's if a key is set) can actually find nearby networks, including the Pi's own router, instead of giving up. The Pi keeps using Ethernet for its real connection the whole time; this just lets it listen. Locate's card says plainly when it did this.

## v2.89
- 📍 Locate now says plainly when it found zero nearby Wi-Fi networks to work from, instead of just quietly falling back to the IP-based guess with no explanation -- this is the usual reason an address-level fix never shows up, and it's almost always because the Pi is plugged in over Ethernet with its Wi-Fi off (or has no Wi-Fi radio), not a sign anything is broken. There's no GPS on a Pi and no "location services" toggle to turn on; a saved address (under Edit) is the one fix that always works regardless.

## v2.88
- 📍 Locate now also tries a free, automatic Wi-Fi-based fix on its own, with no saved address and no Google API key needed: it checks the Pi's nearby Wi-Fi networks against a free public location database (mylnikov.org) and, when it gets a hit, reverse-geocodes it into a street address via OpenStreetMap. Used automatically whenever a host has no saved address and no Google key is set.
- Heads up: that free database is noticeably less reliable than Google's -- it often just doesn't answer in time, which Locate treats as a miss and falls back to the old IP-based guess. It's a genuine bonus when it works, not something to count on. A saved address (v2.87) is still the one guaranteed-accurate, always-free option for a Pi that mostly stays put.

## v2.87
- 📍 Locate now has a much simpler, completely free way to be accurate: type a Pi's actual street address into its Edit dialog once, and Locate shows exactly that from then on -- no API key, no Google account, no card on file, nothing to set up. Since these boxes mostly sit in one place, this beats guessing every time.
- To keep this useful for its original point -- noticing if a Pi gets moved -- Pi Hub remembers the public IP address the Pi was on when you saved that address, and flags it on later Locates if that's changed ("this may have moved"), with a one-click "Still here, stop warning me" to clear it once you've checked.
- The Google API key from v2.86 is now just a fallback for Pis without a saved address -- it still works exactly the same for anyone who set one up, but nobody needs it anymore.

## v2.86
- **📍 Locate** is now far more accurate and leads with a real street address, instead of just a city-level guess from the device's public IP: it scans for nearby Wi-Fi networks on the Pi (via `nmcli`, no connection to them needed) and, when a Google API key is saved in Settings, sends them to Google's Geolocation API -- the same technique phones and laptops use to get an accurate fix without GPS -- then reverse-geocodes the result into an address. Shows how accurate the fix is (e.g. "accurate to about 25 m"). Falls back to the previous IP-based city guess, with an explanation, whenever there's no key saved, no Wi-Fi networks are in range, or Google's API call fails for any reason -- Locate never breaks, it just won't be as precise.
- New optional **Google API key** setting (Settings dialog), saved encrypted like the Tailscale keys already were. Needs the Geolocation API and Geocoding API enabled on a Google Cloud project; Google's free monthly credit comfortably covers personal use. Nothing changes for anyone who doesn't set one.

## v2.85
- New **📍 Locate** button on Pi/Linux host cards: looks up the device's local network info (hostname, Wi-Fi/Ethernet, local address) and a rough, city-level location from its public IP (via ipwho.is), on demand over the same SSH connection everything else here already uses. No separate agent or relay to install -- this folds in the idea from the standalone `2pctfindmypi`/`findmypi` project (now archived as `findmypi/` in this repo for reference).
- **Lock** now sends `loginctl lock-sessions` (every active session on the box) instead of `lock-session` (just the one Pi Hub's SSH happened to be attached to) -- closer to "someone may have this Pi" than to "lock the desktop". It only marks sessions already open as locked; it never blocks new logins, so Unlock (which needs its own fresh SSH session) is never affected by it. A true login-blocking "Lockdown" (`/etc/nologin`, like the standalone findmypi agent had) was considered and deliberately left out: Pi Hub opens a new SSH session for every action, so undoing a login-block that way would need a login it just blocked -- a real self-lockout risk the standalone agent didn't have, since it kept running as a session Linux had already let in.

## v2.84
- Fixed the Keyboard button still doing nothing on a mouse-only Android box after v2.83's flicker fix: on some boxes Android has no software keyboard installed at all, so asking it to show one silently does nothing -- there's nothing wrong to fix there, nothing *to* show. The Keyboard button now notices within half a second when no real keyboard actually appeared (the screen didn't shrink for it) and automatically falls back to Pi Hub's own on-screen keyboard, which doesn't depend on Android having one installed. This is a web-only change -- "tap Update" picks it up, no app reinstall needed.

## v2.83
- The ⌨️ Keyboard button now also shows up on the PIN lock screen (`Pi Hub is locked`) -- it only ever existed on the sign-in screen before.
- Fixed the Keyboard button on a mouse-only Android box (no touchscreen, no physical keyboard): tapping it made the password field flicker without the keyboard actually appearing. The WebView was re-grabbing focus it already had, which interrupted the request. It now only grabs focus if it doesn't have it.

## v2.82
- **PiHub-Setup.exe now also installs the Chrome extension**, no Chrome Web Store approval needed: it force-installs Pi Hub's extension via a Chrome policy, using a signed package built once with a fixed key (so it keeps the same identity across updates). Step 3 (adding this PC as a host) now reports failures on its own instead of skipping the rest of the installer; the extension step has its own error handling too, so one failing doesn't stop the other.
- New `scripts/build-extension-crx.mjs`: re-signs the extension into `windows/extension.crx` + `windows/update.xml` whenever it changes, using the key saved as the `CHROME_EXT_KEY_B64` repository secret.

## v2.81
- Fixed the "Update" button grabbing the wrong app: since v2.77 added a second APK to every release (the Fix SSH app), checking for app updates could match that one instead of the real Pi Hub update -- installing it, so "Open" afterward launched Fix SSH instead of Pi Hub. The update check now matches the main app's APK by name specifically.

## v2.80
- Fixed **Update** failing with "Please commit your changes or stash them before you merge. Aborting": the update script's own `npm install` step was leaving `package-lock.json` locally modified, which then blocked the *next* update's `git pull`. It now discards any such local drift before pulling, since the Pi is never meant to hold real local edits.

## v2.79
- Fixed **Cover badge** still showing as one line: the v2.78 fix only let the button's text wrap if the button turned out too narrow for it, and this button was wide enough that it never did. It now forces "Cover" / "badge" (or "Hide" / "cover") onto their own lines, the same way **Uninstall / not protected** already does, instead of waiting on CSS wrapping.

## v2.78
- The Fix SSH home-screen shortcut script is now also shown as copy-paste text (with its own Copy button) right below the download link, in both the Add a new device dialog and the ⚠️ SSH-not-answering fix dialog — no need to download the file if you'd rather paste it straight into Termux.

## v2.77
- New **"Fix SSH" app** — a separate, tiny APK (`PiHub-FixSSH.apk`, downloadable from Add a new device and from the ⚠️ SSH-not-answering fix dialog) you install once on a rooted Android box. One button, "Fix SSH Now": restarts SSH and reinstalls its autostart script directly with root, no Termux typing, no network path to Pi Hub needed — built for exactly the moment Pi Hub itself can't reach the device.
- New **"Fix SSH" home-screen shortcut** for the same situation without installing a separate app: the Android setup script now also drops a Termux:Widget shortcut script onto the device, so adding a Termux:Widget widget to the home screen gives a one-tap "Fix SSH" icon. Existing devices can grab the script from the same two places as the new app.
- Every button in a card's action grid now wraps its label onto a second line instead of letting it run off the edge — this generalizes the v2.76 fix for the Protect-app button to "Cover badge"/"Hide cover" and any future multi-word button too.

## v2.76
- Fixed: the Protect-app button's text ("Uninstall protected" / "Uninstall not protected") was running off the edge of the button instead of wrapping. It's now two lines on purpose — "🔐 Uninstall" on top, the actual state underneath — so it always stays inside the button.

## v2.75
- Fixed: the Protect-app button showed "Uninstall not protected" with no red color at all whenever Pi Hub couldn't actually check the device (no password saved yet, or its SSH is down) — it was defaulting to the "not protected" wording without the color, which looked broken. It now has a real third state: a neutral, dashed "🔐 Protection: unknown" when it genuinely can't check, so that case never gets confused with a confirmed "not protected."

## v2.74
- Fixed: "Online" and "Tailscale running ✓" weren't actually rendering green — fixed so they always are, independent of any warning shown below them.
- The ⚠️ SSH-not-answering warning is now its own red, tappable button — tap it for specific, step-by-step fixes for that device's OS (Android: the exact Termux commands, plus the Battery/Termux:Boot settings that actually stop it from recurring; Windows: the PowerShell commands; Pi/Linux: the systemctl command or the raspi-config menu path) with a one-tap "Copy the fix command" instead of the old one-line generic hint.
- Replaced the 🛡 shield icon on the Protect-app button (it was rendering as an unrelated heart icon on some phones) with 🔐, which displays correctly everywhere.

## v2.73
- The **🛡 Protect app** button on Android cards now actually shows its real state, checked live on the box: red "🛡 Uninstall not protected" or green "🛡 Uninstall protected" — it used to always say "Protect app" no matter what. Tapping it now toggles both ways (it can turn protection off again, not just on).

## v2.72
- Cards now catch the gap between "Tailscale is connected" and "SSH is actually answering." If Tailscale says a device is online but nothing picks up on its SSH port, the card shows a warning right there — ⚠️ SSH not answering on port N — with what to do about it (open Termux and run sshd on Android, turn on OpenSSH Server on Windows, turn on SSH in raspi-config on a Pi/Linux box) instead of only surfacing as a raw "connect ECONNREFUSED" once you open a Terminal.
- The Terminal session, and the Password/sshtest checks, now show that same plain-English reason instead of the raw connection error.

## v2.71
- The **📜 Activity log** now shows who did what — the owner or a member's name — not just the device, now that members exist.

## v2.70
- New: **Members.** You (the owner) can now create extra logins — a username and password — for other people, and pick exactly which host cards each one is allowed to see and use (Terminal, Files, Desktop, lock/unlock, etc.). A member can't add, edit, rename or delete hosts, manage services, change Settings, manage the PIN, upload lock pictures, view the activity log, or manage other members — those stay owner-only, and the buttons for them are hidden when a member is signed in. A hidden card simply doesn't appear for them, the same as if it didn't exist. Manage members from the new **👥 Members** button next to Settings. The login screen now has a Username field (leave it blank to sign in as the owner, same as before).

## v2.69
- New **📜 Activity log** (next to Settings): records sign-ins (and wrong-password attempts), password changes, hosts added/edited/deleted, lock/unlock/lockdown, Terminal/Files/Desktop sessions opened, PIN and settings changes, and updates — each with a timestamp, the device it came from (Pi Hub app / Windows / Mac / Linux / Android / iOS browser), and its IP. Pi Hub has one shared password rather than separate logins, so "who" means which device, not a name. A **Clear log** button is included. Capped automatically so it can't grow without bound.
- The Android app's own browser identifies itself in the activity log (needs the new APK; everything else here is web-only).

## v2.68
- Fixed: right-click in the terminal now shows the browser's own normal menu (Copy, Paste, Select All, etc.) — the terminal library already wires this up on its own, and a leftover custom handler from v2.67/2.66 was silently blocking it from ever appearing.

## v2.67
- Right-click in the terminal now always pastes (not copy-if-selected), and Ctrl+V keeps working too. Added an **Enter** key to the on-screen keybar.

## v2.66
- Fixed: **Ctrl+V didn't paste** into the terminal, and **right-click always copied, even with nothing selected** (so it couldn't paste either). Ctrl+V now pastes reliably; right-click copies the selection if there is one, otherwise pastes — same as most terminals.

## v2.65
- On-screen keyboard: added a **#+=** page with special characters (`!@#$%^&*()-_=+[]{}\|;:'",.<>/?~` `), reached the same way a phone keyboard does it; moved backspace to the bottom row so it's reachable from either page.

## v2.64
- The sign-in screen's **⌨️ Keyboard** button now works in any browser, not just the native app: it opens an on-screen keyboard built into the page itself, for when a physical keyboard is missing or not working. (In the native app it still asks Android's own keyboard first.)

## v2.63
- Sign-in screen: added a **Forgot password?** link with recovery steps (change it from an already-signed-in device, or reset it on the Pi itself with the new `scripts/reset-password.mjs`), and an on-screen-keyboard button (native app only, mouse-driven Android boxes).
- Terminal: **Ctrl+C now copies the selection** instead of sending an interrupt, same as most Linux terminals (with nothing selected it still sends ^C as usual). **Right-click also copies the current selection.**

## v2.62
- Lowered the new password's minimum length from 8 to 4 characters.

## v2.61
- New **🔑 Change password** button (next to Settings) to change the Pi Hub sign-in password yourself, without editing anything on the Pi directly. Separate from the short PIN. You type the current and new password straight into the page; Pi Hub only ever stores a salted hash, never the plain text. Existing sign-ins elsewhere (like the extension's side panel) stay signed in.

## v2.60
- Fixed the "Updates" result squeezing itself into an unreadable strip in the top bar (e.g. "App: v2.59 up to date ✓" showing as just "A..."). It now drops down as its own small card under the top bar instead of fighting the tabs for space in the same row.

## v2.59
- New **⌨ Keyboard** button in the Terminal's key bar, shown in the Android app even when the input device is a mouse: Android doesn't offer its on-screen keyboard just because a text box got focus from a mouse click (only from touch), so with a mouse and no physical keyboard there was no way to type at all. Opening Terminal now also asks for it automatically.

## v2.58
- Cleaned up the top bar on phones: it had years of small layout patches stacked on top of each other, which could squeeze the Home tab down to nothing or leave an open session tab showing as a bare sliver of color. The Home tab now always stays fully visible, other open tabs scroll properly instead of getting clipped, and Server/Sign out collapse to icon-only on narrow screens instead of wrapping their text.

## v2.57
- Fixed the drag-to-reorder grip (⠿) grabbing cards by accident while scrolling the device list on a phone. A quick swipe over it now just scrolls; only a brief press-and-hold on the grip starts a drag.

## v2.56
- Lock now actually works on Android cards: a chosen picture covers the whole screen and blocks taps, instead of just putting the box to sleep. Android has no desktop lock program (swaylock/i3lock are Linux-only), so this reuses the cover-badge overlay in full-screen, tap-blocking mode. Unlock removes it the same way.

## v2.55
- Fixed a regression from v2.54: closing Desktop on an Android card was force-stopping droidVNC-NG to clear the recording chip, which also made Android silently revoke the app's fast screen-capture mode and mouse/keyboard (Input accessibility) permission. It now only stops the VNC server, not the whole app, so those stay granted.

## v2.54
- The cover badge now shows top-left instead of top-right, to sit over the recording chip on boxes that show it there.
- Closing Desktop on an Android card now tells the box to stop screen sharing, so the red recording chip actually goes away instead of staying on after you leave.
- New **🛡 Protect app** button on an Android card registers the Pi Hub app as a device administrator, so uninstalling it needs an extra step in Settings first. It's a speed bump, not a password lock.

## v2.53
- Fixed the cover badge not appearing (and failing silently): the Pi Hub app needs Android's "draw over other apps" permission, which the server now grants with root before showing the picture.

## v2.52
- Fixed the cover-badge picker showing the Pi-lock picker's "No picture (normal lock)" button, which didn't apply there.

## v2.51
- **Cover badge for Android boxes.** New **🫥 Cover badge** button on an Android card shows a picture (from the same lock-screen library, or your own upload) in the top-right corner while you're working on it. Tap it again to hide it. It cannot cover Android's own screen-sharing chip in the status bar — only Android draws that, and no app can hide it — but it keeps that corner from drawing the eye. Needs the box's password saved and the Pi Hub app installed there.

## v2.50
- `pihub-vnc start` (rooted Android) now also grants droidVNC-NG draw-over-apps, notifications and turns on its Input accessibility service, so it starts without any popup and keyboard and mouse control work.

## v2.49
- Android screen sharing: `pihub-vnc start` now grants droidVNC-NG the screen-recording permission (root) so it stays in fast mode and the "Slow fallback screen capture" popup stops appearing.
- Desktop on an Android card that has no screen sharing now says what to do instead of just "Is VNC enabled?".

## v2.48
- Dialog tidy-up: tick boxes now sit beside their text and the explanation text is smaller.

## v2.47
- **Lock screen pictures.** Locking a Pi can now show a picture on the Pi's own screen (12 built in: funny, serious, scary; upload your own too). Pick one, tap **Preview** to see it full size before you commit. Works from 🔒 Lock on a card and from 🚨 Lockdown; the last picture is remembered. New **🖼 Lock pictures** button (bottom row) to browse, preview, upload and delete.
- On Raspberry Pi OS the first lock installs a lock program (swaylock on Wayland, i3lock on X11) using the saved Pi password. The Pi's login password gets back in at the Pi; Unlock in Pi Hub removes the lock remotely. Android boxes can only be put to sleep, Windows PCs cannot be locked.

## v2.46
- The update check gives up after 8 seconds instead of sitting on "Checking…" forever, and says so.

## v2.45
- When an update is waiting, the top bar now shows ONE red button (⬇ Update v2.xx) instead of "Update available" plus "Update Pi now". The 🔄 check button comes back when you are up to date. The button stays until you use it.

## v2.44
- **A PIN for each card, and 🚨 Lockdown.** 🔒 Lock on a card can set that card's own PIN (blank = use the main PIN). A card unlocks with its own PIN or the main PIN. The new **🚨 Lockdown** button (Hosts row) lets you tick cards and lock them all at once, optionally locking each device's screen too; your ticks are remembered.

## v2.43
- **PIN code, auto lock and card locks.** 🔒 PIN and lock (bottom of the page) sets a 4-12 digit PIN and the idle time (1, 5, 15, 30 minutes or Never; default 15, per device). Pi Hub covers the screen after that idle time or when you tap 🔒 in the top bar; it stays locked after a reload. Each card has 🔒 Lock / 🔓 Unlock: a locked card refuses Terminal, Files, Desktop, Edit and Delete (enforced on the Pi) until the PIN is entered, and Lock can also ask the device to lock its own screen (Pi OS `loginctl lock-session`, rooted Android screen off; not Windows). Five wrong PINs pause tries for a minute.

## v2.42
- **Desktop button on Windows cards.** Works with a VNC server on the PC (e.g. TightVNC, port 5900); Pi Hub asks for the VNC password each time.

## v2.41
- **🔑 Password button on every card** (not on key-login cards). Set or replace the saved password for just that card, remove it (ask every time), or test a password once without saving it. After saving, it tests the login and tells you if it worked. New `POST /api/hosts/:id/passtest`.

## v2.40
- Password and username boxes no longer get auto-filled by the browser with an old saved password (Edit and the Connect prompt), which made new passwords look like they weren't saving.

## v2.38
- Cards with no saved password (and Android Pis) now guess the Pi model from the card name or the Tailscale device name (e.g. "HP Pi5", "raspberry-pi-5"). Edit → Device type always wins.

## v2.37
- Device type and OS now show on every card, as coloured chips (Pi OS pink, Android green, Windows blue, Linux amber). Pis with a saved password get their model and OS looked up when the page loads (this was missing before, so the first two cards showed nothing).

## v2.36
- **Android app: silent update on rooted boxes.** If the box has root (Magisk), the update installs with no installer screen and no Play Protect prompt, then Pi Hub reopens itself. Boxes without root still use the normal installer screen.

## v2.35
- **Device type on every card** (🏷 Pi 5 · Pi OS, Pi 4 · Android, Windows…). Pis with a saved password are detected automatically (model and OS) and remembered. For anything else, choose it in Edit → Device type (Pi 5, Pi 4, Pi 3, PC, Phone, TV box…). Android and Windows cards always show their OS.

## v2.34
- **Notes on every card.** Tap "📝 Add a note" on a card, type, and it saves itself. The first line shows on the card (gold when a note exists). Notes are stored on the Pi, so every device sees them. New `POST /api/hosts/:id/note`.

## v2.33
- **"📍 You are here"** tag and green outline on the card for the device you're using, and **"⭐ Last used"** tag and gold outline on the card whose Terminal, Files or Desktop you opened last (remembered per device). New `GET /api/whoami`. Also fixed the top bar drifting left when no update result is showing.

## v2.32
- Updates button moved to the left, next to Home. Its result shows to the right of it.

## v2.31
- Update result now shows right inside the top bar (centre), on one line, instead of a popup. Wording shortened to fit phones.

## v2.30
- Update button is back on the right. Its result now floats in the top middle as a popup instead of pushing the page down. Tap elsewhere to close it; "up to date" closes itself after a few seconds.

## v2.29
- Update button is now centred in the top bar. On a phone it shrinks to an icon (✓ up to date, ⬆ update available).

## v2.28
- **Automatic update check.** On open, and every 30 minutes after, Pi Hub quietly checks and the top-bar button shows "✓ Up to date" or a red "⬆ Update available". Web and Pi only.

## v2.27
- **Updates button moved to the top bar**, next to the version. Tap it to check; the result and the Update now button show right under the bar. Web and Pi only.

## v2.26
- **Card layout fixed.** The ✕ and drag handle no longer spill outside the card, names no longer squash or wrap badly, and cards are a little wider (about 4 across on a TV). The status now sits on its own line under the address ("Online · Tailscale running ✓"). Web and Pi only.

## v2.25
- **Tailscale line on every card.** Each card now says whether its device is on your Tailscale network and running ("Tailscale: running ✓"), or not running / device off with when it was last seen, or not a tailnet device at all. The Pi that runs Pi Hub is marked "🏠 Runs Pi Hub". Web and Pi only; the v2.24 app is still current.

## v2.24
- **Online / offline.** Every card shows a green or red dot with "Online" or "Offline" (Tailscale's own view of the device), refreshed every 30 seconds and with ↻ Status.
- **Hide cards.** The ✕ on a card hides it; "Hidden devices" under the list brings it back. Saved on the Pi, so every browser and the app agree.
- **Collapse cards.** The ▾ on a card folds it to just its title row and status dot; "⇕ Collapse all" folds every card at once. Saved too.
- **Android app updates fixed up.** The app now downloads the update itself (not through Android's download manager, which some Pi Android builds lack), shows progress and any error in a banner at the bottom of the page, and falls back to a root install on rooted boxes when there is no installer screen.

## v2.23
- **Add Android Pi.** New "🤖 Add Android Pi" button for KonstaKANG / LineageOS Pi builds, which have their own SSH server (root, key login). Paste the key and Pi Hub adds the card and tests the login, so Terminal works with no Termux. Not yet tried on a real KonstaKANG box. SSH-test messages now make sense for key hosts.

## v2.22
- **Reorder your devices.** Drag a card by the ⠿ handle (top right of each card) to move it; works with a mouse or a finger. The order is saved on the Pi, so every browser, the app and the extension show the same order.
- New `install/pihub-android-vnc.sh`: start/stop screen sharing on a rooted Android Pi on Tailscale only, and set up Termux:Boot.

## v2.21
- **Desktop for Android boxes.** Android hosts now have a Desktop button. In the Android app, "Set up THIS Android device" can install droidVNC-NG (screen sharing) with one tap, and Run checks reports whether screen sharing is on.

## v2.20
- Fixed the Android (Termux) installer stopping silently after "1/4 Packages" when run as curl | bash. It now checks that SSH installed and says what to do if not.

## v2.19
- Run checks: the "Pi Hub can log in over SSH" line now really tries to log in (it wrongly said details were unavailable for Android boxes), and tells you if the password is missing or wrong.

## v2.18
- **Run checks.** In the Android app, "Install on new device" now checks this device and tells you what to fix: Tailscale installed and connected, Tailscale address, Termux installed, SSH running, Pi Hub reachable, device listed in Pi Hub, and SSH login working. It runs by itself when you open the screen.

## v2.17
- **Android app sets the device up for you.** "Install on new device" now has a "Set up THIS Android device" section inside the app: one tap each to download and install Tailscale and Termux (the latest official versions, no Play Store needed), then a button that copies the Termux setup command. The "Can't reach your Pi" page also turns into "Install Tailscale" when Tailscale is missing.

## v2.16
- The browser check page (/diag.html) now loads the real Pi Hub page inside itself and reports any error it hits, so a blank screen can be diagnosed.

## v2.15
- Added a browser check page at /diag.html that shows the browser version and any error. Open it on a device where Pi Hub shows a blank screen.

## v2.14
- **Works on older Android WebViews / TV boxes.** The page no longer uses top-level await (from the VNC library) and is built for Chrome 67 and newer, so boxes without Play Store updates no longer show a blank screen.

## v2.13
- **Never-expiring auto-join.** Save a Tailscale OAuth client (ID, secret and a tag) once in Settings. Every time you open "Install on new device", Pi Hub asks Tailscale for a brand-new key that works for ONE device and expires in 24 hours, and puts it in the installers. Nothing long-lived ever sits in a downloaded file. A plain saved key still works as a fallback.

## v2.12
- **Join my Tailscale automatically.** Save a Tailscale key once in Settings (stored encrypted on the Pi, never shown again). In "Install on new device", a new section gives you personalised installers and copy-paste commands for Raspberry Pi OS and Windows that join the new device to your Tailscale network with no sign-in and then add it to Pi Hub. For Android, the same section copies the key so you can paste it into the Tailscale app (Android always asks you to allow the VPN, so that one step cannot be automatic).
- The shell and Windows installers accept the key (TS_AUTHKEY) and fall back to the normal sign-in when none is given.

## v2.11
- New **Find devices** button: reads every device on your Tailscale network (through the Pi), shows which are online and already added, and lets you add one with a single tap. The name, address, device type and port are filled in for you.

## v2.10
- Android app: when the phone cannot reach the Pi (almost always because Tailscale is off), it now shows a friendly "Can't reach your Pi" page instead of the blank browser error. It has an Open Tailscale button, Try again, and Change server address, and it reconnects by itself as soon as the Pi is reachable.

## v2.9
- Cleaner home page: each device card now shows just its icon, name, address, location, temperature (it turns orange or red when warm or hot) and the action buttons. Load, memory, disk, uptime, drives and notes are in the Details button.

## v2.8
- One update button: when both the Pi and the Android app are behind, a single "Update now" updates the Pi first and then installs the new app.
- Android app: the update download now uses Android's own download manager (works with VPN/Tailscale and shows a notification), and falls back to the phone's browser if it cannot. This fixes "Update failed: failed to connect to github.com".
- The Home tab is no longer cut off in the header on phones.

## v2.7
- The "Buy me a coffee" link is now a small, quiet button at the bottom of the home page instead of a big card.

## v2.6
- Change the icon of each device: tap its icon on the home page (or "Change icon" in Details) and pick from about 50 ready-made icons, or upload your own picture. Pictures are cropped square and shrunk automatically. "Reset" goes back to the default.

## v2.5
- Friendlier look: icons on buttons, tabs, headings and status chips (terminal, files, desktop, drives, temperature, memory, uptime), a Raspberry Pi / Android / Windows icon on each device, and file-type icons in the file browser.

## v2.4
- Added a "Buy me a coffee" link at the bottom of the home page (and in the README).

## v2.3
- Tap an external drive on a Pi's card (or "Open" in Details) to see that drive on its own screen: capacity, free space, model, serial, partitions with usage bars, your own name and notes, and a button to browse its files.
- Temperature is colour-coded: green under 65 C, orange from 65 C (warm), and red from 75 C. Red pulses, says TOO HOT, outlines the whole card and shows what to check.

## v2.2
- Roomier, easier-to-read layout on phones and tablets: bigger touch buttons, status shown as chips, section headers no longer squashed, and the Details screen slides up as a full-width sheet with larger text and fields.

## v2.1
- New **Details** button on every host: model, operating system and version (Raspberry Pi OS image date), kernel, processor, memory, hostname, network and Tailscale addresses.
- Lists every attached drive (SD card, USB, NVMe): size, model, serial, partitions, where it is mounted and how full it is. You can give each drive your own name (for example "Backup SSD").
- Add a location and notes for each device; they show on its card, along with each external drive's name, size and how full it is.
- Note: the Chrome extension is unchanged. Updating the Pi (Check for updates, then Update Pi now) is all that is needed.

## v2.0
- Chrome Web Store ready: store listing text, screenshots, promo tile and privacy policy (`store/`, `PRIVACY.md`). Removed the folder-based self-update from the extension (the store updates it automatically).

## v1.9
- PiHub-Setup.exe now has the Pi Hub icon. The Install dialog also shows a PowerShell one-liner for Windows that avoids the SmartScreen warning (the .exe is unsigned).

## v1.8
- Extension: when a newer version exists, a green "Update vX · Install" button appears in the popup. Click it (first time: choose the extension's folder once) and it downloads the new files into that folder and reloads itself.

## v1.7
- Opening Pi Hub (app, browser or extension) checks for updates once; if there is one it offers "Update now" or "Next time I open it".
- Install on new device: also download the Windows installer (PiHub-Setup.exe: Tailscale + SSH server + adds the PC) and the Android app (APK). Windows and Android hosts show Terminal and Files only.
- Edit host: optional "rename the actual device" (tick the box and confirm). Changes the hostname, /etc/hosts and the Tailscale name. Blocked for the Pi that runs Pi Hub itself.
- "Update Pi now" button under Check for updates: the Pi pulls the new version from GitHub, rebuilds, restarts and the page reloads. (The Pi must be on a version that has this once; update it manually one last time.)
- Installers can be downloaded from the "Install on new device" dialog.
- Double-click installer for Raspberry Pi OS: `Install-PiHub.desktop` (attached to each release).
- Install on new devices: one command for Raspberry Pi OS (`install/pihub-pi.sh`) and one for Android on a Pi in Termux (`install/pihub-android.sh`). Each joins Tailscale, turns on SSH (plus VNC on a Pi OS), and adds itself to Pi Hub automatically. Pi OS also gets a "Pi Hub" shortcut.
- Home: "Install on new device" button shows the commands. Android hosts show Terminal and Files only.
- Gateway: new `/api/enroll` (tailnet addresses only; a device can only add itself; no credentials stored).

## v1.6
- Extension: Options pre-fills your Pi Hub address and gives clearer messages when the address is empty or invalid.

## v1.5
- Home: greeting with your name, and a live status line on each host with a saved password (temperature, load, memory, disk, uptime; refreshes every 30 s).
- Settings: your name (all devices), terminal text size, keep screen on during sessions (this device).
- Terminal: Paste, Copy and text-size buttons on the phone key bar; tap the red badge to reconnect when a session drops.

## v1.4
- Update information now appears right under the "Check for updates" button instead of in a pop-up.

## v1.3
- "Check for updates" button on the Home screen. In the Android app it downloads the new APK from GitHub and starts the install (installs over the old app, same signing key). For the Pi it shows the update commands.

## v1.2
- Password boxes have a Show/Hide button (sign-in screen and all dialogs).
- Back button: from any tab it returns to the Home screen (also closes dialogs); on Home it leaves the app.

## v1.0
- Version names are now v1.0, v1.2, v1.3 ... (the earlier test builds were 0.1.x and 0.2.0).

## 0.2.0
- Version numbers everywhere (web app, gateway, extension, Android app, APK file name).
- Android: server address is pre-filled (https://white.tail675a30.ts.net/); no first-run prompt.
- Android: app signs with a fixed key when the build has one, so new versions install over old ones.
- Web: clearer tab bar with large close buttons.
- Desktop: signs in to wayvnc (Pi OS default) using the saved Pi password.
- Files tab (SFTP), saved credentials form fixes.

## 0.1.x
- First builds: SSH terminal, VNC, launcher, Chrome extension, Android WebView app.

## Release process
Everything is edited and built on GitHub. Pushing builds the APK. When the KEYSTORE_B64 and KEYSTORE_PASSWORD repository secrets exist, the APK is signed with the fixed key and published at https://github.com/KRAN-K/PiHub/releases as `PiHub-vX.Y.apk`; new versions then install over old ones. The signing key itself is never stored in the repository.
