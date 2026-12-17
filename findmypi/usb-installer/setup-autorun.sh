#!/bin/bash
# 2pctfindmypi: one-time autorun setup for this Pi.
#
# Run once per Pi: sudo bash setup-autorun.sh
#
# After this, any USB stick labelled FINDMYPI that's plugged in will
# automatically be mounted, have install-usb.sh run on it, and be unmounted
# again -- no desktop session or double-click needed. Pi OS does not autorun
# USB media by default, so this one-time step can't be skipped.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this with sudo: sudo bash setup-autorun.sh" >&2
  exit 1
fi

RUNNER=/usr/local/sbin/findmypi-usb-run
UDEV_RULE=/etc/udev/rules.d/99-findmypi-usb.rules
SERVICE=/etc/systemd/system/findmypi-usb@.service
MOUNT_ROOT=/mnt/findmypi-usb

echo "Installing $RUNNER ..."
mkdir -p "$MOUNT_ROOT"
cat > "$RUNNER" << 'EOF'
#!/bin/bash
# Invoked by findmypi-usb@.service with the partition device name (e.g. sda1) as %i.
set -u
DEV="/dev/$1"
MOUNT_POINT="/mnt/findmypi-usb/$1"

log() { logger -t findmypi-usb "$*"; }

if [ ! -b "$DEV" ]; then
  log "no such device: $DEV"
  exit 1
fi

mkdir -p "$MOUNT_POINT"
if ! mount -o ro "$DEV" "$MOUNT_POINT"; then
  log "failed to mount $DEV"
  rmdir "$MOUNT_POINT" 2>/dev/null || true
  exit 1
fi

if [ ! -f "$MOUNT_POINT/install-usb.sh" ]; then
  log "$DEV has no install-usb.sh at its root -- not a Find My Pi stick, ignoring"
  umount "$MOUNT_POINT" 2>/dev/null || true
  rmdir "$MOUNT_POINT" 2>/dev/null || true
  exit 0
fi

log "running install-usb.sh from $DEV"
# The stick is mounted read-only (safer default for an autorun trigger), but
# install-usb.sh writes STATUS.txt back onto it, so remount read-write first.
mount -o remount,rw "$MOUNT_POINT" || log "could not remount $MOUNT_POINT read-write -- STATUS.txt won't be written"
(cd "$MOUNT_POINT" && bash ./install-usb.sh) >> /var/log/findmypi-usb.log 2>&1
RC=$?
log "install-usb.sh exited $RC, see /var/log/findmypi-usb.log"

sync
umount "$MOUNT_POINT" 2>/dev/null || true
rmdir "$MOUNT_POINT" 2>/dev/null || true
exit "$RC"
EOF
chmod +x "$RUNNER"

echo "Installing $SERVICE ..."
cat > "$SERVICE" << 'EOF'
[Unit]
Description=Run the 2pctfindmypi USB installer for %i
After=local-fs.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/findmypi-usb-run %i
EOF

echo "Installing $UDEV_RULE ..."
cat > "$UDEV_RULE" << 'EOF'
# Only partitions labelled FINDMYPI trigger the installer, so an ordinary
# USB stick plugged in for any other reason is left completely alone.
SUBSYSTEM=="block", ENV{ID_FS_LABEL}=="FINDMYPI", TAG+="systemd", ENV{SYSTEMD_WANTS}="findmypi-usb@%k.service"
EOF

systemctl daemon-reload
udevadm control --reload-rules

echo
echo "Done. Label a USB stick FINDMYPI (e.g. sudo fatlabel /dev/sdX1 FINDMYPI)"
echo "and plug it in -- install-usb.sh on it will run automatically."
echo "Logs: /var/log/findmypi-usb.log  and  journalctl -t findmypi-usb"
