#!/data/data/com.termux/files/usr/bin/bash
# Pi Hub "Fix SSH" home-screen shortcut, for the Termux:Widget app.
# Installed automatically by pihub-android.sh. To add it to a home screen: install the free
# "Termux:Widget" app (same source as Termux itself -- F-Droid, or the same place Termux came
# from), then add a Termux:Widget widget to the home screen and pick "pihub-fix-ssh" from the list.
# One tap after that restarts SSH and puts the autostart script back, no typing needed.
set -u
echo "Restarting SSH..."
pkill sshd 2>/dev/null
sshd
sleep 1
mkdir -p "$HOME/.termux/boot"
printf '#!/data/data/com.termux/files/usr/bin/sh\ntermux-wake-lock\nsshd\n' > "$HOME/.termux/boot/pihub-sshd"
chmod +x "$HOME/.termux/boot/pihub-sshd"
if pgrep -x sshd >/dev/null 2>&1; then
  MSG="Pi Hub: SSH is running"
else
  MSG="Pi Hub: SSH still isn't running -- open Termux and check for errors"
fi
echo "$MSG"
command -v termux-toast >/dev/null 2>&1 && termux-toast "$MSG"
