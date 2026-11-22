// JSON files in DATA_DIR, written atomically, plus admin users and signed sessions.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
fs.mkdirSync(path.join(DATA_DIR, 'media'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'history'), { recursive: true });

function readJSON(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
  } catch (e) {
    return typeof fallback === 'function' ? fallback() : fallback;
  }
}
function writeJSON(name, value) {
  const file = path.join(DATA_DIR, name);
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

// ---- Passwords and users ----
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function checkPassword(password, stored) {
  const [kind, salt, hash] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const test = crypto.scryptSync(String(password), salt, 64);
  const want = Buffer.from(hash, 'hex');
  return want.length === test.length && crypto.timingSafeEqual(want, test);
}
const users = {
  all: () => readJSON('users.json', []),
  save: (list) => writeJSON('users.json', list),
  find: (name) => users.all().find((u) => u.username.toLowerCase() === String(name || '').toLowerCase()),
  upsert(username, password) {
    const list = users.all();
    const existing = list.find((u) => u.username.toLowerCase() === username.toLowerCase());
    if (existing) existing.password = hashPassword(password);
    else list.push({ username, password: hashPassword(password), createdAt: new Date().toISOString() });
    users.save(list);
  },
};

// ---- Sessions: stateless, HMAC-signed, invalidated when the password changes ----
function getSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const file = path.join(DATA_DIR, 'secret');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch (e) {
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, s);
    return s;
  }
}
const SECRET = getSecret();
const SESSION_DAYS = 14;
const sign = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');

function makeSession(user) {
  const body = Buffer.from(JSON.stringify({
    u: user.username,
    v: user.password.slice(-12),
    exp: Date.now() + SESSION_DAYS * 864e5,
  })).toString('base64url');
  return body + '.' + sign(body);
}
function readSession(token) {
  if (!token || token.indexOf('.') < 0) return null;
  const [body, sig] = token.split('.');
  const want = sign(body);
  if (!sig || sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (data.exp < Date.now()) return null;
    const user = users.find(data.u);
    if (!user || user.password.slice(-12) !== data.v) return null;
    return user;
  } catch (e) {
    return null;
  }
}

module.exports = { ROOT, DATA_DIR, readJSON, writeJSON, users, checkPassword, makeSession, readSession, SESSION_DAYS };
