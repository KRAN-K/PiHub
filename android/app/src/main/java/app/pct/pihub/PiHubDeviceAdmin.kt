package app.pct.pihub

import android.app.admin.DeviceAdminReceiver

// Registering this as a device administrator makes Android ask "deactivate this admin first"
// before the app can be uninstalled through the normal long-press / App info screen. It is a
// speed bump, not a password lock: anyone who finds Settings > Security > Device admin apps,
// or anyone with root, can turn it off in a couple of taps.
class PiHubDeviceAdmin : DeviceAdminReceiver()
