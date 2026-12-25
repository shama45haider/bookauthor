// Web server for the book site: serves the pages (with the admin's edits applied),
// the admin panel at /portal/, and a small JSON API for content, images and bookings.
'use strict';

require('./env').loadEnvFile();

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { ROOT, DATA_DIR, readJSON, writeJSON, users, checkPassword, makeSession, readSession, SESSION_DAYS } = require('./store');
const html = require('./html');
const mail = require('./mail');
const teachings = require('./teachings');
const files = require('./files');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || undefined; // 127.0.0.1 behind a reverse proxy
const TIMEZONE = process.env.TIMEZONE || 'America/New_York';
const TRUST_PROXY = /^(1|true|yes)$/i.test(process.env.TRUST_PROXY || '');
// Optional: serve the admin panel from its own hostname (for example panel.example.com).
// Leave PANEL_HOST empty to keep the panel at /portal/ on the same host as the site.
const PANEL_HOST = (process.env.PANEL_HOST || '').trim().toLowerCase();
const SITE_URL = (process.env.SITE_URL || (PANEL_HOST ? 'https://' + PANEL_HOST.replace(/^panel\./, '') : '')).trim().replace(/\/+$/, '');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const IMAGE_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', ...IMAGE_TYPES,
};
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.xml', '.txt', '.svg']);
// Never serve these from the project folder
const PRIVATE_TOP = new Set(['data', 'server', 'deploy', 'node_modules', 'package.json', 'package-lock.json', 'readme.md']);
const DEFAULT_SETTINGS = { weekdays: [true, true, true, true, true, true, false], daysAhead: 7, blockedDates: [] };

// Bootstrap the first admin from the environment
if (!users.all().length) {
  if (process.env.ADMIN_USER && process.env.ADMIN_PASSWORD) {
    users.upsert(process.env.ADMIN_USER.trim(), process.env.ADMIN_PASSWORD);
    console.log(`Created admin user "${process.env.ADMIN_USER.trim()}" from ADMIN_USER / ADMIN_PASSWORD.`);
  } else {
    console.warn('No admin users yet. Set ADMIN_USER and ADMIN_PASSWORD, or run: npm run add-admin -- <name> <password>');
  }
}

// ---------- helpers ----------
const getContent = () => Object.assign({ text: {}, alt: {}, meta: {}, links: {} }, readJSON('content.json', {}));
const getSettings = () => Object.assign({}, DEFAULT_SETTINGS, readJSON('settings.json', {}));
const getBookings = () => readJSON('bookings.json', []);

// Behind one trusted proxy, the last X-Forwarded-For entry is the one the proxy added;
// earlier entries come from the visitor and can be faked.
function clientIp(req) {
  if (TRUST_PROXY && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',').pop().trim();
  return req.socket.remoteAddress || '';
}
const hits = new Map();
function limited(bucket, ip, max, windowMs) {
  const key = bucket + '|' + ip;
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) { hits.set(key, list); return true; }
  list.push(now);
  hits.set(key, list);
  return false;
}

function cookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
const isHttps = (req) => req.socket.encrypted || (TRUST_PROXY && String(req.headers['x-forwarded-proto']).startsWith('https'));
function sessionCookie(req, value, maxAge) {
  return `sm_admin=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
}
function hostOf(req) {
  const h = (TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host || '';
  return String(h).split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
}
const onPanelHost = (req) => !PANEL_HOST || hostOf(req) === PANEL_HOST;
const currentUser = (req) => readSession(cookies(req).sm_admin);

function send(res, status, body, headers = {}) {
  res.writeHead(status, Object.assign({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'strict-origin-when-cross-origin' }, headers));
  res.end(body);
}
const json = (res, status, data, headers) => send(res, status, JSON.stringify(data), Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, headers));
const fail = (res, status, error) => json(res, status, { error });

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > limit) {
      reject(Object.assign(new Error('That file is too large.'), { status: 413 }));
      return;
    }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJSONBody(req) {
  const buf = await readBody(req, 2 * 1024 * 1024);
  try { return JSON.parse(buf.toString('utf8') || '{}'); } catch (e) { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}

// Pages are index.html at the root and one folder deep (about/, buy/, ...)
function listPages() {
  const pages = [{ path: '/', file: path.join(ROOT, 'index.html') }];
  for (const d of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith('.') || PRIVATE_TOP.has(d.name.toLowerCase()) || d.name === 'portal' || d.name === 'images') continue;
    const file = path.join(ROOT, d.name, 'index.html');
    if (fs.existsSync(file)) pages.push({ path: `/${d.name}/`, file });
  }
  return pages;
}

function listImages() {
  const out = [];
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, d.name);
      if (d.isDirectory()) walk(full);
      else if (IMAGE_TYPES[path.extname(d.name).toLowerCase()]) {
        const rel = path.relative(ROOT, full).split(path.sep).join('/');
        const override = path.join(MEDIA_DIR, rel);
        const st = fs.statSync(fs.existsSync(override) ? override : full);
        out.push({ path: rel, size: st.size, replaced: fs.existsSync(override), version: Math.round(st.mtimeMs) });
      }
    }
  };
  walk(path.join(ROOT, 'images'));
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

// Only existing site images can be replaced, and only by raster images
function safeImagePath(p) {
  const rel = String(p || '').replace(/^\/+/, '');
  if (!/^images\/[\w\-./]+$/.test(rel) || rel.includes('..')) return null;
  if (!IMAGE_TYPES[path.extname(rel).toLowerCase()]) return null;
  if (!fs.existsSync(path.join(ROOT, rel))) return null;
  return rel;
}

// ---------- booking dates ----------
function todayIn(tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function availableDates() {
  const s = getSettings();
  const blocked = new Set(s.blockedDates || []);
  const base = new Date(todayIn(TIMEZONE) + 'T12:00:00Z');
  const dates = [];
  for (let i = 1; i <= Math.min(Math.max(Number(s.daysAhead) || 7, 1), 60); i++) {
    const d = new Date(base.getTime() + i * 864e5);
    const iso = d.toISOString().slice(0, 10);
    if (s.weekdays[d.getUTCDay()] && !blocked.has(iso)) dates.push(iso);
  }
  return dates;
}

// ---------- API ----------
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);

async function api(req, res, url) {
  const route = url.pathname.replace(/^\/api/, '');
  const method = req.method;

  // ---- public ----
  if (route === '/availability' && method === 'GET') return json(res, 200, { dates: availableDates(), timezone: TIMEZONE });

  if (route === '/bookings' && method === 'POST') {
    const ip = clientIp(req);
    const b = await readJSONBody(req);
    if (b.website) return json(res, 200, { ok: true }); // honeypot: pretend it worked
    const booking = {
      date: clean(b.date, 10),
      name: clean(b.name, 120),
      email: clean(b.email, 200),
      phone: clean(b.phone, 40),
      message: clean(b.message, 2000),
    };
    if (!availableDates().includes(booking.date)) return fail(res, 400, 'Please choose one of the available dates.');
    if (booking.name.length < 2) return fail(res, 400, 'Please enter your name.');
    if (!EMAIL_RE.test(booking.email)) return fail(res, 400, 'Please enter a valid email address.');
    if (booking.phone.replace(/\D/g, '').length < 7) return fail(res, 400, 'Please enter a valid phone number.');
    if (limited('book', ip, 5, 36e5)) return fail(res, 429, 'Too many requests. Please try again later or email us directly.');
    const record = Object.assign({ id: crypto.randomUUID(), createdAt: new Date().toISOString(), status: 'new', notes: '' }, booking);
    const list = getBookings();
    list.push(record);
    writeJSON('bookings.json', list);
    mail.bookingReceived(record).catch((e) => console.error('Booking email failed:', e.message));
    return json(res, 201, { ok: true });
  }

  // With a separate panel hostname, logging in and everything below only work there
  if (!onPanelHost(req)) return fail(res, 404, 'Not found');

  if (route === '/login' && method === 'POST') {
    const ip = clientIp(req);
    if (limited('login', ip, 10, 15 * 6e4)) return fail(res, 429, 'Too many attempts. Try again in 15 minutes.');
    const b = await readJSONBody(req);
    const user = users.find(b.username);
    if (!user || !checkPassword(b.password, user.password)) return fail(res, 401, 'Wrong username or password.');
    return json(res, 200, { username: user.username }, { 'Set-Cookie': sessionCookie(req, makeSession(user), SESSION_DAYS * 86400) });
  }
  if (route === '/logout' && method === 'POST') return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });

  // ---- admin only ----
  const user = currentUser(req);
  if (!user) return fail(res, 401, 'Please log in.');
  if (method !== 'GET' && req.headers['x-cms'] !== '1') return fail(res, 403, 'Missing X-CMS header.');

  if (route === '/session' && method === 'GET') return json(res, 200, { username: user.username, mail: mail.configured(), site: SITE_URL });

  if (route === '/pages' && method === 'GET') {
    const content = getContent();
    return json(res, 200, listPages().map((p) => html.pageInfo(p.file, p.path, content)));
  }

  if (route === '/content' && method === 'GET') return json(res, 200, getContent());
  if (route === '/content' && method === 'POST') {
    const b = await readJSONBody(req);
    const content = getContent();
    writeJSON(`history/content-${new Date().toISOString().replace(/[:.]/g, '-')}-${user.username.replace(/\W/g, '')}.json`, content);
    for (const [k, v] of Object.entries(b.text || {})) {
      if (!/^[a-f0-9]{12}$/.test(k)) continue;
      if (v == null) delete content.text[k]; else content.text[k] = html.sanitize(v);
    }
    for (const [k, v] of Object.entries(b.alt || {})) {
      if (!/^[a-f0-9]{12}$/.test(k)) continue;
      if (v == null) delete content.alt[k]; else content.alt[k] = clean(v, 500);
    }
    for (const [page, m] of Object.entries(b.meta || {})) {
      if (!listPages().some((p) => p.path === page) || !m) continue;
      const cur = content.meta[page] || {};
      for (const f of ['title', 'description']) {
        if (!(f in m)) continue;
        if (m[f] == null) delete cur[f]; else cur[f] = clean(m[f], f === 'title' ? 200 : 400);
      }
      if (Object.keys(cur).length) content.meta[page] = cur; else delete content.meta[page];
    }
    for (const [from, to] of Object.entries(b.links || {})) {
      if (to == null || to === from) delete content.links[from];
      else if (/^(https?:\/\/|mailto:|tel:)/i.test(String(to).trim())) content.links[from] = clean(to, 2000);
      else return fail(res, 400, 'Links must start with https://, mailto: or tel:');
    }
    writeJSON('content.json', content);
    return json(res, 200, content);
  }

  if (route === '/links' && method === 'GET') {
    const content = getContent();
    const map = new Map();
    for (const p of listPages()) {
      for (const href of html.pageInfo(p.file, p.path, content).links) {
        const e = map.get(href) || { href, count: 0, pages: new Set() };
        e.count++;
        e.pages.add(p.path);
        map.set(href, e);
      }
    }
    return json(res, 200, [...map.values()].map((e) => ({ href: e.href, count: e.count, pages: [...e.pages], current: content.links[e.href] || e.href })));
  }

  if (route === '/media' && method === 'GET') return json(res, 200, listImages());
  if (route === '/media' && (method === 'POST' || method === 'DELETE')) {
    const rel = safeImagePath(url.searchParams.get('path'));
    if (!rel) return fail(res, 400, 'Unknown image.');
    const target = path.join(MEDIA_DIR, rel);
    if (method === 'DELETE') {
      fs.rmSync(target, { force: true });
      return json(res, 200, { ok: true });
    }
    const type = String(req.headers['content-type'] || '').split(';')[0];
    if (!Object.values(IMAGE_TYPES).includes(type)) return fail(res, 400, 'Please upload a JPG, PNG, WebP or GIF image.');
    const buf = await readBody(req, 12 * 1024 * 1024); // stays under the proxy's 15 MB cap
    if (buf.length < 100) return fail(res, 400, 'That file looks empty.');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target + '.tmp', buf);
    fs.renameSync(target + '.tmp', target);
    return json(res, 200, { ok: true, path: rel, size: buf.length });
  }

  if (route === '/settings' && method === 'GET') return json(res, 200, Object.assign(getSettings(), { timezone: TIMEZONE, mail: mail.configured() }));
  if (route === '/settings' && method === 'POST') {
    const b = await readJSONBody(req);
    const s = getSettings();
    if (Array.isArray(b.weekdays) && b.weekdays.length === 7) s.weekdays = b.weekdays.map(Boolean);
    if (b.daysAhead != null) s.daysAhead = Math.min(Math.max(parseInt(b.daysAhead, 10) || 7, 1), 60);
    if (Array.isArray(b.blockedDates)) s.blockedDates = b.blockedDates.map(String).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    writeJSON('settings.json', s);
    return json(res, 200, s);
  }

  if (route === '/bookings' && method === 'GET') return json(res, 200, getBookings());
  if (route === '/bookings.csv' && method === 'GET') {
    const cols = ['date', 'name', 'email', 'phone', 'message', 'status', 'notes', 'createdAt'];
    const q = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const rows = getBookings().sort((a, b) => a.date.localeCompare(b.date)).map((b) => cols.map((c) => q(b[c])).join(','));
    return send(res, 200, '﻿' + [cols.join(','), ...rows].join('\r\n'), {
      'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="appointments.csv"', 'Cache-Control': 'no-store',
    });
  }
  const bm = route.match(/^\/bookings\/([\w-]+)$/);
  if (bm && (method === 'PATCH' || method === 'DELETE')) {
    const list = getBookings();
    const i = list.findIndex((b) => b.id === bm[1]);
    if (i < 0) return fail(res, 404, 'Appointment not found.');
    if (method === 'DELETE') list.splice(i, 1);
    else {
      const b = await readJSONBody(req);
      if (['new', 'contacted', 'confirmed', 'done', 'cancelled'].includes(b.status)) list[i].status = b.status;
      if (b.notes != null) list[i].notes = clean(b.notes, 2000);
    }
    writeJSON('bookings.json', list);
    return json(res, 200, method === 'DELETE' ? { ok: true } : list[i]);
  }

  if (route === '/teachings' && method === 'GET') return json(res, 200, teachings.all());
  if (route === '/teachings' && method === 'POST') {
    const r = teachings.create(await readJSONBody(req));
    return r.error ? fail(res, 400, r.error) : json(res, 201, r.value);
  }
  const tm = route.match(/^\/teachings\/([\w-]+)$/);
  if (tm && method === 'PATCH') {
    const r = teachings.update(tm[1], await readJSONBody(req));
    return r.error ? fail(res, r.status || 400, r.error) : json(res, 200, r.value);
  }
  if (tm && method === 'DELETE') return teachings.remove(tm[1]) ? json(res, 200, { ok: true }) : fail(res, 404, 'That teaching was not found.');

  // ---- private file storage ----
  if (route === '/files' && method === 'GET') return json(res, 200, files.list());
  if (route === '/files/upload' && method === 'POST') {
    const q = url.searchParams;
    const buf = await readBody(req, files.MAX_CHUNK);
    const r = files.addChunk({ id: q.get('id'), name: q.get('name'), total: Number(q.get('total')), offset: Number(q.get('offset')), buf, user: user.username });
    if (r.error) return json(res, r.status, { error: r.error, received: r.received });
    return json(res, r.done ? 201 : 200, r);
  }
  const fm = route.match(/^\/files\/([0-9a-f-]{36})(?:\/(download|view))?$/);
  if (fm && (method === 'GET' || method === 'HEAD') && fm[2]) {
    const f = files.find(fm[1]);
    return f ? files.serve(req, res, f, fm[2] === 'view') : fail(res, 404, 'That file was not found.');
  }
  if (fm && !fm[2] && method === 'PATCH') {
    const b = await readJSONBody(req);
    if (!clean(b.name, 200)) return fail(res, 400, 'Please type a name.');
    const f = files.rename(fm[1], b.name);
    return f ? json(res, 200, f) : fail(res, 404, 'That file was not found.');
  }
  if (fm && !fm[2] && method === 'DELETE') return files.remove(fm[1]) ? json(res, 200, { ok: true }) : fail(res, 404, 'That file was not found.');

  if (route === '/users' && method === 'GET') return json(res, 200, users.all().map((u) => ({ username: u.username, createdAt: u.createdAt })));
  if (route === '/users' && method === 'POST') {
    const b = await readJSONBody(req);
    const name = clean(b.username, 40);
    if (!/^[\w.@-]{2,40}$/.test(name)) return fail(res, 400, 'Usernames can use letters, numbers, dots, dashes and @.');
    if (String(b.password || '').length < 8) return fail(res, 400, 'Passwords need at least 8 characters.');
    if (users.find(name)) return fail(res, 400, 'That username is taken.');
    users.upsert(name, b.password);
    return json(res, 201, { ok: true });
  }
  const um = route.match(/^\/users\/([\w.@-]+)$/);
  if (um && method === 'DELETE') {
    if (um[1].toLowerCase() === user.username.toLowerCase()) return fail(res, 400, "You can't remove yourself.");
    users.save(users.all().filter((u) => u.username.toLowerCase() !== um[1].toLowerCase()));
    return json(res, 200, { ok: true });
  }
  if (route === '/password' && method === 'POST') {
    const b = await readJSONBody(req);
    if (!checkPassword(b.current, user.password)) return fail(res, 400, 'Your current password is wrong.');
    if (String(b.next || '').length < 8) return fail(res, 400, 'Passwords need at least 8 characters.');
    users.upsert(user.username, b.next);
    return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, makeSession(users.find(user.username)), SESSION_DAYS * 86400) });
  }

  return fail(res, 404, 'Not found');
}

// ---------- static files and pages ----------
function serveFile(req, res, file, ext, extraHeaders = {}) {
  const st = fs.statSync(file);
  const etag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
  const headers = Object.assign({ 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: etag }, extraHeaders);
  if (req.headers['if-none-match'] === etag) return send(res, 304, null, headers);
  const body = fs.readFileSync(file);
  return sendMaybeGzip(req, res, body, ext, headers);
}
function sendMaybeGzip(req, res, body, ext, headers) {
  if (COMPRESSIBLE.has(ext) && body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
    body = zlib.gzipSync(body);
  }
  return send(res, 200, req.method === 'HEAD' ? null : body, headers);
}

function serveStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch (e) { return send(res, 400, 'Bad request'); }
  const parts = rel.split('/').filter(Boolean);
  if (PANEL_HOST) {
    if (onPanelHost(req)) {
      // The editor shows site pages in a frame (?cms-edit=1), so only a plain / goes to the panel
      if (url.pathname === '/' && !url.searchParams.has('cms-edit')) return send(res, 302, null, { Location: '/portal/' });
      if (url.pathname === '/robots.txt') return send(res, 200, 'User-agent: *\nDisallow: /\n', { 'Content-Type': 'text/plain; charset=utf-8' });
    } else if (parts[0] && /^(portal|admin)$/i.test(parts[0])) {
      return send(res, 302, null, { Location: (isHttps(req) ? 'https' : 'http') + '://' + PANEL_HOST + '/portal/' });
    }
  }
  // The admin panel used to live at /admin/
  if (parts[0] && parts[0].toLowerCase() === 'admin') return send(res, 301, null, { Location: '/portal/' + parts.slice(1).join('/') + (rel.endsWith('/') && parts.length > 1 ? '/' : '') + url.search });
  if (parts.some((p) => p.startsWith('.') || p.includes('\\')) || (parts[0] && PRIVATE_TOP.has(parts[0].toLowerCase()))) return notFound(res);
  let file = path.join(ROOT, ...parts);
  if (!file.startsWith(ROOT)) return notFound(res);

  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    if (!rel.endsWith('/')) return send(res, 301, null, { Location: rel + '/' + url.search });
    file = path.join(file, 'index.html');
  }
  const ext = path.extname(file).toLowerCase();

  // Replaced images live in DATA_DIR/media and win over the originals
  if (parts[0] === 'images' && IMAGE_TYPES[ext] && url.searchParams.get('original') !== '1') {
    const override = path.join(MEDIA_DIR, ...parts);
    if (override.startsWith(MEDIA_DIR) && fs.existsSync(override)) return serveFile(req, res, override, ext);
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return notFound(res);

  // Site pages get the saved edits applied; the admin's own files are served as-is
  if (ext === '.html' && parts[0] !== 'portal') {
    const pagePath = '/' + path.relative(ROOT, file).split(path.sep).join('/').replace(/index\.html$/, '');
    const edit = url.searchParams.get('cms-edit') === '1' && currentUser(req);
    let page = html.render(file, pagePath, getContent(), { edit: !!edit });
    if (pagePath === '/teachings/') page = teachings.fillPage(page);
    if (pagePath === '/') page = teachings.fillHome(page, '');
    const body = Buffer.from(page);
    return sendMaybeGzip(req, res, body, ext, { 'Content-Type': MIME[ext], 'Cache-Control': edit ? 'no-store' : 'no-cache' });
  }
  // On its own hostname the panel's links back to the site point at the real site
  if (PANEL_HOST && ext === '.html' && parts[0] === 'portal') {
    const page = fs.readFileSync(file, 'utf8').split('href="../').join('href="' + SITE_URL + '/');
    return sendMaybeGzip(req, res, Buffer.from(page), ext, { 'Content-Type': MIME[ext], 'Cache-Control': 'no-cache' });
  }
  return serveFile(req, res, file, ext);
}

function notFound(res) {
  send(res, 404, '<!doctype html><meta charset="utf-8"><title>Page not found</title><body style="font-family:Georgia,serif;text-align:center;padding:80px 16px;background:#f4ecd9;color:#2b2620"><h1>Page not found</h1><p><a href="/" style="color:#23469a">Go to the home page</a></p></body>', { 'Content-Type': 'text/html; charset=utf-8' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (PANEL_HOST && onPanelHost(req)) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return serveStatic(req, res, url);
  } catch (e) {
    if (!e.status) console.error(e);
    if (!res.headersSent) fail(res, e.status || 500, e.status ? e.message : 'Something went wrong on the server.');
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Site running at http://${HOST || 'localhost'}:${PORT}  (admin: ${PANEL_HOST ? 'https://' + PANEL_HOST + '/portal/' : '/portal/'})`);
  console.log(`Data folder: ${DATA_DIR}`);
});
