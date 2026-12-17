#!/usr/bin/env python3
"""
2pctfindmypi Pi agent.

Runs as root via systemd. Polls the relay every 15 seconds, reports lock
state (and, periodically, location info), and carries out any queued
commands (locate, lock, lockdown, unlock).

Python stdlib only.

Config:   /etc/findmypi.json   {"server": "...", "token": "...", "id": "...", "name": "..."}  (mode 600)
State:    /var/lib/findmypi_state   one of: unlocked | locked | lockdown
"""
import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

CONFIG_PATH = '/etc/findmypi.json'
STATE_PATH = '/var/lib/findmypi_state'
NOLOGIN_PATH = '/etc/nologin'
NOLOGIN_MESSAGE = 'This device is locked down by 2pctfindmypi. Contact the owner.\n'

POLL_SECONDS = 15
FULL_INFO_SECONDS = 300
HTTP_TIMEOUT = 10
IPWHOIS_URL = 'https://ipwho.is/'
IPWHOIS_TIMEOUT = 8


def log(msg: str):
    sys.stderr.write(f'[findmypi] {msg}\n')
    sys.stderr.flush()


def load_config() -> dict:
    with open(CONFIG_PATH, 'r') as f:
        cfg = json.load(f)
    for key in ('server', 'token', 'id'):
        if not cfg.get(key):
            raise ValueError(f'/etc/findmypi.json is missing "{key}"')
    cfg.setdefault('name', cfg['id'])
    cfg['server'] = cfg['server'].rstrip('/')
    return cfg


def read_state() -> str:
    try:
        with open(STATE_PATH, 'r') as f:
            s = f.read().strip()
            if s in ('unlocked', 'locked', 'lockdown'):
                return s
    except OSError:
        pass
    return 'unlocked'


def write_state(state: str):
    os.makedirs(os.path.dirname(STATE_PATH), exist_ok=True)
    tmp = STATE_PATH + '.tmp'
    with open(tmp, 'w') as f:
        f.write(state)
    os.replace(tmp, STATE_PATH)


# ---- network info ----

def _run(cmd: list) -> str | None:
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=5)
        if out.returncode == 0:
            return out.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        pass
    return None


def default_iface_and_ip():
    """Returns (interface, local_ip) for the default route, or (None, None)."""
    out = _run(['ip', 'route', 'get', '1.1.1.1'])
    if out:
        # e.g. "1.1.1.1 via 10.0.0.1 dev eth0 src 10.0.0.23 uid 0"
        parts = out.split()
        iface = None
        ip = None
        for i, tok in enumerate(parts):
            if tok == 'dev' and i + 1 < len(parts):
                iface = parts[i + 1]
            if tok == 'src' and i + 1 < len(parts):
                ip = parts[i + 1]
        if iface or ip:
            return iface, ip
    # Fallback: ask the OS which local address would be used to reach the internet.
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(2)
        s.connect(('1.1.1.1', 80))
        ip = s.getsockname()[0]
        s.close()
        return None, ip
    except OSError:
        return None, None


def mac_for(iface: str):
    if not iface:
        return None
    try:
        with open(f'/sys/class/net/{iface}/address', 'r') as f:
            return f.read().strip() or None
    except OSError:
        return None


def wifi_ssid_bssid(iface: str):
    if not iface or not iface.startswith('wlan'):
        return None, None
    ssid = _run(['iwgetid', iface, '-r'])
    bssid_raw = _run(['iwgetid', iface, '-a'])
    bssid = None
    if bssid_raw and ':' in bssid_raw:
        # e.g. "wlan0  Access Point: AA:BB:CC:DD:EE:FF"
        bssid = bssid_raw.split()[-1]
    return (ssid or None), bssid


