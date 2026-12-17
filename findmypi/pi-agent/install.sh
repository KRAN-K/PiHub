#!/bin/bash
# 2pctfindmypi Pi agent installer.
#
# Usage: sudo ./install.sh SERVER_URL TOKEN [NAME]
#   SERVER_URL  e.g. https://findmypi.2pct.app  (no trailing slash needed)
#   TOKEN       the relay's FINDMYPI_TOKEN (16+ characters)
#   NAME        a friendly name for this device (default: hostname)
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this with sudo: sudo ./install.sh SERVER_URL TOKEN [NAME]" >&2
  exit 1
fi

SERVER="${1:-}"
TOKEN="${2:-}"
NAME="${3:-$(hostname)}"

if [ -z "$SERVER" ] || [ -z "$TOKEN" ]; then
  echo "Usage: sudo ./install.sh SERVER_URL TOKEN [NAME]" >&2
  exit 1
fi

if [ "${#TOKEN}" -lt 16 ]; then
  echo "TOKEN must be at least 16 characters (it must match the relay's FINDMYPI_TOKEN)." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_PATH="/usr/local/sbin/findmypi_agent.py"
CONFIG_PATH="/etc/findmypi.json"

# Keep the existing device id across reinstalls/updates if one is already configured.
DEVICE_ID=""
if [ -f "$CONFIG_PATH" ]; then
  DEVICE_ID="$(python3 -c "import json;print(json.load(open('$CONFIG_PATH')).get('id',''))" 2>/dev/null || true)"
fi
if [ -z "$DEVICE_ID" ]; then
  DEVICE_ID="$(python3 -c "import uuid;print(uuid.uuid4().hex[:12])")"
fi

echo "Installing agent to $INSTALL_PATH ..."
install -m 0755 "$SCRIPT_DIR/findmypi_agent.py" "$INSTALL_PATH"

echo "Writing $CONFIG_PATH ..."
python3 - "$CONFIG_PATH" "$SERVER" "$TOKEN" "$DEVICE_ID" "$NAME" << 'PYEOF'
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
systemctl enable --now findmypi.service

echo
echo "Done. Device id: $DEVICE_ID   Name: $NAME"
echo "Check status with: systemctl status findmypi.service"
echo "Check logs with:   journalctl -u findmypi.service -f"
