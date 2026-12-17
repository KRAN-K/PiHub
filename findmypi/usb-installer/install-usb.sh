#!/bin/bash
# 2pctfindmypi USB installer / updater.
#
# First install: edit findmypi.json on this stick with your real server + token,
# then run this on the Pi (double-click "Install Find My Pi.desktop", or
# `sudo bash install-usb.sh` from a terminal). It installs the agent and starts it.
#
# Later runs (same stick, re-run on the same or another Pi): the stick's token
# must match the token already configured on the Pi, or the update is refused.
# This stops a lost/stolen stick from reconfiguring a Pi it doesn't belong to.
#
# An empty file named UNLOCK next to this script lifts a lockdown on the Pi
# (token still must match) -- useful if the Pi has no network to take an
# "unlock" command from the relay.
#
# Always writes STATUS.txt back onto this stick: a snapshot of the Pi's
# hostname, IPs, Wi-Fi, SSH and agent state, for whoever is holding the stick.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STICK_CONFIG="$SCRIPT_DIR/findmypi.json"
STICK_AGENT="$SCRIPT_DIR/findmypi_agent.py"
UNLOCK_FILE="$SCRIPT_DIR/UNLOCK"
STATUS_FILE="$SCRIPT_DIR/STATUS.txt"

CONFIG_PATH="/etc/findmypi.json"
INSTALL_PATH="/usr/local/sbin/findmypi_agent.py"
STATE_PATH="/var/lib/findmypi_state"
NOLOGIN_PATH="/etc/nologin"

PLACEHOLDER="CHANGE_ME"

if [ "$(id -u)" -ne 0 ]; then
  echo "This needs to run as root. Try: sudo bash install-usb.sh" >&2
  exit 1
fi

if [ ! -f "$STICK_CONFIG" ]; then
  echo "Can't find $STICK_CONFIG on this stick." >&2
  exit 1
fi

read_field() {
  python3 -c "import json,sys;print(json.load(open(sys.argv[1])).get(sys.argv[2],''))" "$STICK_CONFIG" "$1"
}

STICK_SERVER="$(read_field server)"
STICK_TOKEN="$(read_field token)"
STICK_NAME="$(read_field name)"

if [ -z "$STICK_SERVER" ] || [ -z "$STICK_TOKEN" ] || \
   [ "$STICK_SERVER" = "$PLACEHOLDER" ] || [ "$STICK_TOKEN" = "$PLACEHOLDER" ]; then
  echo "findmypi.json on this stick still has placeholder values." >&2
  echo "Edit server, token (and optionally name) before running this." >&2
  exit 1
fi

if [ "${#STICK_TOKEN}" -lt 16 ]; then
  echo "The token in findmypi.json must be at least 16 characters." >&2
  exit 1
fi

[ -n "$STICK_NAME" ] && [ "$STICK_NAME" != "$PLACEHOLDER" ] || STICK_NAME="$(hostname)"

FIRST_INSTALL=1
DEVICE_ID=""
if [ -f "$CONFIG_PATH" ]; then
  FIRST_INSTALL=0
  EXISTING_TOKEN="$(python3 -c "import json;print(json.load(open('$CONFIG_PATH')).get('token',''))" 2>/dev/null || true)"
  DEVICE_ID="$(python3 -c "import json;print(json.load(open('$CONFIG_PATH')).get('id',''))" 2>/dev/null || true)"
  if [ "$EXISTING_TOKEN" != "$STICK_TOKEN" ]; then
    echo "Refusing: this stick's token does not match the token already set up on this Pi." >&2
    echo "This Pi is already paired with a different stick/token." >&2
    exit 1
  fi
fi

if [ -z "$DEVICE_ID" ]; then
  DEVICE_ID="$(python3 -c "import uuid;print(uuid.uuid4().hex[:12])")"
fi

echo "Installing agent to $INSTALL_PATH ..."
install -m 0755 "$STICK_AGENT" "$INSTALL_PATH"

echo "Writing $CONFIG_PATH ..."
python3 - "$CONFIG_PATH" "$STICK_SERVER" "$STICK_TOKEN" "$DEVICE_ID" "$STICK_NAME" << 'PYEOF'
import json, sys, os
path, server, token, device_id, name = sys.argv[1:6]
cfg = {"server": server, "token": token, "id": device_id, "name": name}
with open(path, "w") as f:
    json.dump(cfg, f, indent=2)
os.chmod(path, 0o600)
PYEOF

echo "Installing systemd service ..."
cat > /etc/systemd/system/findmypi.service << EOF
[Unit]
Description=2pctfindmypi agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/bin/python3 $INSTALL_PATH
Restart=always
RestartSec=5
User=root

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable findmypi.service >/dev/null 2>&1 || true

# An empty UNLOCK file next to this script lifts a lockdown immediately, without
# needing the relay to be reachable -- the stick itself is the credential.
if [ -f "$UNLOCK_FILE" ]; then
  echo "UNLOCK file present -- lifting any lockdown ..."
  echo -n "unlocked" > "$STATE_PATH"
  rm -f "$NOLOGIN_PATH"
fi

# Always (re)start so an updated agent script or config actually takes effect now,
# not just on the next reboot.
systemctl restart findmypi.service || true

# ---- write STATUS.txt back onto the stick ----
HOSTNAME_VAL="$(hostname)"
IPS="$(hostname -I 2>/dev/null || echo unknown)"
WIFI="$(iwgetid -r 2>/dev/null || echo "(not connected / no wifi adapter)")"
if systemctl is-active --quiet ssh 2>/dev/null || systemctl is-active --quiet sshd 2>/dev/null; then
  SSH_STATUS="running"
else
  SSH_STATUS="not running"
fi
AGENT_STATE="$(cat "$STATE_PATH" 2>/dev/null || echo unknown)"
AGENT_ACTIVE="$(systemctl is-active findmypi.service 2>/dev/null || echo unknown)"

{
  echo "2pctfindmypi status -- $(date -u '+%Y-%m-%d %H:%M:%S UTC')"
  echo "Hostname:     $HOSTNAME_VAL"
  echo "Device id:    $DEVICE_ID"
  echo "IP addresses: $IPS"
  echo "Wi-Fi SSID:   $WIFI"
  echo "SSH:          $SSH_STATUS"
  echo "Agent:        $AGENT_ACTIVE (lock_state=$AGENT_STATE)"
  echo "Relay server: $STICK_SERVER"
} > "$STATUS_FILE"

echo
if [ "$FIRST_INSTALL" -eq 1 ]; then
  echo "First install done."
else
  echo "Update done (existing device id and token kept)."
fi
echo "See STATUS.txt on this stick for a summary."
cat "$STATUS_FILE"
