// DJ TV Guide for the web. Same idea as the Fire TV app: a TV guide grid with a live preview, full screen,
// favorites, number entry and "last channel". Channels come from Tunarr (an M3U playlist + XMLTV guide).
//
// The page is served next to Tunarr by a small proxy (see deploy/), so Tunarr's /api, /stream and /images are on
// this page's own address. That's what lets a browser play it: no cross-site or https/http mixing.

const $ = id => document.getElementById(id);
const HALF = 30 * 60000;
const FAR = 8.64e15;

// ---------------------------------------------------------------- Saved settings (this browser only)

const store = {
  get(k, d) { try { const v = localStorage.getItem('djtv.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('djtv.' + k, JSON.stringify(v)); },
};
const favs = () => new Set(store.get('favorites', []));
const hidden = () => new Set(store.get('hidden', []));
function toggleIn(name, key) {
  const s = new Set(store.get(name, []));
  const on = !s.delete(key);
  if (on) s.add(key);
  store.set(name, [...s]);
  return on;
}

// ---------------------------------------------------------------- State

const S = {
  channels: [],
  lineup: [],
  focusRow: 0,
  focusTime: Date.now(),
  winStart: floorHalf(Date.now()),
  playing: null,
};

function floorHalf(t) { return t - (t % HALF); }

// ---------------------------------------------------------------- Loading the playlist and guide

const custom = () => (store.get('m3u', '') || '').trim();

function playlistUrl() {
  return custom() || location.origin + '/api/channels.m3u';
}

/** Tunarr writes its own address (e.g. :8000) into links; send those through this page's proxy instead. */
function localize(u) {
  if (!u || custom()) return u;
  try {
    const x = new URL(u, location.href);
    if (x.origin !== location.origin && /^\/(stream|api|images)\//.test(x.pathname)) return location.origin + x.pathname + x.search;
    return x.href;
  } catch { return u; }
}

async function fetchText(u) {
  const r = await fetch(u, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}

const ATTR = /([A-Za-z0-9_-]+)="([^"]*)"/g;
function attrs(line) {
  const m = {};
  for (const a of line.matchAll(ATTR)) m[a[1].toLowerCase()] = a[2].trim();
  return m;
}

function parsePlaylist(text) {
  const out = [];
  let guide = '';
  let pending = null;
  let group = '';
  for (let line of text.split(/\r?\n/)) {
    line = line.trim().replace(/^﻿/, '');
    if (!line) continue;
    if (line.startsWith('#EXTM3U')) {
      const a = attrs(line);
      guide = (a['url-tvg'] || a['x-tvg-url'] || '').split(',')[0];
    } else if (line.startsWith('#EXTINF')) {
      const a = attrs(line);
      const q = line.lastIndexOf('"');
      const comma = line.indexOf(',', Math.max(q, 0));
      pending = {
        name: (comma >= 0 ? line.slice(comma + 1).trim() : '') || a['tvg-name'] || 'Channel',
        tvgId: a['tvg-id'] || a['channel-id'] || '',
        logo: localize(a['tvg-logo'] || ''),
        group: a['group-title'] || '',
        number: parseFloat(a['tvg-chno'] || a['channel-number'] || '') || 0,
        programs: [],
      };
    } else if (line.startsWith('#EXTGRP:')) {
      group = line.slice(8).trim();
    } else if (!line.startsWith('#') && pending) {
      pending.url = localize(line);
      pending.group = pending.group || group;
      pending.key = pending.tvgId || line;
      out.push(pending);
      pending = null;
    }
  }
  let max = 0;
  for (const c of out) max = Math.max(max, c.number);
  for (const c of out) if (!c.number) c.number = ++max;
  out.sort((a, b) => a.number - b.number);
  return { channels: out, guide };
}

function xmltvTime(s) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*([+-]\d{4})?/.exec((s || '').trim());
  if (!m) return 0;
  const tz = m[7] ? `${m[7].slice(0, 3)}:${m[7].slice(3)}` : '';
  return Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${tz || ''}`) || 0;
}

function readGuide(xml, channels) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const byId = new Map();
  const byName = new Map();
  for (const c of channels) {
    if (c.tvgId) { if (!byId.has(c.tvgId)) byId.set(c.tvgId, []); byId.get(c.tvgId).push(c); }
    byName.set(c.name.toLowerCase(), c);
  }
  for (const el of doc.querySelectorAll('channel')) {
    const id = el.getAttribute('id');
    let list = byId.get(id);
    if (!list) {
      for (const dn of el.querySelectorAll('display-name')) {
        const c = byName.get(dn.textContent.trim().toLowerCase());
        if (c && !c.tvgId) { c.tvgId = id; list = [c]; byId.set(id, list); break; }
      }
    }
    const icon = el.querySelector('icon');
    if (list && icon) for (const c of list) if (!c.logo) c.logo = localize(icon.getAttribute('src'));
  }
  const now = Date.now(), from = now - 3 * 3600e3, to = now + 48 * 3600e3;
  const text = (el, tag) => { const x = el.querySelector(tag); return x ? x.textContent.trim() : ''; };
  for (const el of doc.querySelectorAll('programme')) {
    const list = byId.get(el.getAttribute('channel'));
    if (!list) continue;
    const start = xmltvTime(el.getAttribute('start')), stop = xmltvTime(el.getAttribute('stop'));
    if (!start || stop <= start || stop < from || start > to) continue;
    const icon = el.querySelector('icon');
    const p = {
      start, stop,
      title: text(el, 'title') || 'No title',
      sub: text(el, 'sub-title'),
      desc: text(el, 'desc'),
      category: text(el, 'category'),
      poster: icon ? localize(icon.getAttribute('src')) : '',
    };
    for (const c of list) c.programs.push(p);
  }
  for (const c of channels) {
    c.programs.sort((a, b) => a.start - b.start);
    for (let i = 0; i + 1 < c.programs.length; i++) if (c.programs[i].stop > c.programs[i + 1].start) c.programs[i].stop = c.programs[i + 1].start;
    c.programs = c.programs.filter(p => p.stop > p.start);
  }
}

async function load() {
  const { channels, guide } = parsePlaylist(await fetchText(playlistUrl()));
  if (!channels.length) throw new Error('That playlist has no channels in it.');
  let xml = (store.get('xml', '') || '').trim() || guide;
  if (!xml && !custom()) xml = location.origin + '/api/xmltv.xml';
  if (xml) {
    try { readGuide(await fetchText(localize(xml)), channels); } catch { /* channels still work without a guide */ }
  }
  return channels;
}

function lineup() {
  const h = hidden(), f = favs();
  const favOnly = store.get('favOnly', false) && f.size > 0;
  return S.channels.filter(c => !h.has(c.key) && (!favOnly || f.has(c.key)));
}

// ---------------------------------------------------------------- Blocks: a show or a stretch with no guide info

function blockAt(ch, t) {
  const b = { start: -FAR, stop: FAR, p: null };
  if (!ch) return b;
  for (const p of ch.programs) {
    if (p.stop <= t) { b.start = p.stop; continue; }
    if (p.start <= t) return { start: p.start, stop: p.stop, p };
    b.stop = p.start;
    break;
  }
  return b;
}

const at = (ch, t) => blockAt(ch, t).p;
const fmt = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtShort = t => fmt(t).replace(/\s?[AP]M$/i, '');
function left(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  return (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`) + ' left';
}
function el(tag, cls, txt) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt !== undefined) e.textContent = txt;
  return e;
}

