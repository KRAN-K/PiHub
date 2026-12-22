#!/usr/bin/env bash
# Pi Hub device installer for Raspberry Pi OS.
#   curl -fsSL https://raw.githubusercontent.com/KRAN-K/PiHub/main/install/pihub-pi.sh | bash
# Joins Tailscale, turns on SSH + desktop sharing (VNC), adds a "Pi Hub" shortcut,
# and adds this Pi to your Pi Hub automatically. Safe to run again.
set -u
HUB="${PIHUB_URL:-https://white.tail675a30.ts.net}"
say() { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }

if [ "$(id -u)" -eq 0 ] && [ -z "${SUDO_USER:-}" ]; then
  echo "Run this as your normal user (not root). It uses sudo when needed."; exit 1
fi
USER_NAME="${SUDO_USER:-$USER}"

say "1/5 Tailscale"
if ! command -v tailscale >/dev/null 2>&1; then
  curl -fsSL https://tailscale.com/install.sh | sh || { echo "Tailscale install failed"; exit 1; }
fi
if ! tailscale ip -4 >/dev/null 2>&1; then
  if [ -n "${TS_AUTHKEY:-}" ]; then
    echo "Joining your Tailscale network automatically..."
    sudo tailscale up --auth-key="$TS_AUTHKEY" || { echo "Tailscale rejected the key (expired or already used?). Make a new key in Tailscale and try again."; exit 1; }
  else
    echo "Open the link below on any device and sign in with your Tailscale account."
    sudo tailscale up || { echo "Tailscale sign-in did not finish. Run this script again."; exit 1; }
  fi
fi
TS_IP="$(tailscale ip -4 | head -n1)"
echo "Tailscale address: $TS_IP"

say "2/5 SSH"
sudo systemctl enable --now ssh >/dev/null 2>&1 || sudo systemctl enable --now sshd >/dev/null 2>&1 || true

say "3/5 Desktop sharing (VNC)"
if command -v raspi-config >/dev/null 2>&1; then
  sudo raspi-config nonint do_vnc 0 >/dev/null 2>&1 || true
fi
if ! systemctl is-active --quiet wayvnc 2>/dev/null && ! ss -ltn 2>/dev/null | grep -q ':5900 '; then
  echo "VNC is not listening yet. If this Pi has no desktop (Lite), Desktop will not work; Terminal and Files still will."
fi

say "4/5 Pi Hub shortcut"
APPS="$HOME/.local/share/applications"; mkdir -p "$APPS"
# Pi Hub is an installable app (manifest + service worker), so launch it in its own
# app window (no tabs, no address bar) instead of a plain browser tab, on whichever
# Chromium-based browser is available; Firefox has no stable app-mode flag, so it
# at least gets its own window instead of reusing an existing one.
if command -v chromium-browser >/dev/null 2>&1; then EXEC="chromium-browser --app=$HUB/"
elif command -v chromium >/dev/null 2>&1; then EXEC="chromium --app=$HUB/"
elif command -v firefox >/dev/null 2>&1; then EXEC="firefox --new-window $HUB/"
else EXEC="xdg-open $HUB/"
fi
ICONDIR="$HOME/.local/share/icons/hicolor/scalable/apps"; mkdir -p "$ICONDIR"
ICON_LINE=""
if curl -fsSL -o "$ICONDIR/pihub.svg" "$HUB/icon.svg" 2>/dev/null; then ICON_LINE="Icon=$ICONDIR/pihub.svg"; fi
cat > "$APPS/pihub.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=Pi Hub
Comment=Open Pi Hub
Exec=$EXEC
$ICON_LINE
Terminal=false
Categories=Network;
DESK
[ -d "$HOME/Desktop" ] && cp "$APPS/pihub.desktop" "$HOME/Desktop/" && chmod +x "$HOME/Desktop/pihub.desktop" 2>/dev/null || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q "$HOME/.local/share/icons/hicolor" 2>/dev/null || true

say "5/5 Adding this Pi to Pi Hub"
NAME="$(hostname)"
JSON=$(printf '{"name":"%s","host":"%s","username":"%s","sshPort":22,"vncPort":5900,"os":"pi"}' "$NAME" "$TS_IP" "$USER_NAME")
RESP="$(curl -fsS -m 20 -H 'Content-Type: application/json' -d "$JSON" "$HUB/api/enroll" 2>&1)" \
  && echo "Added: $RESP" \
  || { echo "Could not reach Pi Hub at $HUB ($RESP)"; echo "Check this Pi is on Tailscale, then run the script again."; exit 1; }

echo
echo "Done. Open Pi Hub, find \"$NAME\", tap Edit and save the password to see its status."
