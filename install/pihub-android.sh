#!/data/data/com.termux/files/usr/bin/bash
# Pi Hub device installer for Android (KonstaKANG LineageOS builds on a Raspberry Pi), run inside Termux.
#   curl -fsSL https://raw.githubusercontent.com/KRAN-K/PiHub/main/install/pihub-android.sh | bash
# Needs the Tailscale Android app installed and signed in (Play Store or tailscale.com/download/android).
# Gives Pi Hub a Terminal and Files (SFTP) on this device and adds it automatically. Safe to run again.
set -u
HUB="${PIHUB_URL:-https://white.tail675a30.ts.net}"
say() { printf '\n== %s ==\n' "$*"; }

say "1/4 Packages"
# </dev/null stops the package tool from swallowing this script when it is piped into bash
pkg update -y </dev/null >/dev/null 2>&1
pkg install -y openssh curl iproute2 termux-services </dev/null >/dev/null 2>&1 || pkg install -y openssh curl </dev/null
command -v sshd >/dev/null 2>&1 || { echo "Could not install SSH. Run: termux-change-repo   (pick any mirror), then run this again."; exit 1; }

say "2/4 Password for SSH"
echo "Choose a password for this device (you will save the same one in Pi Hub)."
passwd </dev/tty

say "3/4 Start SSH (port 8022)"
pkill sshd 2>/dev/null; sshd
mkdir -p "$HOME/.termux/boot"
printf '#!/data/data/com.termux/files/usr/bin/sh\ntermux-wake-lock\nsshd\n' > "$HOME/.termux/boot/pihub-sshd"
chmod +x "$HOME/.termux/boot/pihub-sshd"
echo "For SSH to restart after a reboot, install the 'Termux:Boot' app and open it once."

# A "Fix SSH" home-screen shortcut, for when SSH stops answering later and someone is standing
# at the device. Does nothing on its own -- it only appears once the free "Termux:Widget" app is
# installed and a widget is added to the home screen picking "pihub-fix-ssh".
mkdir -p "$HOME/.shortcuts"
curl -fsSL -o "$HOME/.shortcuts/pihub-fix-ssh" https://raw.githubusercontent.com/KRAN-K/PiHub/main/install/pihub-fix-ssh-widget.sh 2>/dev/null \
  && chmod +x "$HOME/.shortcuts/pihub-fix-ssh" \
  && echo "Added a 'Fix SSH' shortcut script too -- install the 'Termux:Widget' app and add it to the home screen to use it with one tap." \
  || echo "(Could not fetch the Fix SSH shortcut script -- not critical, everything else above still worked.)"

say "4/4 Adding this device to Pi Hub"
TS_IP="$(ip -4 addr show 2>/dev/null | grep -o '100\.[0-9]*\.[0-9]*\.[0-9]*' | head -n1)"
if [ -z "$TS_IP" ]; then
  echo "Could not detect the Tailscale address. Open the Tailscale app, copy this device's 100.x.x.x address."
  printf 'Type it here: '; read -r TS_IP < /dev/tty
fi
NAME="$(getprop ro.product.model 2>/dev/null | tr ' ' '-')"; [ -n "$NAME" ] || NAME="android"
USER_NAME="$(whoami)"
JSON=$(printf '{"name":"%s","host":"%s","username":"%s","sshPort":8022,"vncPort":0,"os":"android"}' "$NAME" "$TS_IP" "$USER_NAME")
RESP="$(curl -fsS -m 20 -H 'Content-Type: application/json' -d "$JSON" "$HUB/api/enroll" 2>&1)" \
  && echo "Added: $RESP" \
  || { echo "Could not reach Pi Hub at $HUB ($RESP). Check the Tailscale app is connected, then run again."; exit 1; }
echo
echo "Done. In Pi Hub tap Edit on \"$NAME\" and save the password you just set."