// ---------------------------------------------------------------- The guide grid

const rowsEl = $('rows');
const guideEl = $('guide');

function chanW() { return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--chan-w')) || 250; }
function windowMs() { return (window.innerWidth < 760 ? 60 : 120) * 60000; }
function pxPerMs() { return Math.max(1, rowsEl.clientWidth - chanW()) / windowMs(); }
function xOf(t) { return chanW() + (t - S.winStart) * pxPerMs(); }
const current = () => S.lineup[S.focusRow] || null;

function render() {
  const now = Date.now();
  const end = S.winStart + windowMs();
  // Timeline.
  const tl = $('timeline');
  tl.textContent = '';
  tl.append(el('span', 'day', new Date(now).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })));
  for (let t = S.winStart; t < end; t += HALF) {
    const tick = el('span', 'tick', fmt(t));
    tick.style.left = xOf(t) + 'px';
    tl.append(tick);
  }
  // Rows.
  const keep = rowsEl.scrollTop;
  rowsEl.textContent = '';
  if (!S.lineup.length) {
    rowsEl.append(el('div', 'empty', S.channels.length ? 'No channels to show. Settings → Show hidden channels.' : 'No channels yet.'));
    return;
  }
  const f = favs();
  const focusBlock = blockAt(current(), S.focusTime);
  S.lineup.forEach((ch, i) => {
    const row = el('div', 'row' + (i === S.focusRow ? ' focus' : ''));
    row.dataset.i = i;
    const c = el('div', 'chan' + (S.playing && S.playing.key === ch.key ? ' playing' : ''));
    c.append(el('span', 'num', String(ch.number)));
    if (ch.logo) { const img = el('img'); img.loading = 'lazy'; img.alt = ''; img.src = ch.logo; c.append(img); }
    c.append(el('span', 'name', ch.name));
    if (f.has(ch.key)) c.append(el('span', 'star', '★'));
    c.addEventListener('click', () => { focusOn(i, now); pick(); });
    c.addEventListener('contextmenu', e => { e.preventDefault(); menu(ch, e.clientX, e.clientY); });
    row.append(c);
    let t = S.winStart;
    while (t < end) {
      const b = blockAt(ch, t);
      const x1 = Math.max(xOf(Math.max(b.start, S.winStart)), chanW()), x2 = xOf(Math.min(b.stop, end));
      const airing = b.p && b.start <= now && now < b.stop;
      const isFocus = i === S.focusRow && focusBlock.start === b.start && focusBlock.p === b.p;
      const s = el('div', 'show' + (b.p ? '' : ' gap') + (airing ? ' airing' : '') + (isFocus ? ' focus' : ''));
      s.style.left = x1 + 'px';
      s.style.width = Math.max(0, x2 - x1 - 2) + 'px';
      if (x2 - x1 > 30) {
        s.append(el('div', 't', b.p ? (b.start < S.winStart ? '‹ ' : '') + b.p.title : 'No guide info'));
        if (b.p) s.append(el('div', 's', `${fmtShort(b.p.start)} – ${fmtShort(b.p.stop)}${b.p.sub ? '  ·  ' + b.p.sub : ''}`));
      }
      if (airing && !isFocus) { const pr = el('i', 'prog'); pr.style.width = Math.max(0, xOf(now) - x1) + 'px'; s.append(pr); }
      const when = Math.max(b.start, now);
      s.addEventListener('click', () => { focusOn(i, when); if (!b.p || b.start <= now) pick(); });
      s.addEventListener('contextmenu', e => { e.preventDefault(); menu(ch, e.clientX, e.clientY); });
      row.append(s);
      if (b.stop >= FAR) break;
      t = b.stop;
    }
    rowsEl.append(row);
  });
  if (now >= S.winStart && now < end) {
    const line = el('div');
    line.id = 'nowLine';
    line.style.left = xOf(now) + 'px';
    line.style.height = rowsEl.scrollHeight + 'px';
    rowsEl.append(line);
    const dot = el('div');
    dot.id = 'nowDot';
    dot.style.left = xOf(now) + 'px';
    tl.append(dot);
  }
  rowsEl.scrollTop = keep;
  const fr = rowsEl.querySelector('.row.focus');
  if (fr) {
    if (fr.offsetTop < rowsEl.scrollTop) rowsEl.scrollTop = fr.offsetTop;
    else if (fr.offsetTop + fr.offsetHeight > rowsEl.scrollTop + rowsEl.clientHeight) rowsEl.scrollTop = fr.offsetTop + fr.offsetHeight - rowsEl.clientHeight;
  }
}

