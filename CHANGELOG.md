# Changelog
Every change gets a version named v1-0, v1-2, v1-3 and so on. Bump with `node scripts/bump.mjs v1-2`; the version is shown in the web app header, the extension popup and the Android app, and is in the APK file name.

## v1-0
- Version names are now v1-0, v1-2, v1-3 ... (the earlier test builds were 0.1.x and 0.2.0).

## 0.2.0
- Version numbers everywhere (web app, gateway, extension, Android app, APK file name).
- Android: server address is pre-filled (https://white.tail675a30.ts.net/); no first-run prompt.
- Android: app signs with a fixed key when the build has one, so new versions install over old ones.
- Web: clearer tab bar with large close buttons.
- Desktop: signs in to wayvnc (Pi OS default) using the saved Pi password.
- Files tab (SFTP), saved credentials form fixes.

## 0.1.x
- First builds: SSH terminal, VNC, launcher, Chrome extension, Android WebView app.
