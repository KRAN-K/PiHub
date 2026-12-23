#!/bin/bash
# pihub-fixlogin.sh
# Shows the Linux sign-in username Pi Hub needs for this Pi, and -- since you can
# sudo on this box -- can set a brand new, known password for your account without
# needing to know the old one. Then saves it straight onto this Pi's card in Pi Hub
# itself (not just a local file), so you can see it there.
set -u
HUB="${PIHUB_URL:-https://white.tail675a30.ts.net}"
USERNAME="$(whoami)"

echo
echo "Linux sign-in username: $USERNAME"
echo

read -rp "Set a fresh, known password right now so you have one for sure? (y/n) " ans
case "$ans" in
  [Yy]*) ;;
  *)
    echo "No change made. The username above is still right if Pi Hub needs it."
    exit 0
    ;;
esac

read -rsp "Type the new password (it won't show on screen): " newpass
echo
if [ -z "$newpass" ]; then
  echo "Nothing typed -- no change made."
  exit 1
fi

if ! printf '%s:%s\n' "$USERNAME" "$newpass" | sudo chpasswd; then
  echo "Linux refused that, or sudo needs a password you didn't have cached. Try again, or run this with sudo." >&2
  exit 1
fi
echo "Done. This account's sign-in password is now what you just typed."

# Keep a local copy too, in case Pi Hub can't be reached from here right now.
savedir="$HOME/pihub-login"
mkdir -p "$savedir"
savefile="$savedir/pihub-login.txt"
{
  echo "Linux username: $USERNAME"
  echo "Linux password: $newpass"
  echo "Set on: $(date)"
} > "$savefile"
chmod 600 "$savefile"
echo "Also saved a local copy at $savefile."
echo

# --- Now push it into Pi Hub itself, onto this Pi's own card ---
if ! command -v curl >/dev/null; then
  echo "curl isn't installed, so this can't reach Pi Hub automatically. Install it (sudo apt install curl) and run this again, or set the password by hand with the Password button on this card." >&2
  exit 0
fi

ip="$(tailscale ip -4 2>/dev/null | head -1)"
if [ -z "$ip" ]; then
  echo "Could not get this Pi's Tailscale address (is Tailscale connected?). Set it by hand instead: tap the Password button on this Pi's card." >&2
  exit 0
fi

echo "This is a different password from the one above -- your Pi Hub sign-in."
read -rsp "Pi Hub password: " hubpass
echo

have_jq=0
command -v jq >/dev/null && have_jq=1

login_body="{\"password\":\"$(printf '%s' "$hubpass" | sed 's/\\/\\\\/g; s/"/\\"/g')\"}"
login_resp="$(curl -fsS -X POST "$HUB/api/login" -H 'Content-Type: application/json' -d "$login_body" 2>/dev/null)"
if [ -z "$login_resp" ]; then
  echo "Could not sign in to Pi Hub -- is the URL right and reachable? ($HUB)" >&2
  echo "You can still do it by hand: tap the Password button on this Pi's card -- Username '$USERNAME', paste the password above, choose 'Save this password'." >&2
  exit 0
fi

if [ "$have_jq" = 1 ]; then
  token="$(printf '%s' "$login_resp" | jq -r '.token // empty')"
else
  token="$(printf '%s' "$login_resp" | grep -o '"token"[[:space:]]*:[[:space:]]*"[^"]*"' | sed -E 's/.*:"(.*)"/\1/')"
fi
if [ -z "$token" ]; then
  echo "Pi Hub didn't accept that password." >&2
  echo "You can still do it by hand: tap the Password button on this Pi's card -- Username '$USERNAME', paste the password above, choose 'Save this password'." >&2
  exit 0
fi

hosts_resp="$(curl -fsS "$HUB/api/hosts" -H "Authorization: Bearer $token" 2>/dev/null)"
if [ "$have_jq" = 1 ]; then
  card_json="$(printf '%s' "$hosts_resp" | jq -c --arg ip "$ip" '[.[] | select(.host == $ip)][0] // empty')"
else
  card_json=""
fi

if [ -z "$card_json" ] || [ "$card_json" = "null" ]; then
  echo "No card in Pi Hub has the address $ip, or 'jq' isn't installed to find it (sudo apt install jq would let this do it automatically next time)." >&2
  echo "You can still do it by hand: tap the Password button on this Pi's card -- Username '$USERNAME', paste the password above, choose 'Save this password'." >&2
  exit 0
fi

id="$(printf '%s' "$card_json" | jq -r '.id')"
name="$(printf '%s' "$card_json" | jq -r '.name')"
host_field="$(printf '%s' "$card_json" | jq -r '.host')"
sshport="$(printf '%s' "$card_json" | jq -r '.sshPort')"
vncport="$(printf '%s' "$card_json" | jq -r '.vncPort // empty')"
os_field="$(printf '%s' "$card_json" | jq -r '.os // "pi"')"

save_body="$(jq -n --arg id "$id" --arg name "$name" --arg host "$host_field" --arg os "$os_field" \
  --argjson sshPort "${sshport:-22}" --arg username "$USERNAME" --arg secret "$newpass" \
  '{id:$id, name:$name, host:$host, os:$os, sshPort:$sshPort, username:$username, authType:"password", secret:$secret}' 2>/dev/null)"
if [ -n "$vncport" ] && [ "$vncport" != "null" ]; then
  save_body="$(printf '%s' "$save_body" | jq --argjson vncPort "$vncport" '. + {vncPort:$vncPort}')"
fi

if curl -fsS -X POST "$HUB/api/hosts" -H "Authorization: Bearer $token" -H 'Content-Type: application/json' -d "$save_body" >/dev/null 2>&1; then
  echo "Saved onto '$name' in Pi Hub -- open the card there and you'll see it's set."
else
  echo "Could not save it into Pi Hub automatically." >&2
  echo "You can still do it by hand: tap the Password button on this Pi's card -- Username '$USERNAME', paste the password above, choose 'Save this password'." >&2
fi