function focusOn(i, t) {
  S.focusRow = Math.max(0, Math.min(i, S.lineup.length - 1));
  S.focusTime = Math.max(t, Date.now());
  render();
  showInfo();
}

function showInfo() {
  const ch = current();
  if (!ch) return;
  const p = at(ch, S.focusTime);
  $('infoChannel').textContent = `${ch.number}   ${ch.name}`;
  const poster = $('poster');
  if (!p) {
    $('infoTitle').textContent = 'No guide info';
    $('infoTime').textContent = '';
    $('infoDesc').textContent = '';
    poster.hidden = true;
    return;
  }
  const now = Date.now();
  $('infoTitle').textContent = p.title;
  let t = `${fmt(p.start)} – ${fmt(p.stop)}`;
  if (p.start <= now && now < p.stop) t += `   ·   ${left(p.stop - now)}`;
  else if (p.start > now) t += '   ·   later';
  if (p.category) t += `   ·   ${p.category}`;
  $('infoTime').textContent = t;
  $('infoDesc').textContent = p.sub ? p.sub + (p.desc ? ' — ' + p.desc : '') : p.desc;
  if (p.poster) { poster.src = p.poster; poster.hidden = false; poster.onerror = () => { poster.hidden = true; }; } else poster.hidden = true;
}

