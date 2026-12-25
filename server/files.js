// Private file storage for the admin panel: documents, audio, video, pictures, anything.
// Files live in DATA_DIR/files under random ids (never under their real names) and are
// only ever served to a logged-in admin. Big files arrive in chunks so they fit under
// the reverse proxy's request-size cap.
'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, readJSON, writeJSON } = require('./store');

const FILES_DIR = path.join(DATA_DIR, 'files');
const PARTIAL_DIR = path.join(FILES_DIR, '.partial');
fs.mkdirSync(PARTIAL_DIR, { recursive: true });

const MAX_FILE = (Number(process.env.MAX_FILE_MB) || 5120) * 1024 * 1024; // 5 GB by default
const MAX_CHUNK = 12 * 1024 * 1024; // stays under the proxy's 15 MB cap
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const TYPES = {
  // documents
  pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  rtf: 'application/rtf', txt: 'text/plain', csv: 'text/csv', md: 'text/plain', epub: 'application/epub+zip',
  // audio
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac', opus: 'audio/ogg',
  // video
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', mpg: 'video/mpeg', mpeg: 'video/mpeg', '3gp': 'video/3gpp',
  // pictures
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', heic: 'image/heic', tif: 'image/tiff', tiff: 'image/tiff', svg: 'image/svg+xml',
  // archives
  zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed', gz: 'application/gzip', tar: 'application/x-tar',
};
// Shown in the browser itself; everything else is downloaded. SVG and HTML are never
// shown inline because they can run scripts.
const INLINE_OK = /^(image\/(jpeg|png|gif|webp|bmp)|audio\/|video\/|application\/pdf|text\/plain)/;

const extOf = (name) => path.extname(name).slice(1).toLowerCase();
const typeOf = (name) => TYPES[extOf(name)] || 'application/octet-stream';
function kindOf(name) {
  const t = typeOf(name);
  if (t.startsWith('audio/')) return 'audio';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('image/')) return 'image';
  if (/^(application\/(pdf|msword|rtf|epub|vnd\.(openxmlformats|ms-|oasis))|text\/)/.test(t)) return 'document';
  return 'other';
}

function cleanName(v) {
  const base = String(v == null ? '' : v).split(/[\\/]/).pop();
  const name = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/^\.+/, '').trim().slice(0, 200);
  return name || 'file';
}

const all = () => readJSON('files.json', []);
const save = (list) => writeJSON('files.json', list);
const find = (id) => ID_RE.test(String(id)) ? all().find((f) => f.id === id) : undefined;
const diskPath = (id) => path.join(FILES_DIR, id);

function describe(f) {
  return { id: f.id, name: f.name, size: f.size, kind: kindOf(f.name), type: typeOf(f.name), inline: INLINE_OK.test(typeOf(f.name)), uploadedBy: f.uploadedBy, createdAt: f.createdAt };
}
function list() {
  const files = all().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { files: files.map(describe), total: files.reduce((n, f) => n + f.size, 0), maxFileSize: MAX_FILE, chunkSize: 8 * 1024 * 1024 };
}

// One chunk of an upload. The first chunk (offset 0) starts it; the last one finishes it.
// Returns { error, status, received? } | { done: false, received } | { done: true, file }.
function addChunk({ id, name, total, offset, buf, user }) {
  if (!ID_RE.test(String(id))) return { status: 400, error: 'Bad upload id.' };
  if (!Number.isInteger(total) || total < 1) return { status: 400, error: 'That file looks empty.' };
  if (total > MAX_FILE) return { status: 413, error: `That file is too large. The limit is ${Math.round(MAX_FILE / 1048576)} MB.` };
  if (!Number.isInteger(offset) || offset < 0 || offset + buf.length > total || !buf.length) return { status: 400, error: 'Bad upload chunk.' };
  const partial = path.join(PARTIAL_DIR, id);
  if (offset === 0) {
    fs.writeFileSync(partial, buf);
  } else {
    const have = fs.existsSync(partial) ? fs.statSync(partial).size : -1;
    if (have !== offset) return { status: 409, error: 'The upload got out of step.', received: Math.max(have, 0) };
    fs.appendFileSync(partial, buf);
  }
  const received = offset + buf.length;
  if (received < total) return { done: false, received };

  const record = { id, name: cleanName(name), size: total, uploadedBy: user, createdAt: new Date().toISOString() };
  fs.renameSync(partial, diskPath(id));
  const files = all();
  files.push(record);
  save(files);
  return { done: true, file: describe(record) };
}

function rename(id, name) {
  const files = all();
  const f = ID_RE.test(String(id)) && files.find((x) => x.id === id);
  if (!f) return null;
  f.name = cleanName(name);
  save(files);
  return describe(f);
}

function remove(id) {
  const files = all();
  if (!ID_RE.test(String(id)) || !files.some((x) => x.id === id)) return false;
  fs.rmSync(diskPath(id), { force: true });
  save(files.filter((x) => x.id !== id));
  return true;
}

// Sends a stored file, with Range support so audio and video can seek.
function serve(req, res, f, wantInline) {
  const file = diskPath(f.id);
  let st;
  try { st = fs.statSync(file); } catch (e) { res.writeHead(404); return res.end('File missing'); }
  const type = typeOf(f.name);
  const inline = wantInline && INLINE_OK.test(type);
  const ascii = f.name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const headers = {
    'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type,
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
  };
  let start = 0;
  let end = st.size - 1;
  let status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), end); }
    else { start = Math.max(st.size - Number(m[2]), 0); }
    if (start > end || start >= st.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
      return res.end();
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

// Uploads nobody finished are thrown away after two days
function sweepPartials() {
  const cutoff = Date.now() - 2 * 864e5;
  for (const n of fs.readdirSync(PARTIAL_DIR)) {
    const p = path.join(PARTIAL_DIR, n);
    try { if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { force: true }); } catch (e) { /* ignore */ }
  }
}
sweepPartials();

module.exports = { list, find, addChunk, rename, remove, serve, MAX_CHUNK };
