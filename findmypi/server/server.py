#!/usr/bin/env python3
"""
2pctfindmypi relay server.

A thin relay between a Raspberry Pi agent (behind NAT, polling out) and an
Android app (talking only to this server, never to the Pi directly).

    Pi agent --(POST check-in every 15s)--> Relay server <--(GET devices / POST command)-- Android app

Python stdlib only. Run with:
    FINDMYPI_TOKEN=<16+ char secret> python3 server.py [--host 0.0.0.0] [--port 8900] [--db devices.json]

Every endpoint except /health requires: Authorization: Bearer <FINDMYPI_TOKEN>
"""
import json
import os
import sys
import threading
import time
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LOCK = threading.Lock()

ALLOWED_INFO_KEYS = {
    'hostname', 'interface', 'local_ip', 'connection', 'ssid', 'bssid', 'mac',
    'public_ip', 'lat', 'lon', 'city', 'region', 'country', 'isp', 'accuracy', 'reported',
}
ALLOWED_COMMANDS = {'locate', 'lock', 'lockdown', 'unlock'}


def now() -> float:
    return time.time()


class Store:
    """Whole-file JSON store under a lock. Fine for a handful of devices."""

    def __init__(self, path: str):
        self.path = path
        self._data = {}
        self._load()

    def _load(self):
        if os.path.exists(self.path):
            try:
                with open(self.path, 'r') as f:
                    self._data = json.load(f)
            except (json.JSONDecodeError, OSError):
                self._data = {}
        else:
            self._data = {}

    def _save(self):
        tmp = self.path + '.tmp'
        with open(tmp, 'w') as f:
            json.dump(self._data, f, indent=2)
        os.replace(tmp, self.path)

    def checkin(self, device_id: str, name: str, lock_state: str, info: dict | None):
        with LOCK:
            dev = self._data.get(device_id)
            if dev is None:
                dev = {
                    'id': device_id, 'name': name or device_id, 'lock_state': lock_state or 'unlocked',
                    'last_seen': now(), 'info_at': None, 'info': {}, 'queue': [],
                }
                self._data[device_id] = dev
            dev['name'] = name or dev.get('name') or device_id
            dev['lock_state'] = lock_state or dev.get('lock_state') or 'unlocked'
            dev['last_seen'] = now()
            if info:
                clean = {k: v for k, v in info.items() if k in ALLOWED_INFO_KEYS}
                if clean:
                    dev['info'] = {**dev.get('info', {}), **clean}
                    dev['info_at'] = now()
            queue = dev.get('queue', [])
            dev['queue'] = []
            self._save()
            return queue

    def list_devices(self):
        with LOCK:
            out = []
            for dev in self._data.values():
                d = dict(dev)
                d.pop('queue', None)
                out.append(d)
            return out

    def get_device(self, device_id: str):
        with LOCK:
            dev = self._data.get(device_id)
            return dict(dev) if dev else None

    def queue_command(self, device_id: str, cmd: str):
        with LOCK:
            dev = self._data.get(device_id)
            if dev is None:
                return False
            dev.setdefault('queue', []).append({'cmd': cmd, 'at': now()})
            self._save()
            return True


def make_handler(store: Store, token: str):
    class Handler(BaseHTTPRequestHandler):
        server_version = 'findmypi-relay/1.0'

        def log_message(self, fmt, *args):
            sys.stderr.write('%s - - [%s] %s\n' % (self.address_string(), self.log_date_time_string(), fmt % args))

        def _send_json(self, code: int, obj):
            body = json.dumps(obj).encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _authed(self) -> bool:
            auth = self.headers.get('Authorization', '')
            return auth == f'Bearer {token}'

        def _read_json(self):
            length = int(self.headers.get('Content-Length', 0) or 0)
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            try:
                return json.loads(raw.decode('utf-8'))
            except (json.JSONDecodeError, UnicodeDecodeError):
                return None

        def do_GET(self):
            if self.path == '/health':
                return self._send_json(200, {'ok': True})
            if not self._authed():
                return self._send_json(401, {'error': 'unauthorized'})
            if self.path == '/api/devices':
                return self._send_json(200, store.list_devices())
            if self.path.startswith('/api/device/'):
                device_id = self.path[len('/api/device/'):]
                dev = store.get_device(device_id)
                if dev is None:
                    return self._send_json(404, {'error': 'not found'})
                return self._send_json(200, dev)
            return self._send_json(404, {'error': 'not found'})

        def do_POST(self):
            if not self._authed():
                return self._send_json(401, {'error': 'unauthorized'})

            if self.path == '/api/checkin':
                body = self._read_json()
                if body is None:
                    return self._send_json(400, {'error': 'bad json'})
                device_id = body.get('id')
                if not device_id:
                    return self._send_json(400, {'error': 'missing id'})
                queue = store.checkin(device_id, body.get('name'), body.get('lock_state'), body.get('info'))
                return self._send_json(200, {'commands': queue})

            if self.path.startswith('/api/device/') and self.path.endswith('/command'):
                device_id = self.path[len('/api/device/'):-len('/command')]
                body = self._read_json()
                if body is None:
                    return self._send_json(400, {'error': 'bad json'})
                cmd = body.get('cmd')
                if cmd not in ALLOWED_COMMANDS:
                    return self._send_json(400, {'error': 'bad command'})
                ok = store.queue_command(device_id, cmd)
                if not ok:
                    return self._send_json(404, {'error': 'not found'})
                return self._send_json(200, {'ok': True})

            return self._send_json(404, {'error': 'not found'})

    return Handler


def main():
    ap = argparse.ArgumentParser(description='2pctfindmypi relay server')
    ap.add_argument('--host', default='0.0.0.0')
    ap.add_argument('--port', type=int, default=int(os.environ.get('FINDMYPI_PORT', '8900')))
    ap.add_argument('--db', default=os.environ.get('FINDMYPI_DB', 'devices.json'))
    args = ap.parse_args()

    token = os.environ.get('FINDMYPI_TOKEN', '')
    if len(token) < 16:
        print('FINDMYPI_TOKEN must be set and be at least 16 characters long.', file=sys.stderr)
        sys.exit(1)

    store = Store(args.db)
    handler = make_handler(store, token)
    httpd = ThreadingHTTPServer((args.host, args.port), handler)
    print(f'2pctfindmypi relay listening on {args.host}:{args.port}, db={args.db}')
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