function setLineup() {
  const key = current() && current().key;
  S.lineup = lineup();
  const i = key ? S.lineup.findIndex(c => c.key === key) : -1;
  S.focusRow = i >= 0 ? i : 0;
  $('allBtn').classList.toggle('off', store.get('favOnly', false) && favs().size > 0);
  $('favBtn').classList.toggle('off', !(store.get('favOnly', false) && favs().size > 0));
  render();
  showInfo();
}

function focusChannel(key) {
  const i = S.lineup.findIndex(c => c.key === key);
  if (i < 0) return false;
  S.winStart = floorHalf(Date.now());
  focusOn(i, Date.now());
  return true;
}

guideEl.addEventListener('keydown', e => {
  if (!S.lineup.length || isFull()) return;
  const now = Date.now();
  const vis = Math.max(1, Math.floor(rowsEl.clientHeight / (rowsEl.querySelector('.row') || { offsetHeight: 60 }).offsetHeight));
  switch (e.key) {
    case 'ArrowUp': if (S.focusRow > 0) S.focusRow--; break;
    case 'ArrowDown': if (S.focusRow < S.lineup.length - 1) S.focusRow++; break;
    case 'PageUp': S.focusRow = Math.max(0, S.focusRow - vis); break;
    case 'PageDown': S.focusRow = Math.min(S.lineup.length - 1, S.focusRow + vis); break;
    case 'ArrowRight': {
      const b = blockAt(current(), S.focusTime);
      if (b.stop >= FAR) break;
      S.focusTime = b.stop;
      const nb = blockAt(current(), S.focusTime);
      if (nb.start >= S.winStart + windowMs() - HALF) S.winStart = Math.max(floorHalf(now), floorHalf(nb.start) - HALF);
      break;
    }
    case 'ArrowLeft': {
      const b = blockAt(current(), S.focusTime);
      if (b.start <= now) { S.focusTime = now; S.winStart = floorHalf(now); break; }
      const pb = blockAt(current(), b.start - 1);
      S.focusTime = Math.max(pb.start, now);
      if (pb.start < S.winStart) S.winStart = Math.max(floorHalf(now), floorHalf(S.focusTime));
      break;
    }
    case 'Enter': case ' ': pick(); break;
    case 'ContextMenu': case 'm': { const r = rowsEl.querySelector('.row.focus .chan').getBoundingClientRect(); menu(current(), r.right, r.top); break; }
    default: return;
  }
  e.preventDefault();
  render();
  showInfo();
});

$('earlier').onclick = () => { S.winStart = Math.max(floorHalf(Date.now()), S.winStart - 3600e3); S.focusTime = Math.max(Date.now(), S.winStart); render(); showInfo(); };
$('later').onclick = () => { S.winStart += 3600e3; S.focusTime = S.winStart; render(); showInfo(); };
$('nowBtn').onclick = () => { S.winStart = floorHalf(Date.now()); S.focusTime = Date.now(); render(); showInfo(); };

/** OK / click: play in the preview; on the channel already playing, go full screen. */
function pick() {
  const ch = current();
  if (!ch) return;
  if (S.playing && S.playing.key === ch.key) full(true);
  else tune(ch);
}

// ---------------------------------------------------------------- Player

const video = $('video');
const stage = $('stage');
let hls = null;
let retries = 0;
let retryTimer = 0;

function stop() {
  clearTimeout(retryTimer);
  if (hls) { hls.destroy(); hls = null; }
  video.removeAttribute('src');
  video.load();
}

function busy(on) { $('spinner').hidden = !on; }
function msg(text) { $('stageMsg').textContent = text || ''; $('stageMsg').hidden = !text; }

function tune(ch, force) {
  if (!force && S.playing && S.playing.key === ch.key) return;
  stop();
  if (!S.playing || S.playing.key !== ch.key) {
    const last = store.get('last', '');
    if (last && last !== ch.key) store.set('previous', last);
    store.set('last', ch.key);
  }
  S.playing = ch;
  retries = force ? retries : 0;
  msg('');
  busy(true);
  const u = ch.url;
  const isHls = /m3u8|hls/i.test(u);
  if (isHls && window.Hls && Hls.isSupported()) {
    hls = new Hls({
      // Tunarr makes the video as you watch; give it time instead of giving up.
      manifestLoadingTimeOut: 60000, manifestLoadingMaxRetry: 6,
      levelLoadingTimeOut: 60000, levelLoadingMaxRetry: 8,
      fragLoadingTimeOut: 60000, fragLoadingMaxRetry: 8,
      liveSyncDurationCount: 3, liveMaxLatencyDurationCount: 12,
    });
    hls.on(Hls.Events.ERROR, (_, d) => {
      if (!d.fatal) return;
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
      problem();
    });
    hls.loadSource(u);
    hls.attachMedia(video);
  } else {
    video.src = u;   // Safari / iPhone play HLS themselves
  }
  play();
  render();
  if (isFull()) banner();
}

