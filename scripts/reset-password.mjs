#!/usr/bin/env node
// Resets the Pi Hub sign-in password. Run this directly on the Pi (over SSH or at the
// console) if you're locked out and have no other signed-in device to use the in-app
// "Change password" button from.
//
//   cd ~/pihub/gateway   (or wherever Pi Hub is installed)
//   node ../scripts/reset-password.mjs "your new password"
//
// Then restart the service so nothing has the old password cached in memory:
//   sudo systemctl restart pihub

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const newPassword = process.argv[2];
if (!newPassword || newPassword.length < 4) {
  console.error('Usage: node reset-password.mjs "your new password"  (at least 4 characters)');
  process.exit(1);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(here, '..', 'gateway', 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

if (!fs.existsSync(CONFIG_FILE)) {
  console.error('Could not find ' + CONFIG_FILE + '. Run this from the gateway folder, or set DATA_DIR.');
  process.exit(1);
}

const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
const salt = crypto.randomBytes(16).toString('hex');
cfg.salt = salt;
cfg.passwordHash = crypto.scryptSync(newPassword, salt, 32).toString('hex');
fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });

console.log('Password changed. Restart the service now: sudo systemctl restart pihub');
