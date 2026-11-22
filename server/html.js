// Finds the editable text, images and page settings in an HTML file and renders the
// page with the admin's saved changes spliced into the original source. The source
// files are never rewritten: every change lives in content.json, keyed by a hash of
// the element's original markup, so the same text on several pages shares one edit.
'use strict';

const fs = require('fs');
const crypto = require('crypto');
const { parse } = require('parse5');

const EDITABLE = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'blockquote', 'figcaption', 'dt', 'dd',
  'td', 'th', 'label', 'summary', 'button', 'cite', 'legend', 'caption',
  'a', 'span', 'strong', 'em', 'small', 'b', 'i', 'div',
]);
// Containers that only count when they hold text directly, otherwise we look inside them
const GENERIC = new Set(['div', 'span', 'a', 'strong', 'em', 'small', 'b', 'i']);
const SKIP = new Set(['head', 'script', 'style', 'noscript', 'template', 'svg', 'dialog']);
const BLOCKERS = new Set([
  'img', 'picture', 'video', 'audio', 'iframe', 'canvas', 'input', 'select', 'textarea', 'form',
  'button', 'div', 'p', 'ul', 'ol', 'li', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'table', 'figure', 'blockquote', 'nav', 'header', 'footer', 'main', 'aside', 'dl', 'details',
]);

const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);
const isEl = (n) => n && typeof n.tagName === 'string';
const kids = (n) => (n.tagName === 'template' ? n.content.childNodes : n.childNodes) || [];

function hasText(n) {
  return kids(n).some((c) => (c.nodeName === '#text' ? c.value.trim() !== '' : isEl(c) && c.tagName !== 'svg' && hasText(c)));
}
function directText(n) {
  return kids(n).some((c) => c.nodeName === '#text' && c.value.trim() !== '');
}
function hasBlocker(n) {
  return kids(n).some((c) => isEl(c) && c.tagName !== 'svg' && (BLOCKERS.has(c.tagName) || hasBlocker(c)));
}
function attr(n, name) {
  const a = (n.attrs || []).find((x) => x.name === name);
  return a ? a.value : null;
}

// Strip ../ and ./ so the same image referenced from different folders gets one key
function normSrc(src) {
  return String(src || '').replace(/^(\.\.\/|\.\/)+/, '').replace(/^\//, '');
}

function analyze(source) {
  const doc = parse(source, { sourceCodeLocationInfo: true });
  const editables = [];
  const imgs = [];
  let title = null;
  let desc = null;

  const walkHead = (n) => {
    for (const c of kids(n)) {
      if (!isEl(c)) continue;
      const loc = c.sourceCodeLocation;
      if (c.tagName === 'title' && loc && loc.endTag && !title) {
        title = { start: loc.startTag.endOffset, end: loc.endTag.startOffset, text: c.childNodes.map((t) => t.value || '').join('') };
      }
      if (c.tagName === 'meta' && attr(c, 'name') === 'description' && loc && loc.attrs && loc.attrs.content && !desc) {
        desc = { start: loc.attrs.content.startOffset, end: loc.attrs.content.endOffset, value: attr(c, 'content') };
      }
      walkHead(c);
    }
  };

  const walk = (n) => {
    for (const c of kids(n)) {
      if (!isEl(c)) continue;
      const tag = c.tagName;
      const loc = c.sourceCodeLocation;
      if (tag === 'head') { walkHead(c); continue; }
      if (SKIP.has(tag)) continue;
      if (tag === 'img' && loc && loc.startTag) {
        const src = attr(c, 'src') || '';
        const alt = attr(c, 'alt');
        imgs.push({
          key: hash('img|' + normSrc(src) + '|' + (alt || '')),
          src,
          openStart: loc.startTag.startOffset,
          openEnd: loc.startTag.endOffset,
          altLoc: loc.attrs && loc.attrs.alt ? { start: loc.attrs.alt.startOffset, end: loc.attrs.alt.endOffset } : null,
        });
        continue;
      }
      const qualifies = EDITABLE.has(tag) && loc && loc.startTag && loc.endTag &&
        hasText(c) && !hasBlocker(c) && (!GENERIC.has(tag) || directText(c));
      if (qualifies) {
        const start = loc.startTag.endOffset;
        const end = loc.endTag.startOffset;
        const inner = source.slice(start, end);
        editables.push({
          key: hash(tag + '|' + inner.replace(/\s+/g, ' ').trim()),
          tag,
          start,
          end,
          openStart: loc.startTag.startOffset,
          openEnd: loc.startTag.endOffset,
        });
        continue; // never nest editable regions
      }
      walk(c);
    }
  };
  walk(doc);

  // External links, for the site-wide link editor
  const links = [];
  const re = /<a\b[^>]*?\shref\s*=\s*"([^"]*)"/gi;
  let m;
  while ((m = re.exec(source))) {
    const href = decodeEntities(m[1]);
    if (/^(https?:|mailto:|tel:)/i.test(href)) links.push(href);
  }
  return { editables, imgs, title, desc, links };
}

