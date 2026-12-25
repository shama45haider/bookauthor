// Website Manager: log in, answer appointment requests, edit page text and
// pictures in place, change links, booking days and logins.
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var cap = function (s) { return s.charAt(0).toUpperCase() + s.slice(1); };

  var WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var TAG_NAMES = {
    H1: 'Main Heading', H2: 'Heading', H3: 'Heading', H4: 'Heading', H5: 'Heading', H6: 'Heading',
    P: 'Paragraph', LI: 'List Item', A: 'Link', BUTTON: 'Button', BLOCKQUOTE: 'Quote', FIGCAPTION: 'Caption',
    SUMMARY: 'Question', CITE: 'Name', LABEL: 'Form Label', LEGEND: 'Form Heading',
  };
  var MULTILINE = { P: 1, LI: 1, BLOCKQUOTE: 1, FIGCAPTION: 1, DD: 1, TD: 1, DIV: 1 };
  var PAGE_NAMES = { '/': 'Home', '/about/': 'About', '/endorsements/': 'Endorsements', '/faq/': 'FAQ', '/teachings/': 'Teachings Page', '/book/': 'Booking Page', '/buy/': 'Buy' };
  var STATUSES = [['new', 'Needs reply'], ['contacted', 'Replied'], ['confirmed', 'Confirmed'], ['done', 'Done'], ['cancelled', 'Cancelled']];
  var PICTURE_NAMES = {
    'images/successful-marriage-book-cover-760.jpg': 'Front cover (on the pages)',
    'images/successful-marriage-book-cover.jpg': 'Front cover, large (opens when clicked)',
    'images/successful-marriage-book-back-cover.jpg': 'Back cover',
    'images/og-image.jpg': 'Link preview picture (WhatsApp, Facebook, email)',
    'images/apple-touch-icon.png': 'Phone home-screen icon',
  };

  var state = {
    user: null,
    site: '', // the public site's address when the panel has its own hostname
    pages: [],
    keyCounts: {},
    content: { text: {}, alt: {}, meta: {}, links: {} },
    page: '/',
    dirty: { text: {}, alt: {}, meta: {}, links: {} },
    selected: null, // { type: 'text' | 'image', el }
    bookings: [],
    filter: null,
    day: null,
    settings: null,
    teachings: [],
    teachKind: 'all',
    editing: null,
  };

  // ---------- Server calls ----------
  function api(path, opts) {
    opts = opts || {};
    var headers = { 'X-CMS': '1' };
    var body = opts.body;
    if (body && !(body instanceof Blob)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
    Object.assign(headers, opts.headers || {});
    return fetch('/api' + path, { method: opts.method || 'GET', headers: headers, body: body, credentials: 'same-origin' })
      .then(function (res) {
        var isJson = (res.headers.get('content-type') || '').indexOf('json') > -1;
        return (isJson ? res.json() : Promise.resolve(null)).then(function (data) {
          if (res.status === 401 && path !== '/login') { showLogin(); throw new Error('Please log in again.'); }
          if (res.status === 413 && !data) throw new Error('That file is too large. Please choose a smaller picture.');
          if (!res.ok) throw new Error((data && data.error) || 'Something went wrong. Please try again.');
          return data;
        });
      });
  }

  var toastTimer;
  function toast(msg, isError) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = isError ? 'is-error' : '';
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, isError ? 6000 : 3000);
  }
  var oops = function (e) { toast(e.message || String(e), true); };

  // ---------- Log in ----------
  function showLogin() {
    $('#app').hidden = true;
    $('#login').hidden = false;
    $('#login-user').focus();
  }
  $('#login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    $('#login-error').textContent = '';
    api('/login', { method: 'POST', body: { username: $('#login-user').value.trim(), password: $('#login-pass').value } })
      .then(function () { $('#login-pass').value = ''; start(); })
      .catch(function (err) { $('#login-error').innerHTML = '<strong>Error:</strong> ' + esc(err.message); });
  });
  $('#logout').addEventListener('click', function (e) {
    e.preventDefault();
    if (!confirmLeave()) return;
    api('/logout', { method: 'POST' }).then(function () { location.hash = ''; location.reload(); });
  });

  function start() {
    api('/session').then(function (s) {
      state.user = s.username;
      state.site = s.site || '';
      $('#who-name').textContent = s.username;
      $('#login').hidden = true;
      $('#app').hidden = false;
      return Promise.all([loadPages(), refreshBookings(), loadSettingsData()]);
    }).then(function () {
      route();
    }).catch(function () { showLogin(); });
  }

  // ---------- Tabs ----------
  var currentTab = null;
  function route() {
    var tab = (location.hash || '#appointments').slice(1);
    if (!$('#tab-' + tab)) tab = 'appointments';
    if (currentTab === 'pages' && tab !== 'pages' && hasDirty() && !confirm('You have changes on this page that are not saved yet. Leave without saving?')) {
      history.replaceState(null, '', '#pages');
      return;
    }
    if (currentTab === 'pages' && tab !== 'pages') clearDirty();
    currentTab = tab;
    document.body.setAttribute('data-tab', tab);
    $$('.section').forEach(function (p) { p.hidden = p.id !== 'tab-' + tab; });
    $$('#tabs a').forEach(function (a) { a.classList.toggle('is-on', a.dataset.tab === tab); });
    if (tab === 'pages') openPage(state.page);
    if (tab === 'images') loadImages();
    if (tab === 'storage') loadFiles();
    if (tab === 'links') loadLinks();
    if (tab === 'teachings') loadTeachings();
    if (tab === 'appointments') refreshBookings();
    if (tab === 'settings') loadSettings();
  }
  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', function (e) {
    if (hasDirty()) { e.preventDefault(); e.returnValue = ''; }
  });
  function confirmLeave() {
    return !hasDirty() || confirm('You have changes that are not saved yet. Throw them away?');
  }

  // ================= APPOINTMENTS =================
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function toISO(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function todayISO() { return toISO(new Date()); }
  function asDate(iso) { return new Date(iso + 'T12:00:00'); }
  function addDays(iso, n) { var d = asDate(iso); d.setDate(d.getDate() + n); return toISO(d); }
  function longDate(iso) { return asDate(iso).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }); }
  function shortDate(iso) { return asDate(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }); }
  function relDay(iso) {
    var diff = Math.round((asDate(iso) - asDate(todayISO())) / 864e5);
    if (diff === 0) return 'today';
    if (diff === 1) return 'tomorrow';
    if (diff === -1) return 'yesterday';
    return diff > 0 ? 'in ' + diff + ' days' : Math.abs(diff) + ' days ago';
  }

  function refreshBookings() {
    return api('/bookings').then(function (list) {
      state.bookings = list;
      var n = list.filter(function (b) { return b.status === 'new'; }).length;
      $('#new-count').textContent = n;
      $('#new-count').hidden = !n;
      document.title = (n ? '(' + n + ') ' : '') + 'Website Manager ‹ Successful Marriage';
      if (!state.filter) state.filter = n ? 'new' : 'upcoming';
      if (currentTab === 'appointments') renderAppointments();
    }).catch(function () {});
  }
  setInterval(function () { if (state.user) refreshBookings(); }, 60000);

  function loadSettingsData() {
    return api('/settings').then(function (s) { state.settings = s; }).catch(function () {});
  }

  function isUpcoming(b) { return b.date >= todayISO() && b.status !== 'cancelled' && b.status !== 'done'; }

  function renderAppointments() {
    renderWeek();
    var counts = {
      new: state.bookings.filter(function (b) { return b.status === 'new'; }).length,
      upcoming: state.bookings.filter(isUpcoming).length,
      all: state.bookings.length,
    };
    $$('#filters a').forEach(function (a) {
      a.classList.toggle('current', !state.day && a.dataset.filter === state.filter);
      $('.count', a).textContent = '(' + counts[a.dataset.filter] + ')';
    });
    var note = $('#day-note');
    if (state.day) {
      note.innerHTML = 'Showing requests for <strong>' + esc(longDate(state.day)) + '</strong>. <a href="#" id="clear-day">Show all requests</a>';
      note.hidden = false;
      $('#clear-day').addEventListener('click', function (e) { e.preventDefault(); state.day = null; renderAppointments(); });
    } else {
      note.hidden = true;
    }
    renderBookingRows();
  }

  function renderWeek() {
    var s = state.settings || { weekdays: [true, true, true, true, true, true, false], blockedDates: [] };
    var blocked = {};
    (s.blockedDates || []).forEach(function (d) { blocked[d] = 1; });
    var today = todayISO();
    var head = '';
    var cells = '';
    for (var i = 0; i < 7; i++) {
      var iso = addDays(today, i);
      var d = asDate(iso);
      var wd = d.getDay();
      var closed = !s.weekdays[wd] || blocked[iso];
      var reqs = state.bookings.filter(function (b) { return b.date === iso && b.status !== 'cancelled'; });
      var fresh = reqs.filter(function (b) { return b.status === 'new'; }).length;
      head += '<th scope="col">' + (wd === 6 ? 'Shabbat' : WEEKDAYS[wd].slice(0, 3)) + '</th>';
      var info = reqs.length ? reqs.length + (reqs.length === 1 ? ' request' : ' requests') : (closed ? (wd === 6 ? 'Closed' : 'Day off') : 'No requests');
      var cls = [i === 0 ? 'today' : '', closed ? 'closed' : '', reqs.length ? 'has-requests' : '', state.day === iso ? 'selected' : ''].join(' ');
      cells += '<td class="' + cls + '"><a href="#" data-day="' + iso + '" title="' + esc(longDate(iso)) + '">' +
        '<span class="cal-date">' + d.getDate() + (i === 0 || d.getDate() === 1 ? ' ' + d.toLocaleDateString('en-US', { month: 'short' }) : '') +
        (fresh ? '<span class="update-count" title="Needs a reply">' + fresh + '</span>' : '') + '</span>' +
        '<span class="cal-info">' + info + '</span></a></td>';
    }
    $('#week').innerHTML = '<caption>The next 7 days. Click a day to see its requests.</caption><thead><tr>' + head + '</tr></thead><tbody><tr>' + cells + '</tr></tbody>';
    $$('#week [data-day]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        state.day = state.day === a.dataset.day ? null : a.dataset.day;
        renderAppointments();
      });
    });
  }

  $$('#filters a').forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      state.filter = a.dataset.filter;
      state.day = null;
      renderAppointments();
    });
  });

  function renderBookingRows() {
    var list = state.bookings.filter(function (b) {
      if (state.day) return b.date === state.day;
      if (state.filter === 'new') return b.status === 'new';
      if (state.filter === 'upcoming') return isUpcoming(b);
      return true;
    }).sort(function (a, b) {
      return state.filter === 'all' && !state.day ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt);
    });
    var tbody = $('#booking-list');
    if (!list.length) {
      var msg = !state.bookings.length
        ? 'No appointment requests yet. They will show up here as soon as someone books on the website.'
        : state.day ? 'No requests for this day.'
        : state.filter === 'new' ? 'All caught up. Every request has been answered.'
        : 'Nothing to show here. Click “All” to see every request.';
      tbody.innerHTML = '<tr><td class="empty" colspan="5">' + esc(msg) + '</td></tr>';
      return;
    }
    tbody.innerHTML = list.map(function (b) {
      var phone = String(b.phone || '');
      return '<tr class="' + (b.status === 'new' ? 'unread' : '') + '" data-id="' + esc(b.id) + '">' +
        '<td data-label="Date"><span class="b-day">' + esc(shortDate(b.date)) + '</span><span class="b-when">' + relDay(b.date) + '</span></td>' +
        '<td data-label="Name"><span class="b-name">' + esc(b.name) + '</span>' +
          '<p class="b-contact"><a href="mailto:' + esc(b.email) + '">' + esc(b.email) + '</a><br><a href="tel:' + esc(phone.replace(/[^\d+]/g, '')) + '">' + esc(phone) + '</a></p>' +
          '<div class="row-actions"><a href="tel:' + esc(phone.replace(/[^\d+]/g, '')) + '">Call</a> | <button type="button" class="linkish delete" data-delete>Delete</button></div></td>' +
        '<td data-label="Message">' + (b.message ? '<p class="b-msg">' + esc(b.message) + '</p>' : '<p class="b-msg none">No message.</p>') +
          '<textarea class="b-notes" data-notes rows="2" placeholder="Private note, e.g. the time you agreed">' + esc(b.notes) + '</textarea>' +
          '<p class="b-sent">Sent ' + esc(new Date(b.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })) + '</p></td>' +
        '<td data-label="Status"><select data-status aria-label="Status">' + STATUSES.map(function (s) {
          return '<option value="' + s[0] + '"' + (s[0] === b.status ? ' selected' : '') + '>' + s[1] + '</option>';
        }).join('') + '</select></td>' +
        '<td data-label="Reply"><a class="button-primary button-small" data-reply href="' + esc(replyLink(b)) + '">Reply by Email</a></td>' +
        '</tr>';
    }).join('');

    $$('#booking-list tr[data-id]').forEach(function (row) {
      var id = row.dataset.id;
      var patch = function (body, msg) {
        return api('/bookings/' + id, { method: 'PATCH', body: body }).then(function () {
          if (msg) toast(msg);
          return refreshBookings();
        }).catch(oops);
      };
      $('[data-status]', row).addEventListener('change', function (e) { patch({ status: e.target.value }, 'Status changed.'); });
      $('[data-notes]', row).addEventListener('change', function (e) { patch({ notes: e.target.value }, 'Note saved.'); });
      $('[data-reply]', row).addEventListener('click', function () {
        var b = state.bookings.filter(function (x) { return x.id === id; })[0];
        if (b && b.status === 'new') setTimeout(function () { patch({ status: 'contacted' }, 'Marked as replied.'); }, 300);
      });
      $('[data-delete]', row).addEventListener('click', function () {
        if (!confirm('Delete this request for good? This cannot be undone.')) return;
        api('/bookings/' + id, { method: 'DELETE' }).then(function () { toast('Request deleted.'); refreshBookings(); }).catch(oops);
      });
    });
  }

  function replyLink(b) {
    var subject = 'Your appointment request for ' + longDate(b.date);
    var body = 'Dear ' + b.name + ',\n\nThank you for requesting an appointment on ' + longDate(b.date) +
      '.\n\nWould [time] work for you?\n\nWith blessings,\n';
    return 'mailto:' + b.email + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  }

  // ================= TEACHINGS =================
  var KINDS = { video: 'Video', audio: 'Audio class', article: 'Article' };
  var KIND_PLURAL = { video: 'videos', audio: 'audio classes', article: 'articles' };
  var URL_SETUP = {
    video: { label: 'Video link', placeholder: 'https://www.youtube.com/watch?v=...', help: 'Paste a YouTube or Vimeo link. The video will play right on the page.' },
    audio: { label: 'Recording link', placeholder: 'https://example.com/class.mp3', help: 'Paste a link to an MP3 file to get a player on the page, or any other link (SoundCloud, Spotify, a podcast page) to show a Listen button.' },
  };
  function ytId(u) {
    var m = String(u).match(/^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/i);
    return m && m[1];
  }
  function isVimeo(u) { return /^https?:\/\/(?:www\.)?vimeo\.com\/(?:video\/)?\d+/i.test(u); }
  function isAudioFile(u) { return /\.(mp3|m4a|aac|ogg|oga|opus|wav)(?:[?#]|$)/i.test(u); }
  function teachType() { var r = $('#teach-types input:checked'); return r ? r.value : 'video'; }

  function loadTeachings() {
    return api('/teachings').then(function (list) { state.teachings = list; renderTeachings(); }).catch(oops);
  }

  function renderTeachings() {
    var all = state.teachings.slice().sort(function (a, b) {
      return b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt);
    });
    var kind = state.teachKind;
    $$('#teach-filters a').forEach(function (a) {
      var k = a.dataset.kind;
      var n = k === 'all' ? all.length : all.filter(function (t) { return t.type === k; }).length;
      $('.count', a).textContent = '(' + n + ')';
      a.classList.toggle('current', k === kind);
    });
    var list = kind === 'all' ? all : all.filter(function (t) { return t.type === kind; });
    var tbody = $('#teach-list');
    if (!list.length) {
      tbody.innerHTML = '<tr><td class="empty" colspan="4">' + (kind === 'all'
        ? 'No teachings yet. Click <strong>Add New</strong> above to add the first one.'
        : 'No ' + KIND_PLURAL[kind] + ' yet.') + '</td></tr>';
      return;
    }
    tbody.innerHTML = list.map(function (t) {
      return '<tr data-id="' + esc(t.id) + '"' + (t.published ? '' : ' class="draft"') + '>' +
        '<td data-label="Title"><a href="#" class="t-title" data-edit>' + esc(t.title) + '</a>' +
          (t.summary ? '<p class="t-sum">' + esc(t.summary) + '</p>' : '') +
          '<div class="row-actions"><button type="button" class="linkish" data-edit>Edit</button> | ' +
          (t.published ? '<a href="' + (state.site ? state.site + '/' : '../') + 'teachings/#' + esc(t.slug) + '" target="_blank" rel="noopener">View on Website</a> | ' : '') +
          '<button type="button" class="linkish delete" data-delete>Delete</button></div></td>' +
        '<td data-label="Kind">' + esc(KINDS[t.type]) + '</td>' +
        '<td data-label="Date">' + esc(asDate(t.date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })) + '</td>' +
        '<td data-label="On website">' + (t.published ? '<span class="t-live">Shown</span>' : '<span class="t-draft">Draft (hidden)</span>') + '</td>' +
        '</tr>';
    }).join('');
    $$('#teach-list tr[data-id]').forEach(function (row) {
      var t = state.teachings.filter(function (x) { return x.id === row.dataset.id; })[0];
      $$('[data-edit]', row).forEach(function (b) {
        b.addEventListener('click', function (e) { e.preventDefault(); openTeachForm(t); });
      });
      $('[data-delete]', row).addEventListener('click', function () {
        if (!confirm('Delete "' + t.title + '"? It will be taken off the website. This cannot be undone.')) return;
        api('/teachings/' + t.id, { method: 'DELETE' })
          .then(function () {
            toast('Teaching deleted.');
            if (state.editing === t.id) closeTeachForm();
            loadTeachings();
          })
          .catch(oops);
      });
    });
  }

  function openTeachForm(t) {
    state.editing = t ? t.id : null;
    $('#teach-form-title').textContent = t ? 'Edit Teaching' : 'Add New Teaching';
    var type = t ? t.type : 'video';
    $$('#teach-types input').forEach(function (r) { r.checked = r.value === type; });
    $('#teach-title').value = t ? t.title : '';
    $('#teach-date').value = t ? t.date : todayISO();
    $('#teach-summary').value = t ? t.summary : '';
    $('#teach-url').value = t ? t.url : '';
    $('#teach-body').value = t ? t.body : '';
    $('#teach-published').checked = t ? t.published : true;
    setTeachType();
    var form = $('#teach-form');
    form.hidden = false;
    form.scrollIntoView({ block: 'start' });
    $('#teach-title').focus({ preventScroll: true });
  }
  function closeTeachForm() {
    state.editing = null;
    $('#teach-form').hidden = true;
  }

  function setTeachType() {
    var type = teachType();
    $('#teach-form').setAttribute('data-type', type);
    $('#teach-form .if-link').hidden = type === 'article';
    $('#teach-form .if-article').hidden = type !== 'article';
    if (URL_SETUP[type]) {
      $('#teach-url-label').textContent = URL_SETUP[type].label;
      $('#teach-url').placeholder = URL_SETUP[type].placeholder;
      $('#teach-url-help').textContent = URL_SETUP[type].help;
    }
    checkTeachUrl();
  }

  // Tells the owner, as they paste, how the link will look on the website
  function checkTeachUrl() {
    var type = teachType();
    var u = $('#teach-url').value.trim();
    var el = $('#teach-url-check');
    var msg = '', cls = 'ok';
    if (type !== 'article' && u) {
      if (!/^https:\/\/\S+$/i.test(u)) { msg = 'The link should start with https://'; cls = 'bad'; }
      else if (type === 'video') {
        if (ytId(u)) msg = 'YouTube video found. It will play right on the page.';
        else if (isVimeo(u)) msg = 'Vimeo video found. It will play right on the page.';
        else { msg = 'This link will show as a "Watch the video" button.'; cls = 'info'; }
      } else {
        if (isAudioFile(u)) msg = 'Audio file found. Visitors get a player on the page.';
        else { msg = 'This link will show as a "Listen to the class" button.'; cls = 'info'; }
      }
    }
    el.textContent = msg;
    el.className = 'teach-check' + (msg ? ' is-' + cls : '');
  }

  $('#teach-add').addEventListener('click', function (e) { e.preventDefault(); openTeachForm(null); });
  $('#teach-cancel').addEventListener('click', closeTeachForm);
  $$('#teach-types input').forEach(function (r) { r.addEventListener('change', setTeachType); });
  $('#teach-url').addEventListener('input', checkTeachUrl);
  $$('#teach-filters a').forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      state.teachKind = a.dataset.kind;
      renderTeachings();
    });
  });
  $('#teach-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var body = {
      type: teachType(),
      title: $('#teach-title').value.trim(),
      date: $('#teach-date').value,
      summary: $('#teach-summary').value,
      url: $('#teach-url').value.trim(),
      body: $('#teach-body').value,
      published: $('#teach-published').checked,
    };
    var editing = state.editing;
    var btn = $('#teach-save');
    btn.disabled = true;
    api(editing ? '/teachings/' + editing : '/teachings', { method: editing ? 'PATCH' : 'POST', body: body })
      .then(function (t) {
        toast(!t.published ? 'Saved as a draft. It is not on the website yet.' : editing ? 'Teaching updated on the website.' : 'Teaching added to the website.');
        closeTeachForm();
        return loadTeachings();
      })
      .catch(oops)
      .then(function () { btn.disabled = false; });
  });

  // ================= EDIT WEBSITE =================
  function pageName(p) {
    return PAGE_NAMES[p] || cap(p.replace(/\//g, ' ').trim());
  }

  function loadPages() {
    return Promise.all([api('/pages'), api('/content')]).then(function (r) {
      // Same order as the site's menu; any other pages go last
      var order = Object.keys(PAGE_NAMES);
      var rank = function (p) { var i = order.indexOf(p.path); return i < 0 ? 99 : i; };
      state.pages = r[0].sort(function (a, b) { return rank(a) - rank(b); });
      state.content = r[1];
      state.keyCounts = {};
      state.pages.forEach(function (p) {
        p.keys.forEach(function (k) { state.keyCounts[k] = (state.keyCounts[k] || 0) + 1; });
      });
      renderPageTabs();
    });
  }

  function renderPageTabs() {
    $('#page-tabs').innerHTML = state.pages.map(function (p, i) {
      return '<li><a href="#" data-page="' + esc(p.path) + '"' + (p.path === state.page ? ' class="current"' : '') + '>' +
        esc(pageName(p.path)) + '</a>' + (i < state.pages.length - 1 ? ' |' : '') + '</li>';
    }).join('');
    $$('#page-tabs a').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        if (a.dataset.page === state.page) return;
        if (!confirmLeave()) return;
        clearDirty();
        openPage(a.dataset.page);
      });
    });
  }

  $('#width-select').addEventListener('change', function (e) {
    $('#frame-wrap').classList.toggle('is-phone', e.target.value === 'phone');
  });

  var frame = $('#frame');
  var keepScroll = 0;
  function openPage(p, preserveScroll) {
    state.page = p;
    renderPageTabs();
    keepScroll = preserveScroll && frame.contentWindow ? frame.contentWindow.scrollY : 0;
    state.selected = null;
    renderInspector();
    frame.src = p + '?cms-edit=1&t=' + Date.now();
  }
  frame.addEventListener('load', setupFrame);

  var originals = new WeakMap();
  var EDITOR_CSS = [
    '[data-cms]{outline:1px dashed transparent;outline-offset:3px;cursor:text}',
    '[data-cms]:hover{outline-color:#5b9dd9}',
    '[data-cms]:focus{outline:2px solid #5b9dd9;outline-offset:3px;box-shadow:0 0 8px rgba(70,130,220,.5)}',
    '[data-cms].cms-changed{background:#ffffe0}',
    'img[data-cms-alt]{cursor:pointer}',
    'img[data-cms-alt]:hover{outline:3px dashed #d54e21;outline-offset:-3px}',
    'img.cms-selected{outline:3px solid #d54e21!important;outline-offset:-3px}',
    '.skip-link{display:none!important}',
    '.buybar{position:static!important;transform:none!important;opacity:1!important;visibility:visible!important}',
    'html{scroll-behavior:auto!important}',
  ].join('\n');

  function setupFrame() {
    var doc = frame.contentDocument;
    var win = frame.contentWindow;
    if (!doc || !doc.head) return;
    if (!doc.querySelector('[data-cms]') && !doc.querySelector('[data-cms-alt]')) api('/session').catch(function () {});
    var style = doc.createElement('style');
    style.textContent = EDITOR_CSS;
    doc.head.appendChild(style);
    $$('details', doc).forEach(function (d) { d.open = true; });
    $$('[data-cms]', doc).forEach(function (el) {
      el.setAttribute('contenteditable', 'true');
      el.setAttribute('spellcheck', 'true');
      originals.set(el, el.innerHTML);
    });

    win.addEventListener('click', onFrameClick, true);
    win.addEventListener('submit', function (e) { e.preventDefault(); e.stopPropagation(); }, true);
    doc.addEventListener('keydown', onFrameKey, true);
    doc.addEventListener('paste', onFramePaste, true);
    doc.addEventListener('drop', function (e) { e.preventDefault(); }, true);
    doc.addEventListener('input', onFrameInput, true);
    doc.addEventListener('focusin', function (e) {
      var el = e.target.closest && e.target.closest('[data-cms]');
      if (el) select({ type: 'text', el: el });
    });
    doc.addEventListener('selectionchange', function () {
      if (state.selected && state.selected.type === 'text') renderInspector();
    });
    if (keepScroll) win.scrollTo(0, keepScroll);
    renderInspector();
  }

  function onFrameClick(e) {
    var doc = frame.contentDocument;
    var ed = e.target.closest('[data-cms]');
    e.preventDefault(); // no navigation, no lightbox, no form submits while editing
    e.stopPropagation();
    if (ed) return;
    var img = e.target.closest('img[data-cms-alt]') ||
      doc.elementsFromPoint(e.clientX, e.clientY).filter(function (n) { return n.matches && n.matches('img[data-cms-alt]'); })[0];
    if (img) select({ type: 'image', el: img });
  }
  function onFrameKey(e) {
    var el = e.target.closest && e.target.closest('[data-cms]');
    if (!el) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (MULTILINE[el.tagName] || e.shiftKey) frame.contentDocument.execCommand('insertLineBreak');
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  }
  function onFramePaste(e) {
    if (!e.target.closest || !e.target.closest('[data-cms]')) return;
    e.preventDefault();
    var text = (e.clipboardData || window.clipboardData).getData('text/plain').replace(/\r?\n+/g, ' ');
    frame.contentDocument.execCommand('insertText', false, text);
  }
  function onFrameInput(e) {
    var el = e.target.closest && e.target.closest('[data-cms]');
    if (el) markText(el);
  }

  function markText(el) {
    var key = el.dataset.cms;
    var html = el.innerHTML;
    var copies = $$('[data-cms="' + key + '"]', frame.contentDocument);
    copies.forEach(function (o) { if (o !== el) o.innerHTML = html; });
    var changed = html !== originals.get(el);
    copies.forEach(function (o) { o.classList.toggle('cms-changed', changed); });
    if (changed) state.dirty.text[key] = html; else delete state.dirty.text[key];
    updateDirty();
  }

  function select(sel) {
    $$('img.cms-selected', frame.contentDocument).forEach(function (i) { i.classList.remove('cms-selected'); });
    if (sel && sel.type === 'image') sel.el.classList.add('cms-selected');
    state.selected = sel;
    renderInspector();
  }

  // ---------- Unsaved changes ----------
  function countDirty() {
    var d = state.dirty;
    return Object.keys(d.text).length + Object.keys(d.alt).length + Object.keys(d.links).length + Object.keys(d.meta).length;
  }
  function hasDirty() { return countDirty() > 0; }
  function clearDirty() { state.dirty = { text: {}, alt: {}, meta: {}, links: {} }; updateDirty(); }
  function updateDirty() {
    var n = countDirty();
    var note = $('#dirty-note');
    note.textContent = n ? n + ' unsaved change' + (n > 1 ? 's' : '') : 'No unsaved changes';
    note.classList.toggle('has', n > 0);
    $('#save').disabled = !n;
    $('#discard').disabled = !n;
  }

  function save() {
    if (!hasDirty()) return Promise.resolve();
    var d = state.dirty;
    var body = { text: d.text, alt: d.alt, links: d.links, meta: {} };
    if (Object.keys(d.meta).length) body.meta[state.page] = d.meta;
    $('#save').disabled = true;
    return api('/content', { method: 'POST', body: body })
      .then(function () {
        clearDirty();
        toast('Changes saved. They are on the website now.');
        return loadPages();
      })
      .then(function () { openPage(state.page, true); })
      .catch(function (e) { updateDirty(); oops(e); });
  }
  $('#save').addEventListener('click', save);
  $('#discard').addEventListener('click', function () {
    if (!confirm('Throw away all unsaved changes on this page?')) return;
    clearDirty();
    openPage(state.page, true);
  });
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && currentTab === 'pages') { e.preventDefault(); save(); }
  });

  // ---------- Sidebar boxes ----------
  function currentPage() {
    return state.pages.filter(function (p) { return p.path === state.page; })[0] || { title: '', description: '' };
  }
  function relImagePath(src, doc) {
    try {
      var u = new URL(src, doc.baseURI);
      if (u.origin !== location.origin) return null;
      return decodeURIComponent(u.pathname).replace(/^\//, '');
    } catch (e) { return null; }
  }
  function isExternal(href) { return /^(https?:|mailto:|tel:)/i.test(href || ''); }
  function originalHref(href) {
    var links = state.content.links || {};
    for (var k in links) if (links[k] === href) return k;
    return href;
  }
  function postbox(title, inner) {
    return '<div class="postbox"><h3 class="hndle">' + esc(title) + '</h3><div class="inside">' + inner + '</div></div>';
  }

  function renderInspector() {
    var box = $('#inspector');
    var ae = document.activeElement;
    if (ae && box.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return; // don't wipe a field being typed in
    var sel = state.selected;
    var html = '';
    if (!sel) {
      html += postbox('How to Edit',
        '<p>Click on any words in the page and type to change them.</p>' +
        '<p>Click on a picture to replace it.</p>' +
        '<p>When you are done, click <strong>Save Changes</strong> at the top.</p>');
    } else if (sel.type === 'text') {
      html += textBox(sel.el);
    } else {
      html += imageBox(sel.el);
    }
    var page = currentPage();
    var meta = state.dirty.meta;
    html += postbox('Google & Browser Tab',
      '<label for="meta-title">Page title</label><input type="text" id="meta-title" value="' + esc(meta.title != null ? meta.title : page.title) + '">' +
      '<label for="meta-desc">Description shown on Google</label><textarea id="meta-desc" rows="4">' + esc(meta.description != null ? meta.description : page.description) + '</textarea>');
    box.innerHTML = html;
    bindInspector();
  }

  function linkUnderCaret(el) {
    if (el.tagName === 'A') return el;
    var s = frame.contentDocument.getSelection();
    if (!s || !s.anchorNode) return null;
    var n = s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement;
    var a = n && n.closest && n.closest('a');
    return a && el.contains(a) ? a : null;
  }

  function textBox(el) {
    var key = el.dataset.cms;
    var count = state.keyCounts[key] || 1;
    var html = '';
    if (count > 1) html += '<p class="shared-note">These words appear in <strong>' + count + ' places</strong> on the website. Changing them here changes all of them.</p>';
    html += '<p class="buttons">' +
      '<button class="button button-small" type="button" data-cmd="bold" title="Bold"><strong>B</strong></button>' +
      '<button class="button button-small" type="button" data-cmd="italic" title="Italic"><em>I</em></button>' +
      '<button class="button button-small" type="button" data-cmd="link">Add Link</button>' +
      '<button class="button button-small" type="button" data-cmd="unlink">Remove Link</button></p>';
    var link = linkUnderCaret(el);
    if (link) {
      var href = link.getAttribute('href') || '';
      if (link === el && !isExternal(href)) {
        html += '<p class="description">This goes to another page of the website.</p>';
      } else {
        html += '<label for="link-href">Link goes to</label><input type="text" id="link-href" value="' + esc(href) + '">' +
          '<p class="description">' + (link === el ? 'Changes every link to this address on the website.' : 'Changes only this link.') + '</p>';
      }
    }
    var actions = '';
    if (state.dirty.text[key] != null) actions += '<button class="button button-small" type="button" id="undo-text">Undo My Typing</button> ';
    if (state.content.text[key] != null) actions += '<button class="linkish delete" type="button" id="reset-text">Put back the original words</button>';
    if (actions) html += '<p class="buttons">' + actions + '</p>';
    return postbox('Editing: ' + (TAG_NAMES[el.tagName] || 'Text'), html);
  }

  function pictureName(p) {
    if (PICTURE_NAMES[p]) return PICTURE_NAMES[p];
    var m = p.match(/haskama-rabbi-([a-z-]+?)(-thumb)?\.(jpe?g|png|webp)$/);
    if (m) return 'Letter from Rabbi ' + m[1].split('-').map(cap).join(' ') + (m[2] ? ' (small)' : ' (full size)');
    return p.split('/').pop();
  }

  function imageBox(img) {
    var doc = frame.contentDocument;
    var rel = relImagePath(img.getAttribute('src'), doc);
    var key = img.dataset.cmsAlt;
    var alt = state.dirty.alt[key] != null ? state.dirty.alt[key] : img.getAttribute('alt') || '';
    var full = img.closest('[data-full]');
    var fullRel = full ? relImagePath(full.getAttribute('data-full'), doc) : null;
    var html = '<img class="preview" src="' + esc(img.currentSrc || img.src) + '" alt="">' +
      '<p class="pic-name">' + esc(rel ? pictureName(rel) : 'Picture') + '</p>' +
      '<p class="pic-size">' + img.naturalWidth + ' x ' + img.naturalHeight + ' pixels</p>';
    if (rel) {
      html += '<p class="buttons"><button class="button-primary" type="button" data-replace="' + esc(rel) + '">Replace Picture</button></p>' +
        '<p class="description">The new picture shows everywhere this one is used. A picture with the same shape fits best.</p>';
    }
    if (fullRel && fullRel !== rel) {
      html += '<p><strong>Large version</strong> (opens when a visitor clicks the picture)</p>' +
        '<p class="buttons"><button class="button" type="button" data-replace="' + esc(fullRel) + '">Replace Large Version</button></p>';
    }
    html += '<label for="img-alt">Description for blind visitors and Google</label>' +
      '<textarea id="img-alt" rows="3" placeholder="Leave empty if the picture is only decoration">' + esc(alt) + '</textarea>';
    if (state.content.alt[key] != null) html += '<p class="buttons"><button class="linkish delete" type="button" id="reset-alt">Put back the original description</button></p>';
    return postbox('Picture', html);
  }

  function bindInspector() {
    var box = $('#inspector');
    var doc = frame.contentDocument;
    var sel = state.selected;
    $$('[data-cmd]', box).forEach(function (b) {
      b.addEventListener('mousedown', function (e) { e.preventDefault(); }); // keep the cursor in the page
      b.addEventListener('click', function () {
        if (!sel || sel.type !== 'text') return;
        sel.el.focus();
        var cmd = b.dataset.cmd;
        if (cmd === 'link') {
          var s = doc.getSelection();
          if (!s || s.isCollapsed) { toast('First select the words you want to turn into a link.', true); return; }
          var url = prompt('Web address for the link (for example https://www.amazon.com/...)', 'https://');
          if (!url || url === 'https://') return;
          doc.execCommand('createLink', false, url.trim());
        } else {
          doc.execCommand(cmd);
        }
        markText(sel.el);
        renderInspector();
      });
    });
    var hrefInput = $('#link-href', box);
    if (hrefInput) {
      hrefInput.addEventListener('change', function () {
        var el = sel.el;
        var link = linkUnderCaret(el) || (el.tagName === 'A' ? el : null);
        if (!link) return;
        var next = hrefInput.value.trim();
        if (link === el) {
          if (!isExternal(next)) { toast('Web addresses must start with https://, mailto: or tel:', true); return; }
          var from = originalHref(link.getAttribute('href'));
          state.dirty.links[from] = next;
          var old = link.getAttribute('href');
          $$('a', doc).forEach(function (a) { if (a.getAttribute('href') === old) a.setAttribute('href', next); });
          updateDirty();
        } else {
          link.setAttribute('href', next);
          markText(el);
        }
        toast('Link changed. Remember to save.');
      });
    }
    var undo = $('#undo-text', box);
    if (undo) undo.addEventListener('click', function () {
      sel.el.innerHTML = originals.get(sel.el);
      markText(sel.el);
      renderInspector();
    });
    var reset = $('#reset-text', box);
    if (reset) reset.addEventListener('click', function () {
      if (!confirm('Put back the original words here? Any other changes on this page will be saved too.')) return;
      state.dirty.text[sel.el.dataset.cms] = null;
      save();
    });
    var altInput = $('#img-alt', box);
    if (altInput) altInput.addEventListener('input', function () {
      var key = sel.el.dataset.cmsAlt;
      state.dirty.alt[key] = altInput.value;
      $$('img[data-cms-alt="' + key + '"]', doc).forEach(function (i) { i.setAttribute('alt', altInput.value); });
      updateDirty();
    });
    var resetAlt = $('#reset-alt', box);
    if (resetAlt) resetAlt.addEventListener('click', function () {
      state.dirty.alt[sel.el.dataset.cmsAlt] = null;
      save();
    });
    $$('[data-replace]', box).forEach(function (b) {
      b.addEventListener('click', function () {
        pickImage(b.dataset.replace, function () {
          refreshFrameImages(b.dataset.replace);
          setTimeout(renderInspector, 400);
        });
      });
    });
    var page = currentPage();
    var t = $('#meta-title', box);
    var d = $('#meta-desc', box);
    t.addEventListener('input', function () {
      if (t.value === page.title) delete state.dirty.meta.title; else state.dirty.meta.title = t.value;
      updateDirty();
    });
    d.addEventListener('input', function () {
      if (d.value === page.description) delete state.dirty.meta.description; else state.dirty.meta.description = d.value;
      updateDirty();
    });
    $$('input, textarea', box).forEach(function (f) {
      f.addEventListener('blur', function () { setTimeout(function () { if (!box.contains(document.activeElement)) renderInspector(); }, 0); });
    });
  }

  function refreshFrameImages(rel) {
    var doc = frame.contentDocument;
    if (!doc) return;
    var bust = '?v=' + Date.now();
    $$('img', doc).forEach(function (img) {
      if (relImagePath(img.getAttribute('src'), doc) === rel) {
        img.removeAttribute('srcset');
        img.src = '/' + rel + bust;
      }
    });
  }

  // ---------- Picture upload ----------
  var TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
  var pickCallback = null;
  var pickPath = null;
  function pickImage(rel, done) {
    pickPath = rel;
    pickCallback = done;
    var input = $('#file-pick');
    input.value = '';
    input.click();
  }
  $('#file-pick').addEventListener('change', function (e) {
    var file = e.target.files[0];
    if (!file || !pickPath) return;
    var rel = pickPath;
    var done = pickCallback;
    toast('Uploading...');
    prepareImage(rel, file)
      .then(function (blob) {
        return api('/media?path=' + encodeURIComponent(rel), { method: 'POST', body: blob, headers: { 'Content-Type': TYPES[ext(rel)] } });
      })
      .then(function () {
        toast('Picture replaced. It is on the website now.');
        if (done) done();
      })
      .catch(oops);
  });
  function ext(p) { return p.split('.').pop().toLowerCase(); }
  function loadImg(src) {
    return new Promise(function (resolve, reject) {
      var i = new Image();
      i.onload = function () { resolve(i); };
      i.onerror = function () { reject(new Error('That file could not be opened as a picture.')); };
      i.src = src;
    });
  }
  // Shrink to the original's width at most and save in the original's format
  function prepareImage(rel, file) {
    var type = TYPES[ext(rel)];
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) return Promise.reject(new Error('Please choose a JPG, PNG or WebP picture.'));
    if (type === 'image/gif') {
      return file.type === 'image/gif' ? Promise.resolve(file) : Promise.reject(new Error('This spot needs a GIF picture.'));
    }
    var url = URL.createObjectURL(file);
    return Promise.all([loadImg('/' + rel + '?original=1&t=' + Date.now()).catch(function () { return null; }), loadImg(url)])
      .then(function (r) {
        URL.revokeObjectURL(url);
        var orig = r[0];
        var img = r[1];
        var maxW = orig && orig.naturalWidth ? Math.max(orig.naturalWidth, 200) : 2000;
        if (img.naturalWidth <= maxW && file.type === type && file.size < 4 * 1024 * 1024) return file;
        var w = Math.min(img.naturalWidth, maxW);
        var h = Math.round(img.naturalHeight * (w / img.naturalWidth));
        var c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        var ctx = c.getContext('2d');
        if (type === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); }
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);
        return new Promise(function (resolve, reject) {
          c.toBlob(function (b) { b ? resolve(b) : reject(new Error('That picture could not be processed.')); }, type, 0.86);
        });
      });
  }

  // ================= PICTURES =================
  function loadImages() {
    api('/media').then(function (list) {
      var groups = { 'Book and Website': [], 'Letters of Endorsement': [] };
      list.forEach(function (im) {
        groups[im.path.indexOf('endorsements/') > -1 ? 'Letters of Endorsement' : 'Book and Website'].push(im);
      });
      var html = '';
      Object.keys(groups).forEach(function (g) {
        if (!groups[g].length) return;
        html += '<div class="gallery"><h3>' + esc(g) + '</h3>' + groups[g].map(function (im) {
          return '<div class="gallery-item">' +
            '<div class="frame"><img src="/' + esc(im.path) + '?v=' + im.version + '" alt="" loading="lazy"></div>' +
            '<p class="caption">' + esc(pictureName(im.path)) +
            '<span class="file">' + esc(im.path.split('/').pop()) + ' (' + Math.max(1, Math.round(im.size / 1024)) + ' KB)</span>' +
            (im.replaced ? '<span class="replaced">Replaced</span>' : '') + '</p>' +
            '<p class="actions"><button class="button button-small" type="button" data-pick="' + esc(im.path) + '">Replace</button>' +
            (im.replaced ? ' <button class="linkish delete" type="button" data-restore="' + esc(im.path) + '">Put back original</button>' : '') +
            '</p></div>';
        }).join('') + '</div>';
      });
      $('#image-list').innerHTML = html || '<p class="description">No pictures found.</p>';
      $$('[data-pick]').forEach(function (b) {
        b.addEventListener('click', function () { pickImage(b.dataset.pick, loadImages); });
      });
      $$('[data-restore]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (!confirm('Put back the original picture?')) return;
          api('/media?path=' + encodeURIComponent(b.dataset.restore), { method: 'DELETE' })
            .then(function () { toast('Original picture is back.'); loadImages(); })
            .catch(oops);
        });
      });
    }).catch(oops);
  }

  // ================= FILES (private storage) =================
  var stored = { files: [], total: 0, maxFileSize: 0, chunkSize: 8 * 1024 * 1024, kind: 'all', q: '' };
  var KIND_NAMES = { document: 'Document', audio: 'Audio', video: 'Video', image: 'Picture', other: 'File' };

  function fmtSize(n) {
    if (n < 1024) return n + ' B';
    if (n < 1048576) return Math.round(n / 1024) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }
  function fmtDay(iso) { return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function loadFiles() {
    return api('/files').then(function (r) {
      stored = Object.assign(stored, r);
      $('#drop-note').textContent = 'Any kind of file, up to ' + fmtSize(r.maxFileSize) + ' each. You can choose several at once.';
      renderFiles();
    }).catch(oops);
  }

  function renderFiles() {
    var counts = { all: stored.files.length, document: 0, audio: 0, video: 0, image: 0, other: 0 };
    stored.files.forEach(function (f) { counts[f.kind]++; });
    $$('#file-filters a').forEach(function (a) {
      a.classList.toggle('current', a.dataset.kind === stored.kind);
      $('.count', a).textContent = '(' + counts[a.dataset.kind] + ')';
    });
    var q = stored.q.trim().toLowerCase();
    var shown = stored.files.filter(function (f) {
      return (stored.kind === 'all' || f.kind === stored.kind) && (!q || f.name.toLowerCase().indexOf(q) > -1);
    });
    $('#file-total').textContent = stored.files.length ? stored.files.length + (stored.files.length === 1 ? ' file' : ' files') + ', ' + fmtSize(stored.total) + ' in total' : '';
    $('#file-list').innerHTML = shown.length ? shown.map(function (f) {
      var base = '/api/files/' + f.id;
      return '<tr data-id="' + f.id + '">' +
        '<td data-label="Name"><span class="f-kind k-' + f.kind + '">' + KIND_NAMES[f.kind] + '</span><span class="f-name">' + esc(f.name) + '</span>' +
          '<p class="f-by">Added by ' + esc(f.uploadedBy) + '</p></td>' +
        '<td data-label="Size">' + fmtSize(f.size) + '</td>' +
        '<td data-label="Added">' + esc(fmtDay(f.createdAt)) + '</td>' +
        '<td>' + (f.inline ? '<button class="linkish" type="button" data-open>Open</button> | ' : '') +
          '<a href="' + base + '/download">Download</a> | ' +
          '<button class="linkish" type="button" data-rename>Rename</button> | ' +
          '<button class="linkish delete" type="button" data-delete>Delete</button></td></tr>';
    }).join('') : '<tr><td class="empty" colspan="4">' + (stored.files.length ? 'No files match.' : 'Nothing stored yet. Drop a file above to begin.') + '</td></tr>';
  }

  function fileById(id) { return stored.files.filter(function (f) { return f.id === id; })[0]; }

  $('#file-list').addEventListener('click', function (e) {
    var btn = e.target.closest('button');
    var row = e.target.closest('tr[data-id]');
    if (!btn || !row) return;
    var f = fileById(row.dataset.id);
    if (!f) return;
    if (btn.hasAttribute('data-open')) openPreview(f);
    if (btn.hasAttribute('data-rename')) {
      var name = prompt('New name for this file:', f.name);
      if (name == null || !name.trim() || name.trim() === f.name) return;
      api('/files/' + f.id, { method: 'PATCH', body: { name: name.trim() } })
        .then(function () { toast('Renamed.'); return loadFiles(); }).catch(oops);
    }
    if (btn.hasAttribute('data-delete')) {
      if (!confirm('Delete "' + f.name + '" for good? This cannot be undone.')) return;
      api('/files/' + f.id, { method: 'DELETE' })
        .then(function () { closePreview(); toast('File deleted.'); return loadFiles(); }).catch(oops);
    }
  });
  $('#file-filters').addEventListener('click', function (e) {
    var a = e.target.closest('a[data-kind]');
    if (!a) return;
    e.preventDefault();
    stored.kind = a.dataset.kind;
    renderFiles();
  });
  $('#file-q').addEventListener('input', function () { stored.q = this.value; renderFiles(); });

  function openPreview(f) {
    var src = '/api/files/' + f.id + '/view';
    var body = f.kind === 'image' ? '<img src="' + src + '" alt="' + esc(f.name) + '">' :
      f.kind === 'audio' ? '<audio controls autoplay src="' + src + '"></audio>' :
      f.kind === 'video' ? '<video controls autoplay src="' + src + '"></video>' :
      '<iframe src="' + src + '" title="' + esc(f.name) + '"></iframe>';
    $('#preview-name').textContent = f.name;
    $('#preview-body').innerHTML = body;
    $('#preview').hidden = false;
    $('#preview').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  function closePreview() { $('#preview').hidden = true; $('#preview-body').innerHTML = ''; }
  $('#preview-close').addEventListener('click', closePreview);

  // ---- uploading: files go up one at a time, in pieces, so big videos work ----
  var queue = [];
  var uploading = false;

  function addUploads(fileList) {
    Array.prototype.forEach.call(fileList, function (file) {
      var li = document.createElement('li');
      li.innerHTML = '<span class="u-state">Waiting</span><span class="u-name"></span><div class="u-bar"><span></span></div>';
      $('.u-name', li).textContent = file.name;
      $('#uploads').appendChild(li);
      queue.push({ file: file, li: li });
    });
    if (!uploading) runQueue();
  }

  function runQueue() {
    var job = queue.shift();
    if (!job) { uploading = false; return; }
    uploading = true;
    uploadOne(job.file, job.li).then(function () {
      job.li.classList.add('is-done');
      $('.u-state', job.li).textContent = 'Saved';
      $('.u-bar span', job.li).style.width = '100%';
      setTimeout(function () { if (job.li.parentNode) job.li.parentNode.removeChild(job.li); }, 6000);
    }).catch(function (err) {
      job.li.classList.add('is-bad');
      $('.u-state', job.li).textContent = err.message;
    }).then(function () { return loadFiles(); }).then(runQueue, runQueue);
  }

  function uploadOne(file, li) {
    var bar = $('.u-bar span', li), label = $('.u-state', li);
    if (!file.size) return Promise.reject(new Error('This file is empty.'));
    if (stored.maxFileSize && file.size > stored.maxFileSize) return Promise.reject(new Error('Too large (limit ' + fmtSize(stored.maxFileSize) + ').'));
    var id = uuid(), offset = 0, tries = 0;
    function next() {
      if (offset >= file.size) return Promise.resolve();
      var end = Math.min(offset + stored.chunkSize, file.size);
      var url = '/api/files/upload?id=' + id + '&name=' + encodeURIComponent(file.name) + '&total=' + file.size + '&offset=' + offset;
      return fetch(url, { method: 'POST', headers: { 'X-CMS': '1', 'Content-Type': 'application/octet-stream' }, body: file.slice(offset, end), credentials: 'same-origin' })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (data) {
            if (res.status === 401) { showLogin(); throw new Error('Please log in again.'); }
            if (res.status === 409 && typeof data.received === 'number' && tries < 3) { tries++; offset = data.received; return next(); }
            if (!res.ok) throw new Error(data.error || (res.status === 413 ? 'Too large for the server.' : 'Upload failed.'));
            tries = 0;
            offset = data.done ? file.size : data.received;
            var pct = Math.round(offset / file.size * 100);
            bar.style.width = pct + '%';
            label.textContent = pct + '%';
            return next();
          });
        }, function () {
          if (tries++ < 3) return new Promise(function (r) { setTimeout(r, 1500 * tries); }).then(next);
          throw new Error('Connection lost. Please try again.');
        });
    }
    label.textContent = '0%';
    return next();
  }

  $('#drop').addEventListener('click', function () { $('#store-pick').click(); });
  $('#files-add').addEventListener('click', function (e) { e.preventDefault(); $('#store-pick').click(); });
  $('#drop').addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#store-pick').click(); } });
  $('#store-pick').addEventListener('change', function () { addUploads(this.files); this.value = ''; });
  ['dragenter', 'dragover'].forEach(function (ev) {
    $('#drop').addEventListener(ev, function (e) { e.preventDefault(); this.classList.add('is-over'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    $('#drop').addEventListener(ev, function (e) { e.preventDefault(); this.classList.remove('is-over'); });
  });
  $('#drop').addEventListener('drop', function (e) { if (e.dataTransfer && e.dataTransfer.files.length) addUploads(e.dataTransfer.files); });
  window.addEventListener('beforeunload', function (e) {
    if (uploading) { e.preventDefault(); e.returnValue = ''; }
  });

  // ================= LINKS =================
  function linkName(href) {
    if (/amazon\./i.test(href)) return 'Amazon (all Buy buttons)';
    if (/wa\.me|whatsapp/i.test(href)) return 'WhatsApp share button';
    if (/^mailto:\?/i.test(href)) return 'Email share button';
    if (/^mailto:/i.test(href)) return 'Email address';
    if (/^tel:/i.test(href)) return 'Phone number';
    try { return new URL(href).hostname.replace(/^www\./, ''); } catch (e) { return 'Link'; }
  }

  function loadLinks() {
    Promise.all([api('/links'), api('/content')]).then(function (r) {
      state.content = r[1];
      var list = r[0];
      $('#link-list').innerHTML = list.length ? list.map(function (l, i) {
        var changed = l.current !== l.href;
        return '<tr data-from="' + esc(l.href) + '">' +
          '<td data-label="Used for"><span class="l-name">' + esc(linkName(l.href)) + '</span>' +
            '<span class="l-where">Used ' + l.count + (l.count === 1 ? ' time' : ' times') + ' on: ' + esc(l.pages.map(pageName).join(', ')) + '</span></td>' +
          '<td data-label="Web address"><input type="text" class="widefat-input" id="lnk-' + i + '" aria-label="Web address" value="' + esc(l.current) + '">' +
            (changed ? '<span class="l-orig">Was: ' + esc(l.href) + '</span>' : '') + '</td>' +
          '<td><button class="button-primary button-small" type="button" data-save>Save</button>' +
            (changed ? ' <button class="linkish delete" type="button" data-reset>Put back</button>' : '') + '</td>' +
          '</tr>';
      }).join('') : '<tr><td class="empty" colspan="3">No outside links found.</td></tr>';
      $$('#link-list tr[data-from]').forEach(function (row) {
        var from = row.dataset.from;
        var send = function (to, msg) {
          var links = {};
          links[from] = to;
          api('/content', { method: 'POST', body: { links: links } })
            .then(function () { toast(msg); loadLinks(); })
            .catch(oops);
        };
        $('[data-save]', row).addEventListener('click', function () { send($('input', row).value.trim(), 'Link changed on every page.'); });
        var r = $('[data-reset]', row);
        if (r) r.addEventListener('click', function () { send(null, 'Original link is back.'); });
      });
    }).catch(oops);
  }

  // ================= SETTINGS =================
  function loadSettings() {
    Promise.all([api('/settings'), api('/users')]).then(function (r) {
      var s = r[0];
      state.settings = s;
      $('#weekdays').innerHTML = WEEKDAYS.map(function (d, i) {
        return '<label><input type="checkbox" data-day="' + i + '"' + (s.weekdays[i] ? ' checked' : '') + '> ' + (i === 6 ? 'Shabbat' : d) + '</label>';
      }).join('');
      $('#days-ahead').value = s.daysAhead;
      $('#blocked-dates').value = (s.blockedDates || []).join('\n');
      $('#tz-note').textContent = 'Dates follow ' + s.timezone.replace(/_/g, ' ') + ' time.';
      $('#mail-status').innerHTML = s.mail
        ? '<div class="message updated"><p><strong>On.</strong> You get an email for every new request, and the visitor gets an email saying their request arrived.</p></div>'
        : '<div class="message updated"><p><strong>Off.</strong> New requests only show up in this manager. To also get an email for each one, ask your developer to add the email (SMTP) settings described in the README.</p></div>';
      renderUsers(r[1]);
    }).catch(oops);
  }
  $('#availability-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var weekdays = $$('#weekdays [data-day]').map(function (c) { return c.checked; });
    if (!weekdays.some(Boolean)) { toast('Tick at least one day.', true); return; }
    var blocked = $('#blocked-dates').value.split(/[\s,]+/).filter(Boolean);
    var bad = blocked.filter(function (d) { return !/^\d{4}-\d{2}-\d{2}$/.test(d); });
    if (bad.length) { toast('Write days off like 2026-12-25. Please check: ' + bad.join(', '), true); return; }
    api('/settings', { method: 'POST', body: { weekdays: weekdays, daysAhead: $('#days-ahead').value, blockedDates: blocked } })
      .then(function (s) { state.settings = Object.assign({}, state.settings, s); toast('Booking days saved.'); })
      .catch(oops);
  });
  function renderUsers(list) {
    $('#user-list').innerHTML = list.map(function (u) {
      var me = u.username === state.user;
      return '<tr><td data-label="Username"><strong>' + esc(u.username) + '</strong>' + (me ? ' (you)' : '') + '</td>' +
        '<td data-label="Added">' + (u.createdAt ? esc(new Date(u.createdAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })) : '') + '</td>' +
        '<td>' + (me ? '' : '<button class="linkish delete" type="button" data-remove-user="' + esc(u.username) + '">Remove</button>') + '</td></tr>';
    }).join('');
    $$('[data-remove-user]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (!confirm('Remove "' + b.dataset.removeUser + '"? They will no longer be able to log in.')) return;
        api('/users/' + encodeURIComponent(b.dataset.removeUser), { method: 'DELETE' })
          .then(function () { toast('Person removed.'); return api('/users'); })
          .then(renderUsers)
          .catch(oops);
      });
    });
  }
  $('#user-form').addEventListener('submit', function (e) {
    e.preventDefault();
    api('/users', { method: 'POST', body: { username: $('#new-user').value.trim(), password: $('#new-pass').value } })
      .then(function () {
        toast('Person added. They can log in now.');
        $('#new-user').value = '';
        $('#new-pass').value = '';
        return api('/users');
      })
      .then(renderUsers)
      .catch(oops);
  });
  $('#password-form').addEventListener('submit', function (e) {
    e.preventDefault();
    api('/password', { method: 'POST', body: { current: $('#cur-pass').value, next: $('#next-pass').value } })
      .then(function () {
        toast('Password changed.');
        $('#cur-pass').value = '';
        $('#next-pass').value = '';
      })
      .catch(oops);
  });

  updateDirty();
  start();
})();
