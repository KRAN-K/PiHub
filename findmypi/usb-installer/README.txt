2pctfindmypi -- USB installer
==============================

WHAT'S ON THIS STICK
  findmypi.json                Edit this first -- your server, token, name.
  install-usb.sh                Installs or updates the agent on a Pi.
  Install Find My Pi.desktop    Double-click launcher for install-usb.sh.
  findmypi_agent.py             The agent itself, copied onto the Pi.
  setup-autorun.sh              One-time, run once per Pi (see below).
  STATUS.txt                    Written by install-usb.sh after it runs.
  UNLOCK                        Not present by default -- see "Unlocking" below.

FIRST-TIME SETUP (do this once, on any computer, before using the stick)
  1. Open findmypi.json in a text editor.
  2. Replace "CHANGE_ME" for "server" with your relay's URL,
     e.g. "https://findmypi.2pct.app" (no trailing slash needed).
  3. Replace "CHANGE_ME" for "token" with your relay's FINDMYPI_TOKEN
     (must be 16+ characters, and must match the relay exactly).
  4. Optionally replace "CHANGE_ME" for "name" with a friendly name for
     the Pi you're about to install this on (defaults to its hostname).
  install-usb.sh refuses to run while any of these are still "CHANGE_ME".

INSTALLING ON A PI
  Easiest: plug the stick in, open it in the file manager, and
  double-click "Install Find My Pi.desktop". It will ask for your
  password (it needs root) and run in a terminal window.

  From a terminal instead:
      cd /path/to/this/stick
      sudo bash install-usb.sh

  Either way, it installs the agent, starts it as a systemd service, and
  writes STATUS.txt back onto the stick so you can see what happened.

UPDATING A PI THAT ALREADY HAS THE AGENT
  Same steps as installing. The stick's token must match the token
  already configured on that Pi, or the update is refused -- this stops
  a stick with the wrong token from reconfiguring a Pi it doesn't
  belong to. A matching update keeps the Pi's existing device id, just
  refreshes the agent code and config, and restarts it.

UNLOCKING WITHOUT NETWORK ACCESS
  If a Pi is in lockdown and has no network to receive an "unlock"
  command from the relay, you can lift the lockdown with this stick
  directly:
    1. Create an empty file named exactly "UNLOCK" at the root of this
       stick (same folder as install-usb.sh).
    2. Run install-usb.sh on that Pi as usual (token must still match).
  The lockdown is lifted immediately, before the agent even needs to
  reach the relay again. Delete the UNLOCK file afterwards if you don't
  want it to fire again on a different Pi by mistake.

AUTORUN (OPTIONAL, ONE-TIME PER PI)
  To skip the double-click step entirely, run once on each Pi:
      sudo bash setup-autorun.sh
  After that, any stick labelled FINDMYPI (not just this one -- any
  stick with install-usb.sh at its root and that label) is detected
  automatically when plugged in: mounted, installed/updated, and
  unmounted, with no one needing to be logged in. Label a stick with:
      sudo fatlabel /dev/sdX1 FINDMYPI
  (replace sdX1 with the actual partition, e.g. sda1)

KEEPING THIS STICK IN SYNC
  findmypi_agent.py on this stick should be kept identical to the
  pi-agent/findmypi_agent.py in the project repo -- that's what gets
  installed when you run this stick on a Pi.