function problem() {
  busy(false);
  msg(retries < 5 ? 'Reconnecting…' : "This channel isn't coming in right now. Still trying…");
  retries++;
  const ch = S.playing;
  retryTimer = setTimeout(() => { if (S.playing === ch) tune(ch, true); }, 3000);
}

function play() {
  const p = video.play();
  if (p && p.catch) {
    p.catch(() => {
      // Browsers only start sound after a click; start muted and offer the sound button.
      video.muted = true;
      $('unmute').hidden = false;
      video.play().catch(() => {});
    });
  }
}

video.addEventListener('playing', () => { busy(false); msg(''); retries = 0; });
video.addEventListener('waiting', () => busy(true));
video.addEventListener('error', () => { if (S.playing && !hls) problem(); });
video.addEventListener('dblclick', () => full(!isFull()));
$('unmute').onclick = () => { video.muted = false; $('unmute').hidden = true; play(); };

// ---------------------------------------------------------------- Full screen

const isFull = () => document.fullscreenElement === stage || stage.classList.contains('full');

function full(on) {
  if (on) {
    if (video.muted && !$('unmute').hidden) { video.muted = false; $('unmute').hidden = true; }   // going full screen is a click: sound on
    if (stage.requestFullscreen) stage.requestFullscreen().catch(() => stage.classList.add('full'));
    else stage.classList.add('full');
    banner();
  } else {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    stage.classList.remove('full');
    $('banner').hidden = true;
    guideEl.focus();
    if (S.playing) focusChannel(S.playing.key);
  }
}
$('fullBtn').onclick = () => full(true);
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && stage.classList.contains('full') === false) full(false); });

let bannerTimer = 0;
function banner() {
  const ch = S.playing;
  if (!ch) return;
  const now = Date.now();
  $('bChannel').textContent = `${ch.number}   ${ch.name}`;
  $('bLogo').src = ch.logo || 'img/logo.png';
  const p = at(ch, now);
  if (!p) {
    $('bTitle').textContent = ch.name;
    $('bTime').textContent = 'No guide info';
    $('bBar').style.width = '0';
    $('bNext').textContent = '';
  } else {
    $('bTitle').textContent = p.title + (p.sub ? '  ·  ' + p.sub : '');
    $('bTime').textContent = `${fmt(p.start)} – ${fmt(p.stop)}   ·   ${left(p.stop - now)}`;
    $('bBar').style.width = (100 * (now - p.start) / (p.stop - p.start)) + '%';
    const n = ch.programs[ch.programs.indexOf(p) + 1];
    $('bNext').textContent = n ? `Next   ${fmt(n.start)}   ${n.title}` : '';
  }
  $('banner').hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { $('banner').hidden = true; }, 5000);
}

function step(by) {
  if (!S.lineup.length) return;
  let i = S.lineup.findIndex(c => S.playing && c.key === S.playing.key);
  i = i < 0 ? 0 : (i + by + S.lineup.length) % S.lineup.length;
  tune(S.lineup[i]);
}

function lastChannel() {
  const prev = S.channels.find(c => c.key === store.get('previous', ''));
  if (prev) tune(prev); else toast('No other channel watched yet');
}

// ---------------------------------------------------------------- Keys everywhere: numbers, full screen

let typed = '';
let typedTimer = 0;
document.addEventListener('keydown', e => {
  if (e.target.closest && e.target.closest('dialog, input')) return;
  if (/^[0-9]$/.test(e.key)) {
    typed = (typed.length >= 5 ? '' : typed) + e.key;
    $('number').textContent = typed;
    $('number').hidden = false;
    clearTimeout(typedTimer);
    typedTimer = setTimeout(() => {
      $('number').hidden = true;
      const n = parseInt(typed, 10);
      typed = '';
      const ch = S.channels.find(c => c.number === n);
      if (!ch) { toast(`No channel ${n}`); return; }
      if (isFull()) tune(ch);
      else { if (!focusChannel(ch.key)) toast(`Channel ${n} is hidden or not in Favorites`); else tune(ch); }
    }, 1500);
    e.preventDefault();
    return;
  }
  if (isFull()) {
    const k = e.key;
    if (k === 'ArrowUp' || k === 'PageUp' || k === 'ChannelUp') step(1);
    else if (k === 'ArrowDown' || k === 'PageDown' || k === 'ChannelDown') step(-1);
    else if (k === 'ArrowLeft') lastChannel();
    else if (k === 'ArrowRight' || k === 'i' || k === 'Enter') banner();
    else if (k === 'Escape' || k === 'Backspace' || k === 'f') full(false);
    else return;
    e.preventDefault();
    return;
  }
  if (e.key === 'f' && S.playing) { full(true); e.preventDefault(); }
});