function decodeEntities(s) {
  return s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Position just before the closing ">" or "/>" of a start tag
function tagInsertPoint(source, openStart, openEnd) {
  return source.slice(openStart, openEnd).endsWith('/>') ? openEnd - 2 : openEnd - 1;
}

const cache = new Map();
function analyzeFile(file) {
  const st = fs.statSync(file);
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit;
  const source = fs.readFileSync(file, 'utf8');
  const entry = { mtimeMs: st.mtimeMs, size: st.size, source, info: analyze(source) };
  cache.set(file, entry);
  return entry;
}

function render(file, pagePath, content, opts = {}) {
  const { source, info } = analyzeFile(file);
  const text = content.text || {};
  const alt = content.alt || {};
  const meta = (content.meta || {})[pagePath] || {};
  const ops = [];

  for (const e of info.editables) {
    if (text[e.key] != null) ops.push({ start: e.start, end: e.end, str: text[e.key] });
    if (opts.edit) {
      const at = tagInsertPoint(source, e.openStart, e.openEnd);
      ops.push({ start: at, end: at, str: ` data-cms="${e.key}"` });
    }
  }
  for (const im of info.imgs) {
    let insert = '';
    if (alt[im.key] != null) {
      if (im.altLoc) ops.push({ start: im.altLoc.start, end: im.altLoc.end, str: `alt="${escAttr(alt[im.key])}"` });
      else insert += ` alt="${escAttr(alt[im.key])}"`;
    }
    if (opts.edit) insert += ` data-cms-alt="${im.key}"`;
    if (insert) {
      const at = tagInsertPoint(source, im.openStart, im.openEnd);
      ops.push({ start: at, end: at, str: insert });
    }
  }
  if (info.title && meta.title != null) ops.push({ start: info.title.start, end: info.title.end, str: escText(meta.title) });
  if (info.desc && meta.description != null) ops.push({ start: info.desc.start, end: info.desc.end, str: `content="${escAttr(meta.description)}"` });

  ops.sort((a, b) => b.start - a.start || b.end - a.end);
  let out = source;
  for (const op of ops) out = out.slice(0, op.start) + op.str + out.slice(op.end);

  // Site-wide link changes apply to <a> tags only, never to <link> tags in the head
  const links = Object.entries(content.links || {}).filter(([from, to]) => to && to !== from);
  if (links.length) {
    out = out.replace(/<a\b[^>]*>/gi, (tag) => {
      for (const [from, to] of links) {
        const next = `href="${escAttr(to)}"`;
        tag = tag.split(`href="${escAttr(from)}"`).join(next);
        if (escAttr(from) !== from) tag = tag.split(`href="${from}"`).join(next);
      }
      return tag;
    });
  }
  return out;
}

function pageInfo(file, pagePath, content) {
  const { info } = analyzeFile(file);
  const meta = (content.meta || {})[pagePath] || {};
  return {
    path: pagePath,
    title: meta.title != null ? meta.title : info.title ? decodeEntities(info.title.text) : '',
    description: meta.description != null ? meta.description : info.desc ? info.desc.value : '',
    keys: info.editables.map((e) => e.key),
    links: info.links,
  };
}

// Light clean-up of HTML typed in the editor. Admins are trusted; this just keeps
// stray scripts, event handlers and editor attributes out of the live site.
function sanitize(html) {
  return String(html)
    .replace(/<\s*(script|style|iframe|object|embed|link|meta)\b[\s\S]*?(<\s*\/\s*\1\s*>|$)/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(contenteditable|data-cms(-alt)?|spellcheck)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*"\s*javascript:[^"]*"/gi, '$1="#"')
    .replace(/(<br\s*\/?>\s*)+$/i, '');
}

module.exports = { analyzeFile, render, pageInfo, sanitize, normSrc };
