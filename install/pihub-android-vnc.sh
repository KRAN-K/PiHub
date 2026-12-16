#!/data/data/com.termux/files/usr/bin/bash
# Pi Hub: screen sharing (droidVNC-NG) for a ROOTED Android Pi. Run it in Termux.
#   ~/pihub-vnc start    start sharing, on Tailscale only (asks for the screen-sharing password)
#   ~/pihub-vnc stop     stop sharing (disconnects every viewer)
#   ~/pihub-vnc status   is sharing up?
#   ~/pihub-vnc boot     make SSH + sharing come back by themselves after a restart (needs Termux:Boot)
# Get it with:
#   curl -fsSL https://raw.githubusercontent.com/KRAN-K/PiHub/main/install/pihub-android-vnc.sh -o ~/pihub-vnc && chmod +x ~/pihub-vnc
set -u
PKG=net.christianbeier.droidvnc_ng
PORT=5900
PASSFILE="$HOME/.pihub-vnc-pass"
CMD="${1:-}"; MODE="${2:-}"

su -c id >/dev/null 2>&1 || { echo "This needs root (su). Run it on a rooted box."; exit 1; }

key() { su -c "grep -ho 'name=\"defaults_access_key\">[^<]*' /data/data/$PKG/shared_prefs/*.xml" 2>/dev/null | sed 's/.*>//' | head -1; }
# the Tailscale address (100.64-127.x) and the network interface that holds it
tsline() { su -c "ip -o -4 addr show" 2>/dev/null | awk '$4 ~ /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./ {split($4,a,"/"); print $2, a[1]; exit}'; }
up() { (echo > "/dev/tcp/$1/$PORT") 2>/dev/null; }

wait_tailscale() {
  local n=0 line
  while [ "$n" -lt "${1:-1}" ]; do
    line=$(tsline); [ -n "$line" ] && { echo "$line"; return 0; }
    n=$((n+1)); sleep 2
  done
  return 1
}

start() {
  local tries=1; [ "$MODE" = "--auto" ] && tries=60
  local line IF IP K VP
  line=$(wait_tailscale "$tries") || { echo "Tailscale isn't connected on this box, so I won't start sharing. (It would otherwise listen on every network.)"; exit 1; }
  IF=${line% *}; IP=${line#* }
  if [ -f "$PASSFILE" ]; then VP=$(cat "$PASSFILE")
  elif [ "$MODE" = "--auto" ]; then echo "No saved password; run: ~/pihub-vnc boot"; exit 1
  else read -r -s -p "Screen-sharing password (letters and numbers): " VP; echo
  fi
  case "$VP" in ''|*[!A-Za-z0-9]*) echo "Use letters and numbers only (and not empty)."; exit 1;; esac
  K=$(key); [ ${#K} -ge 8 ] || { echo "Can't read droidVNC-NG's access key. Open the app once, then try again."; exit 1; }
  # root lets us grant droidVNC-NG everything it asks for, so nothing waits on a popup:
  # screen recording (stays in fast mode), draw-over-apps (start on boot), notifications, and the Input accessibility service (keyboard and mouse control)
  su -c "cmd appops set $PKG PROJECT_MEDIA allow; cmd appops set $PKG SYSTEM_ALERT_WINDOW allow; pm grant $PKG android.permission.POST_NOTIFICATIONS" >/dev/null 2>&1
  local S="$PKG/$PKG.InputService" C
  C=$(su -c "settings get secure enabled_accessibility_services" 2>/dev/null)
  case "$C" in
    *"$S"*) ;;
    ""|null) su -c "settings put secure enabled_accessibility_services $S" >/dev/null 2>&1 ;;
    *) su -c "settings put secure enabled_accessibility_services $C:$S" >/dev/null 2>&1 ;;
  esac
  su -c "settings put secure accessibility_enabled 1" >/dev/null 2>&1
  # open the app's own screen for a moment first: that is what lets it get fast screen-capture
  # mode silently (using the permission already granted above), instead of the slow fallback mode
  # that shows the "Slow fallback screen capture" popup - this way neither of us has to tap it
  su -c "am start -n $PKG/.MainActivity" >/dev/null 2>&1
  sleep 2
  su -c "am start-foreground-service -n $PKG/.MainService -a $PKG.ACTION_START --es $PKG.EXTRA_ACCESS_KEY $K --ei $PKG.EXTRA_PORT $PORT --es $PKG.EXTRA_PASSWORD $VP --es $PKG.EXTRA_INTERFACE $IF" >/dev/null 2>&1
  sleep 1
  su -c "input keyevent 3" >/dev/null 2>&1
  sleep 4
  if up "$IP"; then echo "SHARING IS ON, only on Tailscale ($IP:$PORT)"; else echo "SHARING IS OFF - it didn't start. Is the box unlocked? (droidVNC may be waiting on a permission.)"; exit 1; fi
}

case "$CMD" in
  start) start ;;
  stop)
    K=$(key)
    su -c "am start-foreground-service -n $PKG/.MainService -a $PKG.ACTION_STOP --es $PKG.EXTRA_ACCESS_KEY $K" >/dev/null 2>&1
    sleep 2; su -c "am force-stop $PKG" >/dev/null 2>&1
    echo "Sharing stopped." ;;
  status)
    line=$(tsline)
    if [ -n "$line" ] && up "${line#* }"; then echo "SHARING IS ON (${line#* }:$PORT)"; else echo "SHARING IS OFF"; fi ;;
  boot)
    [ -f "$HOME/pihub-vnc" ] || { echo "Save this script as ~/pihub-vnc first (see the top of the file)."; exit 1; }
    # stop Android from killing Termux and droidVNC-NG in the background, so a working connection
    # does not just die on its own hours or days later (needs root)
    su -c "dumpsys deviceidle whitelist +com.termux; dumpsys deviceidle whitelist +net.christianbeier.droidvnc_ng" >/dev/null 2>&1       && echo "Battery optimization turned off for Termux and screen sharing (survives reboots)."       || echo "Could not touch battery settings (no root?) - Termux may still get killed in the background sometimes."
    read -r -p "Save the screen-sharing password on this box so sharing can restart by itself? (y/n) " A
    if [ "$A" = "y" ]; then
      read -r -s -p "Screen-sharing password (letters and numbers): " VP; echo
      case "$VP" in ''|*[!A-Za-z0-9]*) echo "Use letters and numbers only."; exit 1;; esac
      ( umask 077; printf '%s' "$VP" > "$PASSFILE" )
      echo "Saved in $PASSFILE (private to Termux)."
    fi
    mkdir -p "$HOME/.termux/boot"
    cat > "$HOME/.termux/boot/pihub.sh" <<'EOF'
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
sshd
[ -f "$HOME/.pihub-vnc-pass" ] && "$HOME/pihub-vnc" start --auto >"$HOME/pihub-boot.log" 2>&1
EOF
    chmod +x "$HOME/.termux/boot/pihub.sh"
    echo "Boot script ready. Install Termux:Boot from F-Droid and open it once."
    echo "Note: Android only starts apps after a restart once any screen PIN is entered." ;;
  *) sed -n 2,6p "$0" ;;
esac