// ---------------------------------------------------------------- Menu, toast, settings

function closeMenu() { $('menu').hidden = true; }
function menu(ch, x, y) {
  const m = $('menu');
  m.textContent = '';
  m.append(el('div', 'head', `${ch.number}  ${ch.name}`));
  const fav = favs().has(ch.key);
  const add = (label, fn) => { const b = el('button', '', label); b.onclick = () => { closeMenu(); fn(); }; m.append(b); };
  add('Watch full screen', () => { tune(ch); full(true); });
  add(fav ? 'Remove from Favorites' : 'Add to Favorites', () => {
    toggleIn('favorites', ch.key);
    if (!favs().size) store.set('favOnly', false);
    toast(fav ? 'Removed from Favorites' : 'Added to Favorites');
    setLineup();
  });
  add('Hide this channel', () => { toggleIn('hidden', ch.key); toast(`${ch.name} is hidden. Settings → Show hidden channels brings it back.`); setLineup(); });
  m.hidden = false;
  m.style.left = Math.min(x, innerWidth - 240) + 'px';
  m.style.top = Math.min(y, innerHeight - 180) + 'px';
  m.querySelector('button').focus();
}
document.addEventListener('click', e => { if (!e.target.closest('#menu')) closeMenu(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });

let toastTimer = 0;
function toast(t) {
  $('toast').textContent = t;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}

$('allBtn').onclick = () => { store.set('favOnly', false); setLineup(); guideEl.focus(); };
$('favBtn').onclick = () => {
  if (!favs().size) { toast('No favorites yet. Right-click a channel (or press M) to add it.'); return; }
  store.set('favOnly', true);
  setLineup();
  guideEl.focus();
};

const dlg = $('settings');
$('setBtn').onclick = () => {
  $('m3uIn').value = store.get('m3u', '');
  $('xmlIn').value = store.get('xml', '');
  $('startIn').checked = store.get('startOnLast', true);
  dlg.showModal();
};
$('setCancel').onclick = () => dlg.close();
$('setSave').onclick = () => {
  const changed = $('m3uIn').value.trim() !== store.get('m3u', '') || $('xmlIn').value.trim() !== store.get('xml', '');
  store.set('m3u', $('m3uIn').value.trim());
  store.set('xml', $('xmlIn').value.trim());
  store.set('startOnLast', $('startIn').checked);
  dlg.close();
  if (changed) { stop(); S.playing = null; start(); }
};
$('showHidden').onclick = () => { store.set('hidden', []); setLineup(); toast('All channels are showing again.'); };
$('refresh').onclick = () => { dlg.close(); refresh(true); };

// ---------------------------------------------------------------- Start

async function refresh(loud) {
  try {
    const keep = S.playing && S.playing.key;
    S.channels = await load();
    if (keep) S.playing = S.channels.find(c => c.key === keep) || S.playing;
    setLineup();
    if (loud) toast('Guide refreshed');
  } catch (e) {
    if (loud || !S.channels.length) {
      $('infoTitle').textContent = "Can't load your channels";
      $('infoDesc').textContent = `${e.message || e}. Check that Tunarr is on, or the playlist link in Settings.`;
    }
  }
}

async function start() {
  $('infoTitle').textContent = 'Loading channels…';
  await refresh(false);
  if (!S.channels.length) return;
  const last = S.channels.find(c => c.key === store.get('last', ''));
  if (last && focusChannel(last.key) && store.get('startOnLast', true)) tune(last);
  guideEl.focus();
}

function tickClock() { $('clock').textContent = fmt(Date.now()); }
tickClock();
setInterval(() => {
  tickClock();
  const now = Date.now();
  if (S.winStart + HALF <= floorHalf(now)) S.winStart = floorHalf(now);
  if (S.focusTime < now) S.focusTime = now;
  if (!isFull() && S.lineup.length) render();
}, 30000);
setInterval(() => refresh(false), 60 * 60000);
addEventListener('resize', () => render());
start();
