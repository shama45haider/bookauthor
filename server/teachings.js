// Teachings: videos, audio classes and articles the owner adds in the admin panel.
// Stored in DATA_DIR/teachings.json and rendered into the Teachings page and the
// home page box on every request, so new items show up as soon as they are saved.
// Until the first save, the starter list in server/seed/teachings.json is used.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readJSON, writeJSON } = require('./store');

const TYPES = ['video', 'audio', 'article'];
const SEED = path.join(__dirname, 'seed', 'teachings.json');
const seed = () => { try { return JSON.parse(fs.readFileSync(SEED, 'utf8')); } catch (e) { return []; } };
const all = () => readJSON('teachings.json', seed);
const save = (list) => writeJSON('teachings.json', list);

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\r\n?/g, '\n').trim().slice(0, max);

function youtubeId(u) {
  const m = String(u).match(/^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/i);
  return m ? m[1] : null;
}
function vimeoId(u) {
  const m = String(u).match(/^https?:\/\/(?:www\.)?vimeo\.com\/(?:video\/)?(\d+)/i);
  return m ? m[1] : null;
}
const isAudioFile = (u) => /\.(mp3|m4a|aac|ogg|oga|opus|wav)(?:[?#]|$)/i.test(String(u));

function slugify(title, taken) {
  const base = String(title).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'teaching';
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

// Checks what the admin typed; returns { error } or { value }
function validate(b) {
  const t = {
    type: TYPES.includes(b.type) ? b.type : '',
    title: clean(b.title, 160),
    summary: clean(b.summary, 600),
    url: clean(b.url, 2000),
    body: clean(b.body, 60000),
    date: /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : new Date().toISOString().slice(0, 10),
    published: b.published !== false,
  };
  if (!t.type) return { error: 'Choose whether this is a video, audio class or article.' };
  if (t.title.length < 2) return { error: 'Please give it a title.' };
  if (t.type !== 'article' && !/^https:\/\/\S+$/i.test(t.url)) {
    return { error: `Paste the web address of the ${t.type === 'video' ? 'video' : 'recording'}. It should start with https://` };
  }
  if (t.type === 'article' && t.body.length < 20) return { error: 'Please write the article text.' };
  if (t.type === 'article') t.url = '';
  else t.body = '';
  return { value: t };
}

function create(b) {
  const v = validate(b);
  if (v.error) return v;
  const list = all();
  const now = new Date().toISOString();
  const item = Object.assign({ id: crypto.randomUUID(), slug: slugify(v.value.title, new Set(list.map((t) => t.slug))), createdAt: now, updatedAt: now }, v.value);
  list.push(item);
  save(list);
  return { value: item };
}

function update(id, b) {
  const list = all();
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return { status: 404, error: 'That teaching was not found.' };
  const v = validate(Object.assign({}, list[i], b));
  if (v.error) return v;
  list[i] = Object.assign(list[i], v.value, { updatedAt: new Date().toISOString() });
  save(list);
  return { value: list[i] };
}

function remove(id) {
  const list = all();
  const next = list.filter((t) => t.id !== id);
  if (next.length === list.length) return false;
  save(next);
  return true;
}

// Newest first; items with the same date keep the order they were added
const published = () => all().filter((t) => t.published)
  .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));

// ---------- rendering ----------
function prettyDate(iso) {
  const d = new Date(iso + 'T12:00:00Z');
  return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function paragraphs(text) {
  return String(text).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('\n');
}

const ICONS = {
  video: '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10 9.2v5.6l4.8-2.8z" fill="currentColor"/></svg>',
  audio: '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M4 14v-2a8 8 0 0 1 16 0v2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="3" y="13" width="4.5" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="16.5" y="13" width="4.5" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  article: '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M9 11h7M9 14.5h7M9 18h4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};

function mediaBlock(t) {
  if (t.type === 'video') {
    const yt = youtubeId(t.url);
    if (yt) {
      return `<button class="video-play" type="button" data-embed="https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&amp;rel=0" aria-label="Play the video: ${esc(t.title)}">` +
        `<img src="https://i.ytimg.com/vi/${yt}/hqdefault.jpg" width="480" height="360" loading="lazy" alt="">` +
        '<span class="play" aria-hidden="true"></span></button>';
    }
    const vm = vimeoId(t.url);
    if (vm) {
      return `<div class="video-frame"><iframe src="https://player.vimeo.com/video/${vm}?dnt=1" title="${esc(t.title)}" loading="lazy" allow="fullscreen; picture-in-picture" allowfullscreen></iframe></div>`;
    }
    return '';
  }
  if (t.type === 'audio' && isAudioFile(t.url)) return `<audio class="teach-audio" controls preload="none" src="${esc(t.url)}"></audio>`;
  return '';
}

function outLink(t) {
  if (t.type === 'article') return '';
  const host = (() => { try { return new URL(t.url).hostname.replace(/^www\./, ''); } catch (e) { return ''; } })();
  const label = t.type === 'video'
    ? (host.includes('youtu') ? 'Watch on YouTube' : host.includes('vimeo') ? 'Watch on Vimeo' : 'Watch the video')
    : (isAudioFile(t.url) ? 'Download the recording' : 'Listen to the class');
  const media = mediaBlock(t);
  // With a player on the page the link is a quiet extra; without one it is the main way in
  return `<p class="teach-out"><a class="${media ? 'text-link' : 'btn btn-primary btn-sm'}" href="${esc(t.url)}" target="_blank" rel="noopener"${isAudioFile(t.url) ? ' download' : ''}>${label}</a></p>`;
}

function card(t) {
  const date = prettyDate(t.date);
  const head = `<h3 class="teach-title">${esc(t.title)}</h3>` +
    (date ? `<p class="teach-date"><time datetime="${t.date}">${date}</time></p>` : '');
  const summary = t.summary ? `<p class="teach-summary">${esc(t.summary).replace(/\n/g, '<br>')}</p>` : '';
  if (t.type === 'article') {
    return `<article class="teaching is-article" id="${esc(t.slug)}">${head}${summary}` +
      `<details class="teach-read"><summary>Read the article</summary><div class="teach-body prose">${paragraphs(t.body)}</div></details></article>`;
  }
  if (t.type === 'video') {
    return `<article class="teaching is-video" id="${esc(t.slug)}">${mediaBlock(t)}<div class="teach-text">${head}${summary}${outLink(t)}</div></article>`;
  }
  return `<article class="teaching is-audio" id="${esc(t.slug)}"><span class="teach-icon">${ICONS.audio}</span><div class="teach-text">${head}${summary}${mediaBlock(t)}${outLink(t)}</div></article>`;
}

// Fills the Teachings page: <!--TEACHINGS:type--> markers, group counts, and the
// empty message when nothing is published yet.
function fillPage(page) {
  const items = published();
  const by = { video: [], audio: [], article: [] };
  items.forEach((t) => by[t.type].push(t));
  let out = page;
  for (const type of TYPES) {
    const list = by[type];
    out = out.replace(`<!--TEACHINGS:${type}-->`, list.map(card).join('\n'))
      .replace(`<!--COUNT:${type}-->`, String(list.length));
    if (!list.length) {
      out = out.replace(new RegExp(`(data-group="${type}")`, 'g'), '$1 hidden');
    }
  }
  if (!items.length) out = out.replace('data-teachings-empty hidden', 'data-teachings-empty');
  return out;
}

// Home page box: counts per type and a link to the newest teaching
function fillHome(page, base) {
  const items = published();
  const n = (type) => items.filter((t) => t.type === type).length;
  let out = page;
  for (const type of TYPES) out = out.replace(`<!--COUNT:${type}-->`, n(type) ? String(n(type)) : '');
  const latest = items[0];
  out = out.replace('<!--LATEST-TEACHING-->', latest
    ? `<span>Newest:</span> <a href="${base}teachings/#${esc(latest.slug)}">${esc(latest.title)}</a>`
    : '');
  return out;
}

module.exports = { TYPES, all, create, update, remove, published, fillPage, fillHome, youtubeId, vimeoId, isAudioFile };