def public_ip_geo():
    """Best-effort public-IP geolocation via ipwho.is. Returns a dict subset of info keys."""
    try:
        req = urllib.request.Request(IPWHOIS_URL, headers={'User-Agent': 'findmypi-agent/1.0'})
        with urllib.request.urlopen(req, timeout=IPWHOIS_TIMEOUT) as resp:
            data = json.loads(resp.read().decode('utf-8'))
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, OSError) as e:
        log(f'ipwho.is lookup failed: {e}')
        return {}
    if data.get('success', True) is not False and data.get('ip'):
        conn = data.get('connection') or {}
        return {
            'public_ip': data.get('ip'),
            'lat': data.get('latitude'),
            'lon': data.get('longitude'),
            'city': data.get('city'),
            'region': data.get('region'),
            'country': data.get('country'),
            'isp': conn.get('isp'),
            'accuracy': 'city',  # IP geolocation is city-level at best.
        }
    return {}


def gather_info() -> dict:
    iface, local_ip = default_iface_and_ip()
    connection = None
    if iface:
        connection = 'wifi' if iface.startswith('wlan') else 'ethernet'
    ssid, bssid = wifi_ssid_bssid(iface) if connection == 'wifi' else (None, None)
    info = {
        'hostname': socket.gethostname(),
        'interface': iface,
        'local_ip': local_ip,
        'connection': connection,
        'ssid': ssid,
        'bssid': bssid,
        'mac': mac_for(iface),
        'reported': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
    }
    info.update(public_ip_geo())
    return {k: v for k, v in info.items() if v is not None}


# ---- lock / lockdown / unlock ----

def apply_lock_actions(state: str):
    """Called every poll. Re-asserts the current lock state so a re-login can't slip through."""
    if state in ('locked', 'lockdown'):
        if _run(['loginctl', 'lock-sessions']) is None:
            log('loginctl lock-sessions failed (not root, or no active sessions?)')
    if state == 'lockdown':
        try:
            if not os.path.exists(NOLOGIN_PATH):
                with open(NOLOGIN_PATH, 'w') as f:
                    f.write(NOLOGIN_MESSAGE)
        except OSError as e:
            log(f'could not write {NOLOGIN_PATH}: {e}')
    else:
        try:
            if os.path.exists(NOLOGIN_PATH):
                os.remove(NOLOGIN_PATH)
        except OSError as e:
            log(f'could not remove {NOLOGIN_PATH}: {e}')


def handle_command(cmd: str, state: str) -> tuple:
    """Returns (new_state, want_immediate_info)."""
    if cmd == 'locate':
        return state, True
    if cmd == 'lock':
        return 'locked', False
    if cmd == 'lockdown':
        return 'lockdown', False
    if cmd == 'unlock':
        return 'unlocked', False
    log(f'ignoring unknown command: {cmd}')
    return state, False


# ---- relay I/O ----

def checkin(cfg: dict, state: str, info: dict | None):
    body = {'id': cfg['id'], 'name': cfg.get('name', cfg['id']), 'lock_state': state}
    if info:
        body['info'] = info
    data = json.dumps(body).encode('utf-8')
    req = urllib.request.Request(
        f"{cfg['server']}/api/checkin", data=data, method='POST',
        headers={'Content-Type': 'application/json', 'Authorization': f"Bearer {cfg['token']}"},
    )
    with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:
        return json.loads(resp.read().decode('utf-8'))


def main():
    cfg = load_config()
    if os.geteuid() != 0:
        log('warning: not running as root -- lock/lockdown actions will likely fail')

    state = read_state()
    last_info_at = 0.0
    want_immediate_info = True  # always send a full report on startup

    log(f"starting, id={cfg['id']} name={cfg.get('name')} server={cfg['server']} state={state}")

    while True:
        apply_lock_actions(state)

        info = None
        now = time.time()
        if want_immediate_info or (now - last_info_at) >= FULL_INFO_SECONDS:
            info = gather_info()
            last_info_at = now
            want_immediate_info = False

        try:
            result = checkin(cfg, state, info)
        except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as e:
            log(f'check-in failed: {e}')
            time.sleep(POLL_SECONDS)
            continue

        for item in result.get('commands', []):
            cmd = item.get('cmd') if isinstance(item, dict) else item
            new_state, immediate = handle_command(cmd, state)
            if new_state != state:
                state = new_state
                write_state(state)
                apply_lock_actions(state)
            if immediate:
                want_immediate_info = True

        time.sleep(POLL_SECONDS)


if __name__ == '__main__':
    main()
