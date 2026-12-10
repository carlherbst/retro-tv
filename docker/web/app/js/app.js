// Retro TV guide viewer: the guide grid, the three screens (guide, full
// window, show details) and every way of steering them.
//
// One rule runs through all of it: there is a single <video>, playing the
// channel being watched. Browsing the guide never touches it. (A web
// channel shows its page in the same box instead; see js/web.js.)

import { HALF_HOUR, loadGuide, cellAt, programmeAt } from './data.js';
import { Player } from './player.js';
import { Warmer } from './warm.js';
import { BarWatcher } from './bars.js';
import { SETTINGS, getSetting, cycleSetting, setSetting } from './settings.js';
import { applyTheme, THEMES } from './themes.js';
import { showSplash, isSplashShowing } from './splash.js';
import { loadWebChannels, WebScreen } from './web.js';
import { loadTracker, Beacon } from './beacon.js';
import { Idle, loadIdleConfig } from './idle.js';

const $ = id => document.getElementById(id);
const el = {
  stage: $('stage'), previewFrame: $('previewFrame'), previewMsg: $('previewMsg'),
  info: $('info'), infoCh: $('infoCh'), infoTitle: $('infoTitle'), infoEp: $('infoEp'),
  infoTime: $('infoTime'), infoPlot: $('infoPlot'), infoPlotText: $('infoPlotText'),
  grid: $('grid'), clock: $('clock'), timebar: $('timebar'), chans: $('chans'), rows: $('rows'),
  nowTick: $('nowTick'), gridMsg: $('gridMsg'),
  details: $('details'), detPoster: $('detPoster'), detMeta: $('detMeta'), detText: $('detText'),
  detWatch: $('detWatch'), detBack: $('detBack'),
  cog: $('cog'), settings: $('settings'), setRows: $('setRows'), setHelp: $('setHelp'), setClose: $('setClose'),
  themePick: $('themePick'), tpGrid: $('tpGrid'), tpHelp: $('tpHelp'),
  poweroff: $('poweroff'),
  screen: $('screen'), video: $('video'), tuning: $('tuning'),
  banner: $('banner'), banCh: $('banCh'), banClock: $('banClock'), banTitle: $('banTitle'),
  banEp: $('banEp'), banTime: $('banTime'), banFill: $('banFill'),
  banGuide: $('banGuide'), banDown: $('banDown'), banUp: $('banUp'), banMute: $('banMute'), banFull: $('banFull'),
  osd: $('osd'),
};

// ?tv forces the plain 640x480 layout, whatever the window's shape, and
// hides the pointer (the Pi box: a television, no mouse).
const TV_MODE = new URLSearchParams(location.search).has('tv');
document.body.classList.toggle('tv', TV_MODE);
// The pointer hides after a few seconds without movement, and comes back when
// the mouse moves: on a screen with a mouse plugged in (a Pi box with a keyboard
// and mouse, a desktop) it is there when used and out of the picture otherwise.
// The class sits on <html> so the margins outside the scaled page are covered too.
{
  const IDLE_MS = 3000;
  const root = document.documentElement;
  let idleTimer = 0, lastX = -1, lastY = -1;
  const idle = () => root.classList.add('pointer-idle');
  root.classList.add('pointer-idle');
  window.addEventListener('pointermove', e => {
    // Ignore the synthetic "moves" some browsers send when the page under a
    // still pointer changes (a new guide row, a channel change).
    if (e.screenX === lastX && e.screenY === lastY) return;
    lastX = e.screenX; lastY = e.screenY;
    root.classList.remove('pointer-idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(idle, IDLE_MS);
  }, { passive: true });
}
// ?screen=4:3 says the screen shows the whole window as 4:3 whatever its pixel
// count (the Pi's composite output is 720×480 pixels on a 4:3 tube). The page
// is then laid out for square pixels and stretched to the real width.
const SCREEN_SHAPE = (() => {
  const m = /^(\d+):(\d+)$/.exec(new URLSearchParams(location.search).get('screen') || '');
  return m && +m[2] ? +m[1] / +m[2] : 0;
})();
// ?watch starts a visit in the picture instead of the guide: once the splash
// is gone, the channel watched last time (the first one on a first visit)
// plays in the full window, with no key to press (a screen on a wall). With a
// channel number, ?watch=5 starts on that channel when the guide has it.
const START_WATCH = new URLSearchParams(location.search).has('watch');
const START_NUM = (new URLSearchParams(location.search).get('watch') || '').trim();
const LAST_CHANNEL_KEY = 'retro-tv.last-channel';
const REFRESH_MS = 15 * 60 * 1000;       // re-read the listings this often
const HIDDEN_STOP_MS = 5 * 60 * 1000;    // stop streaming in a tab hidden this long
const BEACON_MAX_IDLE_S = 30 * 86400;    // the tracker takes idle seconds up to this (MAX_IDLE)
const BANNER_MS = 4000;
const SURF_MS = 30 * 1000;               // warm-up ends this long after the last flip
const SURF_SETTLE_MS = 3000;             // warm the next channel once the viewer has stayed this long
const ROW = 29;                          // a 27 px row and its 2 px line
const NARROW = 30;                       // cells narrower than this get no label
const EP_ROOM = 110;                     // cells narrower than this leave the episode number to the panel
const EP_KEEP = 0.6;                     // ...and so does a cell where less than this share of the title would show

const S = {
  channels: [],
  hasHd: false,                // the server has HD twins
  dataEnd: 0,
  loadedAt: 0,
  loading: false,
  mode: 'guide',               // 'guide' | 'full' | 'details' | 'settings' | 'themes'
  tpIndex: 0,                  // highlighted tile in the theme picker
  setRow: 0,                   // highlighted row on the settings screen
  net: null,                   // how the Pi box is on the network, from /pi/net (null elsewhere)
  box: false,                  // running on the Pi box (it answered /pi/theme or /pi/net): offers Power off
  powerArmed: 0,               // timer while "Power off" waits for its second press
  focusCh: 0,                  // index into channels
  focusTime: Date.now(),       // the time position of the highlight
  winStart: floorHalf(Date.now()),
  rowTop: 0,                   // first channel row on screen
  tunedId: null,               // id of the channel being watched
  banBtn: 0,                   // highlighted button on the channel bar
  L: null,                     // current layout numbers
};

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
function floorHalf(t) { return Math.floor(t / HALF_HOUR) * HALF_HOUR; }

// ---- Time text ---------------------------------------------------------
// Listings carry their own UTC offset; everything is shown in the
// viewer's own time zone and clock style.

const timeFmt = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat([], { weekday: 'short' });
const fmtTime = t => timeFmt.format(t);
function fmtRange(a, b) {
  try { return timeFmt.formatRange(a, b); } catch { return `${fmtTime(a)} – ${fmtTime(b)}`; }
}

// ---- Layout --------------------------------------------------------------
// The guide is designed at 640x480. Wider windows get more time columns,
// taller ones more channel rows, upright phones a stacked version. The
// result is then scaled as one piece to fit the window.

function computeLayout() {
  let vw = window.innerWidth;
  const vh = window.innerHeight;
  // Non-square pixels: lay out as if the window were SCREEN_SHAPE wide, and
  // stretch the page (applyLayout) by the difference.
  const stretch = SCREEN_SHAPE ? (vw / vh) / SCREEN_SHAPE : 1;
  vw /= stretch;
  const aspect = vw / vh;
  let W, H, portrait = false;
  if (TV_MODE) { W = 640; H = 480; }
  else if (aspect >= 4 / 3) { H = 480; W = Math.min(854, Math.round(H * aspect)); }
  else if (aspect >= 0.8) { W = 640; H = Math.min(800, Math.round(W / aspect)); }
  else { portrait = true; W = 360; H = clamp(Math.round(W / aspect), 560, 820); }

  const scale = Math.min(vw / W, vh / H);
  const L = { W, H, portrait, scale, stretch, ox: (vw - W * scale) / 2, oy: (vh - H * scale) / 2 };
  if (portrait) {
    L.pv = { x: 8, y: 8, w: 344, h: 259 };
    L.info = { x: 8, y: 272, w: 344, h: 152 };
    L.gridTop = 430; L.chanW = 100; L.slots = 2;
  } else {
    L.pv = { x: 8, y: 8, w: 256, h: 193 };
    L.info = { x: 274, y: 8, w: W - 282, h: 194 };
    L.gridTop = 210; L.chanW = 126; L.slots = Math.max(3, Math.round((W - 128) / 171));
  }
  L.timeX = L.chanW + 2;
  L.timeW = W - L.timeX;
  L.rows = Math.max(1, Math.floor((H - L.gridTop - ROW) / ROW));
  L.gridH = ROW * (L.rows + 1);
  L.span = L.slots * HALF_HOUR;

  // The picture's home when it fills the window: the largest box of the
  // stream's shape (4:3, or 16:9 for an HD stream).
  const shape = pictureShape();
  L.bw = Math.min(vw, vh * shape);
  L.bh = L.bw / shape;
  L.bx = (vw - L.bw) / 2;
  L.by = (vh - L.bh) / 2;
  L.u = L.bh / 480;
  L.vw = vw; L.vh = vh;

  // The channel bar and messages never grow past their design size with
  // the picture, so on a big screen they stay a slim strip. On a touch
  // screen they grow a little for fingers, as far as the window's width
  // allows, but never take over a short window (a phone held sideways).
  // The buttons' floor on touch is in the CSS.
  const finger = window.matchMedia('(pointer: coarse)').matches ? 1.25 : 1;
  L.b = Math.max(Math.min(L.u, 1), Math.min(finger, vw / 400, vh / 420));
  // Too narrow for programme, clock and buttons side by side: stack them.
  L.narrow = L.bw < 720 * L.b;
  return L;
}

function px(node, box) {
  for (const k in box) node.style[k] = `${box[k]}px`;
}

function applyLayout() {
  const L = S.L = computeLayout();
  // The whole page is stretched for non-square pixels (see computeLayout); every
  // fixed-position element then measures against the body's logical size.
  document.body.style.width = L.stretch === 1 ? '' : `${L.vw}px`;
  document.body.style.transform = L.stretch === 1 ? '' : `scale(${L.stretch.toFixed(5)}, 1)`;
  const root = document.documentElement.style;
  root.setProperty('--u', `${L.u}px`);
  root.setProperty('--b', `${L.b}px`);
  px(el.stage, { width: L.W, height: L.H });
  el.stage.style.transform = `translate(${L.ox}px, ${L.oy}px) scale(${L.scale})`;
  px(el.previewFrame, { left: L.pv.x, top: L.pv.y, width: L.pv.w, height: L.pv.h });
  px(el.info, { left: L.info.x, top: L.info.y, width: L.info.w, height: L.info.h });
  px(el.grid, { top: L.gridTop, width: L.W, height: L.gridH });
  px(el.details, { top: L.gridTop });
  px(el.settings, { top: L.gridTop });
  px(el.themePick, { top: L.gridTop });
  px(el.cog, { left: L.info.x + L.info.w - 28, top: L.info.y - 3 });
  px(el.clock, { left: 0, top: 2, width: L.chanW });
  px(el.gridMsg, { top: 2 + ROW });

  px(el.screen, { left: L.bx, top: L.by, width: L.bw, height: L.bh });
  // The channel bar spans the picture and is locked to its bottom edge:
  // over the picture, or just under it when the window has room there.
  const margin = Math.min(24 * L.b, L.bw * 0.04);
  const below = L.vh - L.by - L.bh;
  const roomBelow = below >= (L.narrow ? 150 : 100) * L.b;
  el.banner.classList.toggle('narrow', L.narrow);
  px(el.banner, { left: L.bx, width: L.bw });
  el.banner.style.top = roomBelow ? `${L.by + L.bh}px` : 'auto';
  el.banner.style.bottom = roomBelow ? 'auto' : `${below}px`;
  fullLabel();
  px(el.osd, { top: L.by + margin, right: L.vw - L.bx - L.bw + margin });
  // The sleep timer's screens cover the window; --iu is a 640x480 pixel.
  const sleepBox = $('idle');
  if (sleepBox) px(sleepBox, { width: L.vw, height: L.vh });
  root.setProperty('--iu', `${Math.min(L.vw / 640, L.vh / 480)}px`);
  placeScreen(false);
}

// Put the picture in the corner box (guide, details) or its full-window
// home. Same element, moved with a transform so the stream never restarts.
function placeScreen(animate) {
  const L = S.L;
  el.screen.classList.toggle('anim', animate);
  if (S.mode === 'full') {
    el.screen.style.transform = 'translate(0px, 0px) scale(1)';
    return;
  }
  // Fit the picture inside the corner box, centered (an HD picture is
  // wider than the box and sits between black bars there).
  const iw = (L.pv.w - 4) * L.scale, ih = (L.pv.h - 4) * L.scale;
  const k = Math.min(iw / L.bw, ih / L.bh);
  const x = L.ox + (L.pv.x + 2) * L.scale + (iw - L.bw * k) / 2;
  const y = L.oy + (L.pv.y + 2) * L.scale + (ih - L.bh * k) / 2;
  el.screen.style.transform = `translate(${x - L.bx}px, ${y - L.by}px) scale(${k})`;
}

// ---- Standard or HD ----------------------------------------------------------
// With the HD setting on, the viewer asks for a channel's HD twin where
// it has one. Nothing else changes: same guide, names and numbers.

// If HD could not keep up on this connection (player.js reports it), the
// viewer drops to Standard for a while, then tries HD again on the next tune.
const SLOW_SD_MS = 10 * 60 * 1000;
let sdUntil = 0;
const slowNow = () => Date.now() < sdUntil;
const wantHd = () => S.hasHd && getSetting('quality') === 'hd' && !slowNow();
const streamOf = ch => ({ num: wantHd() && ch.hd ? ch.hd : ch.num, hd: wantHd() && !!ch.hd });
function pictureShape() {
  const ch = S.channels.find(c => c.id === S.tunedId);
  return ch && !ch.web && wantHd() && ch.hd ? 16 / 9 : 4 / 3;
}
// The box's "Power off" is an action row at the end of the list, not a stored setting.
const POWER_ROW = {
  id: 'power', label: 'Power', action: true,
  options: [['off', 'Power off', 'Shuts the box down safely. Press twice. Unplug it once the green light has gone out; plugging it back in starts it.']],
};
const shownSettings = () => SETTINGS.filter(s => s.id !== 'quality' || S.hasHd).concat(S.box ? [POWER_ROW] : []);

// ---- Where the highlight and the time window may be ----------------------

const minWin = () => floorHalf(Date.now());
function maxWin() {
  return Math.max(minWin(), floorHalf(S.dataEnd - 1) - (S.L.slots - 1) * HALF_HOUR);
}

function clampState() {
  const n = S.channels.length;
  if (!n) return;
  S.winStart = clamp(S.winStart, minWin(), maxWin());
  S.focusTime = clamp(S.focusTime, S.winStart, S.winStart + S.L.span - 1);
  S.focusCh = clamp(S.focusCh, 0, n - 1);
  if (S.focusCh < S.rowTop) S.rowTop = S.focusCh;
  if (S.focusCh >= S.rowTop + S.L.rows) S.rowTop = S.focusCh - S.L.rows + 1;
  S.rowTop = clamp(S.rowTop, 0, Math.max(0, n - S.L.rows));
}

const focusChannel = () => S.channels[S.focusCh];
const focusCell = () => cellAt(focusChannel(), S.focusTime);
const tunedChannel = () => S.channels.find(c => c.id === S.tunedId) || null;

// ---- Drawing the guide ---------------------------------------------------

function cellNode(cls, text, left, top, width) {
  const node = document.createElement('div');
  node.className = `cell ${cls}`;
  node.textContent = text;
  px(node, { left, top, width });
  return node;
}

function cellLabel(cell) {
  return cell.items.length > 1 ? `${cell.title} · ${cell.items.length} shorts` : cell.title;
}

// The season and episode of a programme ("S01E02"), when the setting is on.
const epCode = p => (p && getSetting('epnum') === 'on' ? p.ep : '');

// The panel's and the bar's second line: episode number, then the
// episode's name (or a film's year).
function epLine(p) {
  return [epCode(p), p.sub ? `"${p.sub}"` : (p.movie && p.year ? p.year : '')].filter(Boolean).join(' · ');
}

function renderGrid() {
  const L = S.L, t0 = S.winStart, t1 = t0 + L.span, now = Date.now();
  const x = t => L.timeX + Math.round((t - t0) / L.span * L.timeW);

  el.clock.textContent = `${dayFmt.format(now)} ${fmtTime(now)}`;

  const bar = document.createDocumentFragment();
  for (let i = 0; i < L.slots; i++) {
    const a = t0 + i * HALF_HOUR, left = x(a), right = x(a + HALF_HOUR);
    bar.append(cellNode('slot', fmtTime(a), left, 2, right - left - (i < L.slots - 1 ? 2 : 0)));
  }
  el.timebar.replaceChildren(bar);

  const chans = document.createDocumentFragment(), rows = document.createDocumentFragment();
  for (let r = 0; r < L.rows; r++) {
    const ci = S.rowTop + r, ch = S.channels[ci];
    if (!ch) break;
    const y = 2 + ROW * (r + 1), focused = ci === S.focusCh;
    const name = cellNode('chan', `${ch.num} ${ch.name}`, 0, y, L.chanW);
    name.dataset.ci = ci;
    name.classList.toggle('sel', focused);
    name.classList.toggle('playing', ch.id === S.tunedId);
    chans.append(name);

    for (let t = t0; t < t1;) {
      const cell = cellAt(ch, t);
      const start = Math.max(cell.start, t0), stop = Math.min(cell.stop, t1);
      const left = x(start), width = x(stop) - left - (stop < t1 ? 2 : 0);
      if (width >= 2) {
        // The episode number goes after the title and is never cut: a long
        // title gives way first. A small cell leaves it to the panel.
        const code = cell.items.length === 1 && width >= EP_ROOM ? epCode(cell.items[0]) : '';
        const node = cellNode('show', code ? '' : cellLabel(cell), left, y, width);
        if (code) {
          const title = document.createElement('span'), ep = document.createElement('span');
          title.className = 'name';
          title.textContent = cell.title;
          ep.className = 'num';
          ep.textContent = code;
          node.classList.add('with-ep');
          node.append(title, ep);
        }
        node.dataset.ci = ci;
        node.dataset.t = start;
        node.classList.toggle('none', !!cell.gap);
        node.classList.toggle('narrow', width < NARROW);
        node.classList.toggle('sel', focused && S.focusTime >= cell.start && S.focusTime < cell.stop);
        rows.append(node);
      }
      if (!(stop > t)) break;
      t = stop;
    }
  }
  el.chans.replaceChildren(chans);
  el.rows.replaceChildren(rows);
  // A number that would leave too little of a long title (a wide theme
  // font, the small TV layout) gives way: the cell shows the title alone.
  // A title cut by only a little keeps its number. All the cells are
  // measured before any is changed, so the page is laid out once, not once
  // per cell: the grid redraws on every row move, many times a second
  // while Up or Down is held, and the Pi box has little to spare.
  const cramped = [...el.rows.querySelectorAll('.with-ep')].filter(node => {
    const name = node.firstChild;
    return name.scrollWidth > name.clientWidth && name.clientWidth < EP_KEEP * name.scrollWidth;
  });
  for (const node of cramped) {
    node.classList.remove('with-ep');
    node.textContent = node.firstChild.textContent;
  }

  const tick = now >= t0 && now < t1;
  el.nowTick.hidden = !tick;
  if (tick) px(el.nowTick, { left: Math.min(x(now), L.W - 2), top: 2 });
}

// Lines for the panel beside the picture, for one grid cell.
function describe(cell) {
  const one = cell.items.length === 1 ? cell.items[0] : null;
  const rating = (one || cell.items[0] || {}).rating;
  let ep = '', plot = '';
  if (one) {
    ep = epLine(one);
    plot = one.desc;
  } else if (cell.items.length) {
    ep = `${cell.items.length} shorts`;
    plot = cell.items.map(p => p.sub || p.title).join(' · ');
  }
  const timed = Number.isFinite(cell.start) && Number.isFinite(cell.stop);
  const time = timed ? fmtRange(cell.start, cell.stop) + (rating ? ` · ${rating}` : '') : '';
  return { title: cell.title, ep, time, plot };
}

function renderInfo() {
  const ch = focusChannel();
  if (!ch) return;
  const d = describe(focusCell());
  el.infoCh.textContent = `Ch ${ch.num} · ${ch.name}`;
  el.infoTitle.textContent = d.title;
  el.infoEp.textContent = d.ep;
  el.infoTime.textContent = d.time;
  // The details screen shows the full description below, so not here too.
  el.infoPlotText.textContent = S.mode === 'details' ? '' : d.plot;
  // Show only whole lines of the description.
  const lines = Math.max(1, Math.floor(el.infoPlot.clientHeight / 18));
  el.infoPlotText.style.setProperty('--lines', lines);
}

function render() {
  if (!S.channels.length) return;
  clampState();
  renderGrid();
  renderInfo();
  if (S.mode === 'details') fillDetails();
  if (S.mode === 'settings') renderSettings();   // measures itself again (a new size, a theme's font)
}

// ---- Show details ---------------------------------------------------------

function fillDetails() {
  const cell = focusCell();
  const one = cell.items.length === 1 ? cell.items[0] : null;
  const first = cell.items[0];
  const meta = [];
  if (one) {
    const genres = one.cats.filter(c => c !== 'Series' && c !== 'Movie').slice(0, 3).join(', ');
    meta.push(epCode(one), one.year, one.rating, genres);
  } else if (first) {
    meta.push(`${cell.items.length} shorts`, first.rating);
  }
  el.detMeta.textContent = meta.filter(Boolean).join(' · ');

  if (one) {
    el.detText.textContent = one.desc || 'No description.';
  } else {
    const body = document.createDocumentFragment();
    for (const p of cell.items) {
      const head = document.createElement('b');
      head.textContent = `${fmtTime(p.start)}  ${p.sub || p.title}`;
      body.append(head, `\n${p.desc || ''}\n\n`);
    }
    el.detText.replaceChildren(body);
  }

  const poster = first && first.poster;
  el.detPoster.hidden = !poster;
  if (poster && el.detPoster.getAttribute('src') !== poster) el.detPoster.src = poster;
}

function openDetails() {
  if (!S.channels.length || focusCell().gap) return;
  S.mode = 'details';
  el.details.hidden = false;
  el.detText.scrollTop = 0;
  render();
}

function closeDetails() {
  S.mode = 'guide';
  el.details.hidden = true;
  render();
}

// ---- Watching -------------------------------------------------------------

const SOUND_HINT = 'Sound is off: press a key or click';
let autoMuted = false;

let playerStateHook = () => {};          // set once the watch beacon exists (below)

const player = new Player(el.video, {
  onState(state, ch) {
    playerStateHook(state);
    const text = {
      tuning: ch && `Tuning to ${ch.num} ${ch.name}…`,
      error: 'Channel unavailable, retrying…',
      unsupported: 'This browser cannot play the channels',
    }[state];
    el.tuning.hidden = !text;
    el.tuning.textContent = text || '';
  },
  // The browser refused sound before the first key press or click.
  onMuted(muted) {
    autoMuted = muted;
    el.banMute.textContent = muted ? 'Unmute' : 'Mute';
    if (muted) showOsd(SOUND_HINT, 0);
    else hideOsd();
  },
  // HD cannot keep up on this connection: switch to Standard for a while.
  onSlow(ch) {
    if (!ch || ch !== player.channel) return;
    sdUntil = Date.now() + SLOW_SD_MS;
    stopSurf();
    bars.reset();
    applyLayout();
    player.tune(ch, { warm: true, stream: ch.num });
    showOsd('Slow connection: switched to Standard', 5000);
  },
});

// ?debug: expose the player (rtvPlayer.stats() in the console) and show a
// small panel with what the viewer sees: padding, and the "Fill the
// screen" bar finder's view of the frames. For diagnosing a browser.
if (new URLSearchParams(location.search).has('debug')) {
  window.rtvPlayer = player;
  const panel = document.createElement('pre');
  panel.id = 'debugPanel';
  panel.style.cssText = 'position:fixed;left:4px;top:4px;z-index:9;margin:0;padding:6px 8px;max-width:96vw;'
    + 'background:rgba(0,0,0,.78);color:#9f9;font:11px/1.35 monospace;white-space:pre-wrap;pointer-events:none';
  document.body.append(panel);
  setInterval(() => {
    window.rtvBars = bars;
    const v = el.video, st = player.stats(), b = bars.last, fs = document.fullscreenElement || document.webkitFullscreenElement;
    const ago = b.at ? ((Date.now() - b.at) / 1000).toFixed(1) + 's ago' : 'never';
    panel.textContent = [
      navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 110),
      `mode ${S.mode} · picture ${getSetting('picture')} · quality ${getSetting('quality')} · stream ${player.stream || '-'} · ${player.state}`,
      `window ${innerWidth}x${innerHeight} · visual ${visualViewport ? Math.round(visualViewport.width) + 'x' + Math.round(visualViewport.height) : '-'} · fullscreen ${fs ? fs.id || fs.tagName : 'no'} · dpr ${devicePixelRatio}`,
      `video ${v.videoWidth}x${v.videoHeight} · box ${Math.round(S.L.bw)}x${Math.round(S.L.bh)} · transform ${v.style.transform || 'none'}`,
      `bars: ${b.outcome} (${ago}) · lit ${(b.lit * 100).toFixed(0)}% · max ${b.max ?? '-'} · box ${b.box ? `${b.box.left}-${b.box.right} x ${b.box.top}-${b.box.bottom} of 64x48` : '-'}`,
      `bars found x ${bars.bars.x.toFixed(3)} y ${bars.bars.y.toFixed(3)} · method ${bars.method} · watcher ${bars.timer ? 'running' : 'stopped'}`,
      `padding: latency ${st.latency == null ? '-' : st.latency.toFixed(1) + 's'} · queued ${st.buffered.toFixed(1)}s · speed ${st.rate} · bw ${st.bandwidth ? (st.bandwidth / 1e6).toFixed(1) + ' Mbps' : '-'}`,
    ].join('\n');
  }, 500);
}

// Web channels: the page shows in the picture's box instead of the video.
const webChannels = loadWebChannels();
const web = new WebScreen(el.screen, el.tuning, {
  onLoad() { if (tunedChannel() && tunedChannel().web) el.tuning.hidden = true; },
});

// A real key press or click is what browsers want before they allow sound.
function wake() {
  if (autoMuted) player.unmute();
  web.wake();
}

function setMode(mode) {
  S.mode = mode;
  document.body.classList.toggle('full', mode === 'full');
  document.body.classList.toggle('settings', mode === 'settings' || mode === 'themes');
  el.details.hidden = mode !== 'details';
  el.settings.hidden = mode !== 'settings';
  el.themePick.hidden = mode !== 'themes';
  if (mode !== 'full') hideBanner();
  placeScreen(true);
  syncZoom();
  render();
}

// "Fill the screen": while watching, zoom the picture until the black
// bars it carries are off the screen. A true 4:3 show has no bars and is
// left alone. Never in the corner box, where the whole frame is shown.
const bars = new BarWatcher(el.video, applyZoom);

function applyZoom() {
  const L = S.L, b = bars.bars;
  let zoom = 1;
  if (S.mode === 'full' && getSetting('picture') === 'fill' && (b.x || b.y)) {
    const w = L.bw * (1 - 2 * b.x), h = L.bh * (1 - 2 * b.y);
    zoom = clamp(Math.min(L.vw / w, L.vh / h), 1, 2.5);
  }
  el.video.style.transform = `scale(${zoom.toFixed(4)})`;
}

function syncZoom() {
  if (S.mode === 'full' && getSetting('picture') === 'fill') bars.start();
  else bars.stop();
  applyZoom();
}

// ---- Settings screen ----------------------------------------------------------

function renderSettings() {
  const rows = document.createDocumentFragment();
  shownSettings().forEach((s, i) => {
    const option = settingOption(s);
    const label = document.createElement('div'), value = document.createElement('div');
    label.className = 'setLabel';
    label.textContent = s.label;
    value.className = 'setValue';
    value.textContent = s.action && S.powerArmed ? 'Press again to power off' : option[1];
    label.dataset.row = value.dataset.row = i;
    if (i === S.setRow) { label.classList.add('sel'); value.classList.add('sel'); }
    rows.append(label, value);
  });
  if (S.net) {
    // How the box is on the network (only the Pi box answers /pi/net).
    const label = document.createElement('div'), value = document.createElement('div');
    label.className = value.className = 'setInfo';
    label.textContent = 'Network';
    value.textContent = netText(S.net);
    rows.append(label, value);
  }
  el.setRows.replaceChildren(rows);
  const focused = shownSettings()[S.setRow];
  el.setHelp.textContent = settingOption(focused)[2];
  if (focused.id === 'theme') el.setHelp.textContent += ' Tap it to see them all.';
  fitSettings();
}

// The panel has the 270 design pixels under the picture. A Pi box with HD
// channels lists eight rows (Power and Network as well), which do not fit
// there at the normal spacing, and the short-screen rules in guide.css only
// apply below 540 px: a box on a 1080p screen is scaled from the same
// 640x480 design and does not get them. So the panel measures itself and
// takes the compact spacing when the list would be squeezed. If even that
// is too tall (a short portrait window), the list scrolls, keeping the
// highlighted row in view for the remote.
function fitSettings() {
  const list = el.setRows;
  el.settings.classList.remove('compact');
  if (list.scrollHeight > list.clientHeight) el.settings.classList.add('compact');
  if (list.scrollHeight <= list.clientHeight) return;
  const sel = list.querySelector('.setLabel.sel');
  if (!sel) return;
  // The last setting also shows the Network line under it.
  const last = S.setRow === shownSettings().length - 1;
  const top = sel.offsetTop - 2, bottom = last ? list.scrollHeight : sel.offsetTop + sel.offsetHeight + 2;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
}

const settingOption = s => (s.action ? s.options[0] : s.options.find(o => o[0] === getSetting(s.id)));

function netText(n) {
  if (n.path === 'wired') return 'Wired';
  if (n.path !== 'wifi') return 'No connection';
  let text = 'Wi-Fi' + (n.band ? ' ' + n.band : '') + (n.signal != null ? ', ' + n.signal + '%' : '');
  if (n.fails > 0) text += ', not reaching the router';
  else if (n.loss > 0) text += ', dropping packets';
  return text;
}

function openSettings() {
  S.setRow = 0;
  setMode('settings');
  renderSettings();
  // The box is recognised by its theme service, which answers from the moment it
  // starts (anywhere else /pi/theme is a 404). How it is on the network comes
  // separately: /pi/net is only there after the first network check, 90 seconds
  // after start-up, and "Power off" must not wait for that.
  detectBox();
}

// A 404 means this is not the box; anything else (the theme service not up yet,
// a dropped connection) is tried again every few seconds while settings is open.
function detectBox() {
  clearTimeout(S.detectTimer);
  let retry = false;
  const theme = fetch('/pi/theme', { cache: 'no-store' })
    .then(r => { if (r.ok) { S.box = true; if (S.mode === 'settings') renderSettings(); } else if (r.status !== 404) retry = true; })
    .catch(() => { retry = true; });
  const net = fetch('/pi/net', { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null))
    .then(n => { S.net = n; if (n) S.box = true; if (S.mode === 'settings') renderSettings(); })
    .catch(() => {});
  Promise.all([theme, net]).then(() => {
    if (!S.box && retry && S.mode === 'settings') S.detectTimer = setTimeout(detectBox, 5000);
  });
}

// Power off (the Pi box only, through /pi/power): the first press arms the
// row, a second press within five seconds asks the box to shut down.
function powerOff() {
  if (!S.powerArmed) {
    S.powerArmed = setTimeout(() => { S.powerArmed = 0; if (S.mode === 'settings') renderSettings(); }, 5000);
    return renderSettings();
  }
  clearTimeout(S.powerArmed);
  S.powerArmed = 0;
  fetch('/pi/power', { method: 'POST', body: 'off' })
    .then(r => { if (!r.ok) throw new Error(r.status); el.poweroff.hidden = false; })
    .catch(() => renderSettings());
}

function changeSetting(step) {
  const row = shownSettings()[S.setRow];
  if (row.action) return step > 0 ? powerOff() : undefined;
  const id = row.id;
  cycleSetting(id, step);
  if (id === 'theme') {
    // Reskin at once, and replay the new theme's splash so the change is seen.
    applyTheme(getSetting('theme'));
    showSplash(getSetting('theme'), { min: 2000 });
  }
  if (id === 'picture') syncZoom();
  if (id === 'quality') {
    sdUntil = 0;   // a choice made by hand ends any automatic drop to Standard
    // Switch the channel being watched to its other stream right away.
    const ch = tunedChannel();
    stopSurf();
    if (ch && player.channel) {
      bars.reset();
      applyLayout();
      const st = streamOf(ch);
      player.tune(ch, { stream: st.num, watchSlow: st.hd });
    }
  }
  if (id === 'warm' && getSetting('warm') !== 'on') stopSurf();
  if (id === 'sleep') applySleep();
  renderSettings();
}

// The theme row opens the picker; left and right on it still step through
// the themes one at a time (quick on a remote).
function selectSetting() {
  if (shownSettings()[S.setRow].id === 'theme') return openThemes();
  changeSetting(1);
}

// ---- Theme picker ---------------------------------------------------------------
// Every theme as a tile with a live preview: the tile's preview carries the
// theme's own data-theme, so guide.css draws it in that theme's fills,
// radius, gloss and faces. Pick one to apply it (and see its splash).

const TP_COLS = 3;

function openThemes() {
  S.tpIndex = Math.max(0, THEMES.findIndex(t => t.id === getSetting('theme')));
  setMode('themes');
  renderThemes();
}

function renderThemes() {
  const current = getSetting('theme');
  const tiles = document.createDocumentFragment();
  THEMES.forEach((t, i) => {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'tp' + (i === S.tpIndex ? ' sel' : '');
    tile.dataset.tp = i;
    tile.setAttribute('aria-label', t.label + (t.id === current ? ' (in use)' : ''));
    tile.innerHTML = `<span class="tpPrev" data-theme="${t.id}"><span class="tpName"></span>`
      + '<span class="tpRow"><i class="k"></i><i class="s"></i><i class="s"></i></span>'
      + '<span class="tpRow"><i class="c"></i><i class="h"></i><i class="p"></i></span>'
      + '<span class="tpRow"><i class="c"></i><i class="p"></i><i class="p"></i></span>'
      + (t.id === current ? '<span class="tpUsing">In use</span>' : '') + '</span>';
    tile.querySelector('.tpName').textContent = t.label;
    tiles.append(tile);
  });
  el.tpGrid.replaceChildren(tiles);
  el.tpHelp.textContent = THEMES[S.tpIndex].help;
}

function moveTheme(delta) {
  const next = S.tpIndex + delta;
  if (next < 0 || next >= THEMES.length) return;
  S.tpIndex = next;
  renderThemes();
}

function pickTheme(i) {
  setSetting('theme', THEMES[i].id);
  applyTheme(getSetting('theme'));
  showSplash(getSetting('theme'), { min: 2000 });
  setMode('settings');
  renderSettings();
}

function moveSetting(delta) {
  S.setRow = clamp(S.setRow + delta, 0, shownSettings().length - 1);
  if (S.powerArmed) { clearTimeout(S.powerArmed); S.powerArmed = 0; }   // moving away disarms
  renderSettings();
}

// Warm-up for channel flipping. After a channel up/down, once the viewer has
// stayed on the channel for SURF_SETTLE_MS and its picture is playing, the
// next channel in the same direction is started on the server ahead of
// time, so the next flip lands on a running stream. Never while flipping
// (each flip lets go of the warm channel), never more than one, and it stops
// 30 s after the last flip: while simply watching, only the channel on
// screen is streamed.
const warmer = new Warmer();

// Watch beacons for the channel tracker (TRACKER_URL; js/beacon.js). Off
// when the server has no tracker set. The sleep timer's standby screen is
// nothing watched; with the timer on, every beacon also says how long since
// the last input and the sleep time, so the tracker can keep a TV left on
// apart from watching (js/idle.js). With it off they carry neither, as
// before.
// A stream counts only while its picture moves: from the player's first
// frame ('playing'), and not once the video has stood still for
// BEACON_STUCK_MS (a stream stuck buffering, a player retrying for ever).
// Tuning, retrying and errors count for nothing; the beacon says stop.
const BEACON_STUCK_MS = 20 * 1000;
let progress = { channel: null, t: -1, at: 0 };
function noteProgress() {
  const t = el.video.currentTime;
  if (progress.channel !== player.channel || t !== progress.t) progress = { channel: player.channel, t, at: Date.now() };
}
el.video.addEventListener('timeupdate', noteProgress);
function videoMoving() {
  noteProgress();
  return Date.now() - progress.at < BEACON_STUCK_MS;
}
const beacon = new Beacon(loadTracker(), () => {
  const ch = tunedChannel();
  if (!ch || idle.asleep) return null;
  // A web channel counts while its page is on screen.
  if (ch.web) return web.showing && !document.hidden ? { channel: ch.num, kind: 'web', hd: false, warm: [] } : null;
  if (!player.channel || player.state !== 'playing' || !videoMoving()) return null;
  return { channel: player.stream, kind: 'stream', hd: player.stream !== ch.num, warm: warmer.channels() };
}, {
  tvMode: TV_MODE,
  extra: () => (idle.on ? {
    idle: Math.min(Math.round((Date.now() - idle.last) / 1000), BEACON_MAX_IDLE_S),
    idleAfter: Math.min(Math.round(idle.timeoutMs / 1000), BEACON_MAX_IDLE_S),
  } : {}),
});
// The player started, stopped or failed: tell the tracker once it settles
// (a tune's beacon goes out before the first frame and counts for nothing).
playerStateHook = () => beacon.changed();
let surfTimer = 0, surfSettleTimer = 0;

function surf(direction) {
  stopSurf();
  if (getSetting('warm') !== 'on') return;
  const warmNext = () => {
    // Not before the channel landed on plays: that one comes first.
    const ch = tunedChannel();
    if (ch && !ch.web && player.state !== 'playing') {
      surfSettleTimer = setTimeout(warmNext, 1000);
      return;
    }
    const n = S.channels.length, at = S.channels.findIndex(c => c.id === S.tunedId);
    if (at < 0 || n < 3) return;
    const next = S.channels[((at + direction) % n + n) % n];
    if (next.web) return;   // nothing to start on the server
    warmer.set([streamOf(next)]);
  };
  surfSettleTimer = setTimeout(warmNext, SURF_SETTLE_MS);
  surfTimer = setTimeout(stopSurf, SURF_MS);
}

function stopSurf() {
  clearTimeout(surfTimer);
  clearTimeout(surfSettleTimer);
  warmer.clear();
}

function tune(ch, direction = 0) {
  S.tunedId = ch.id;
  beacon.changed();
  try { localStorage.setItem(LAST_CHANNEL_KEY, ch.id); } catch { /* private mode */ }
  applyLayout();               // the picture's shape can change with the channel
  if (el.screen.hidden) {
    // First channel of the visit: start the picture in the corner box so
    // that going to the full window is a zoom from there.
    el.screen.hidden = false;
    placeScreen(false);
    void el.screen.offsetWidth;
  }
  el.previewMsg.hidden = true;
  if (ch.web) {
    // A web channel: no stream on the server, the page instead.
    player.stop();
    bars.reset();
    if (web.show(ch.web)) {
      el.tuning.textContent = `Tuning to ${ch.num} ${ch.name}…`;
      el.tuning.hidden = false;
    }
    if (direction) surf(direction);
    else stopSurf();
    beacon.changed();
    return;
  }
  web.hide();
  const stream = streamOf(ch);
  const warm = warmer.isReady(stream);
  warmer.release(stream);
  bars.reset();
  player.tune(ch, { warm, stream: stream.num, watchSlow: stream.hd });
  if (direction) surf(direction);
  else stopSurf();
}

// Select: straight into the full window, tuning first if needed.
function watch(ch) {
  if (!ch) return;
  if (S.tunedId !== ch.id || player.state === 'idle' || player.state === 'error') tune(ch);
  setMode('full');
  S.banBtn = 0;
  showBanner();
}

// Start of a visit: the channel watched last time (the first one on a first
// visit) starts playing in the corner box, like a television being switched
// on. The guide stays up; with ?watch it goes straight to the full window
// instead. A tab opened in the background waits until it is looked at, so it
// does not hold a stream on the server unseen.
let startPending = false;
function autoStart() {
  const ch = focusChannel();
  if (!ch || S.tunedId || idle.asleep) return;
  if (document.hidden) { startPending = true; return; }
  startPending = false;
  if (START_WATCH) {
    watch(ch);
    // The banner shown under the splash would be gone before it is seen.
    splashDone.then(showBanner);
    return;
  }
  tune(ch);
  render();
}

// Channel up and down while watching.
function stepChannel(delta) {
  const n = S.channels.length;
  if (!n) return;
  const at = S.channels.findIndex(c => c.id === S.tunedId);
  const next = ((at < 0 ? S.focusCh : at + delta) % n + n) % n;
  S.focusCh = next;
  tune(S.channels[next], delta);
  render();
  showBanner();
}

// Back to the guide, highlight on what is playing now.
function openGuide() {
  const at = S.channels.findIndex(c => c.id === S.tunedId);
  if (at >= 0) {
    S.focusCh = at;
    S.focusTime = Date.now();
    S.winStart = minWin();
  }
  setMode('guide');
}

let bannerTimer = 0;
function fillBanner() {
  const ch = tunedChannel();
  if (!ch) return;
  const now = Date.now(), p = programmeAt(ch, now);
  el.banCh.textContent = `Ch ${ch.num} · ${ch.name}`;
  el.banClock.textContent = fmtTime(now);
  el.banTitle.textContent = p ? p.title : 'No information';
  el.banEp.textContent = p ? epLine(p) : '';
  el.banTime.textContent = p ? fmtRange(p.start, p.stop) + (p.rating ? ` · ${p.rating}` : '') : '';
  el.banFill.style.width = p ? `${clamp((now - p.start) / (p.stop - p.start), 0, 1) * 100}%` : '0';
}
// The bar's buttons, for keys and controllers: left and right move the
// highlight, Select presses it. (Full screen means nothing on the TV box.)
const banButtons = () => [el.banGuide, el.banDown, el.banUp, el.banMute, el.banFull].filter(b => !(TV_MODE && b === el.banFull));
function markBanButton() {
  const list = banButtons();
  S.banBtn = clamp(S.banBtn, 0, list.length - 1);
  for (const b of [el.banGuide, el.banDown, el.banUp, el.banMute, el.banFull]) b.classList.toggle('sel', b === list[S.banBtn]);
}
function moveBanButton(delta) {
  const n = banButtons().length;
  S.banBtn = ((S.banBtn + delta) % n + n) % n;
}
function showBanner() {
  if (S.mode !== 'full' || !tunedChannel()) return;
  fillBanner();
  markBanButton();
  el.banner.hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(hideBanner, BANNER_MS);
}
function hideBanner() {
  clearTimeout(bannerTimer);
  el.banner.hidden = true;
}

let osdTimer = 0;
function showOsd(text, ms) {
  el.osd.textContent = text;
  el.osd.hidden = false;
  clearTimeout(osdTimer);
  if (ms) osdTimer = setTimeout(hideOsd, ms);
}
function hideOsd() {
  clearTimeout(osdTimer);
  el.osd.hidden = true;
  if (autoMuted && player.channel) showOsd(SOUND_HINT, 0);
}

function toggleMute() {
  // A web page's own sound is out of the viewer's reach.
  const ch = tunedChannel();
  if (ch && ch.web) return showOsd('This channel plays its own sound', 1500);
  if (el.video.muted) {
    el.video.muted = false;
    autoMuted = false;
    el.banMute.textContent = 'Mute';
    return showOsd('Sound is on', 1500);
  }
  el.video.muted = true;
  el.banMute.textContent = 'Unmute';
  showOsd('Sound is off', 1500);
}

// Browser full screen. On a phone or tablet it also turns the screen on
// its side, where the picture is biggest.
const inFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);

async function toggleFullscreen() {
  const root = document.documentElement;
  if (inFullscreen()) {
    try { screen.orientation.unlock(); } catch { /* not supported */ }
    return (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  }
  const request = root.requestFullscreen || root.webkitRequestFullscreen;
  if (!request) {
    // iPhones cannot put a page in full screen, only the video itself.
    if (el.video.webkitEnterFullscreen && player.channel) el.video.webkitEnterFullscreen();
    return;
  }
  try {
    await request.call(root, { navigationUI: 'hide' });
    if (window.matchMedia('(pointer: coarse)').matches) await screen.orientation.lock('landscape');
  } catch { /* refused, or the screen cannot be turned: stay as we are */ }
}

// Short labels when the bar's buttons share a phone's width.
function fullLabel() {
  const narrow = S.L && S.L.narrow;
  el.banFull.textContent = inFullscreen()
    ? (narrow ? 'Exit' : 'Exit full screen')
    : (narrow ? 'Full' : 'Full screen');
}
for (const name of ['fullscreenchange', 'webkitfullscreenchange']) {
  document.addEventListener(name, fullLabel);
}

// ---- Moving around the guide ---------------------------------------------

// Up and down keep the time position; they never jump back to "now".
// A fresh press at either end of the list wraps round to the other end; a
// held key stops at the end instead of flying past it.
function moveRow(delta, repeat = false) {
  const last = S.channels.length - 1;
  if (!repeat && delta > 0 && S.focusCh === last) S.focusCh = 0;
  else if (!repeat && delta < 0 && S.focusCh === 0) S.focusCh = last;
  else S.focusCh = clamp(S.focusCh + delta, 0, last);
  render();
}

// Holding up or down: the highlight speeds up the longer the key is held.
// Keyboards, remotes and controllers repeat at very different rates, so the
// speed is set in rows a second, and this says how many rows the repeat that
// just arrived is worth (never fewer than one).
const HOLD_RATES = [[2500, 30], [1000, 18], [0, 9]];   // held this long (ms): rows a second
let hold = { action: '', since: 0, last: 0, owed: 0 };
function heldRows(action, repeat) {
  const now = performance.now();
  if (!repeat || hold.action !== action || now - hold.last > 600) {
    hold = { action, since: now, last: now, owed: 0 };
    return 1;
  }
  const rate = HOLD_RATES.find(([ms]) => now - hold.since >= ms)[1];
  hold.owed += rate * (now - hold.last) / 1000;
  hold.last = now;
  const rows = Math.max(1, Math.floor(hold.owed));
  hold.owed = Math.max(0, hold.owed - rows);
  return rows;
}

function moveTime(dir) {
  const cell = focusCell(), min = minWin();
  if (dir > 0) {
    if (!Number.isFinite(cell.stop) || cell.stop >= S.dataEnd) return;
    S.focusTime = cell.stop;
    while (S.focusTime >= S.winStart + S.L.span) S.winStart += HALF_HOUR;
  } else if (cell.start < S.winStart && S.winStart > min) {
    // The show began to the left of the window: bring its start into view.
    S.winStart = Math.max(min, floorHalf(cell.start));
    S.focusTime = Math.max(cell.start, S.winStart);
  } else if (cell.start > min) {
    const prev = cellAt(focusChannel(), cell.start - 1);
    S.focusTime = Math.max(prev.start, min);
    S.winStart = Math.min(S.winStart, Math.max(min, floorHalf(S.focusTime)));
  }
  render();
}

function scrollRows(delta) {
  const L = S.L;
  S.rowTop = clamp(S.rowTop + delta, 0, Math.max(0, S.channels.length - L.rows));
  S.focusCh = clamp(S.focusCh, S.rowTop, S.rowTop + L.rows - 1);
  render();
}

function scrollTime(delta) {
  S.winStart = clamp(S.winStart + delta * HALF_HOUR, minWin(), maxWin());
  S.focusTime = clamp(S.focusTime, S.winStart, S.winStart + S.L.span - 1);
  render();
}

// Typing a channel number.
let digits = '', digitTimer = 0;
function typeDigit(d) {
  digits = (digits + d).slice(-3);
  showOsd(`Ch ${digits}`, 0);
  clearTimeout(digitTimer);
  digitTimer = setTimeout(commitDigits, 1300);
}
function commitDigits() {
  clearTimeout(digitTimer);
  const num = String(parseInt(digits, 10));
  digits = '';
  if (idle.asleep) return;     // nothing tunes behind the standby screen
  const at = S.channels.findIndex(c => c.num === num);
  if (at < 0) return showOsd('No such channel', 1500);
  hideOsd();
  S.focusCh = at;
  if (S.mode === 'full') { tune(S.channels[at]); showBanner(); }
  render();
}

// ---- Sleep timer ("Are you still watching?", js/idle.js) -------------------
// No input for the sleep time: at the end of the programme on then, the
// question; no answer, everything stops and a standby screen waits for a key,
// which resumes the same channel. With the timer on, a tab hidden for two
// minutes goes to standby straight away; on the Pi box, so does the TV being
// switched off.

const QUERY = new URLSearchParams(location.search);
let idleServer = { timeoutMin: 0, promptSec: 60 };
let sleptId = null;                      // the channel to resume after standby
let wakeOnShow = false;                  // woken while hidden: resume once looked at
const idle = new Idle({ playing: idlePlaying, boundary: idleBoundary, stop: sleep, resume: wakeUp });

// Something the timer should stop is playing: a stream, or a web channel's
// page (which has no stream in the player, but may play sound or a stream of
// its own).
function idlePlaying() {
  return !!player.channel || web.showing;
}

// When the programme on the channel being watched at instant t ends (NaN:
// not known, ask at once).
function idleBoundary(t) {
  const ch = tunedChannel();
  // A web channel: the end of the page's current video, if the page says
  // (the YouTube web channels do, js/web.js); otherwise at once.
  if (ch && ch.web) return web.endsAt ?? NaN;
  const p = ch && programmeAt(ch, t);
  return p ? p.stop : NaN;
}

// Stop everything: the stream (hls.js lets go of the playlist, so the
// server ends its transcode) and any warm-up.
function sleep() {
  sleptId = S.tunedId;
  wakeOnShow = false;
  clearTimeout(digitTimer);    // a number half typed is dropped, not tuned later
  digits = '';
  player.stop();
  web.hide();                            // a web channel's page, sound and all
  stopSurf();
  bars.reset();
  hideBanner();
  hideOsd();
  beacon.changed();                      // a stop beacon for the tracker
}

// A key on the standby screen (or the TV switched back on): the same channel.
// Asleep since before anything was tuned (the TV was off at start-up), or
// the channel has left the guide meanwhile: the focused channel, as
// autoStart() would have; the stale tuned channel is forgotten first, or
// autoStart() would take it as still playing and do nothing.
// The TV switched on while the tab is hidden (the Pi box's CEC poll): nothing
// starts unseen; the channel is kept and resumes once the tab is looked at.
function wakeUp() {
  if (document.hidden) { wakeOnShow = true; return; }
  wakeOnShow = false;
  const ch = S.channels.find(c => c.id === sleptId);
  sleptId = null;
  if (!ch) { S.tunedId = null; autoStart(); return; }
  tune(ch);
  render();
  showBanner();
}

// The device's own Sleep setting, else the server's; ?idle=<minutes> and
// ?idleprompt=<seconds> override both (for trying it out).
function applySleep() {
  const own = getSetting('sleep');
  let min = own === 'server' ? idleServer.timeoutMin : own === 'off' ? 0 : +own;
  let sec = idleServer.promptSec;
  const qMin = parseFloat(QUERY.get('idle')), qSec = parseFloat(QUERY.get('idleprompt'));
  if (qMin >= 0) min = qMin;
  if (qSec > 0) sec = qSec;
  idle.configure(min, sec);
}
applySleep();
loadIdleConfig().then(cfg => { idleServer = cfg; applySleep(); });

// The Pi box: the TV's power as its HDMI-CEC service sees it (/pi/cec, see
// pi-image/README.md). Off stops at once; on again resumes. Anywhere else,
// or on a box without CEC, it is a 404 and asked again only now and then.
if (TV_MODE) {
  let power = '';
  const pollCec = () => fetch('/pi/cec', { cache: 'no-store' })
    .then(r => (r.ok ? r.json() : null))
    .then(st => {
      const now = st && (st.power === 'on' || st.power === 'standby') ? st.power : '';
      if (now === 'standby' && power !== 'standby') idle.standby('tv-off');
      if (now === 'on' && power === 'standby') idle.input();
      if (now) power = now;
      setTimeout(pollCec, st ? 3000 : 60000);
    })
    .catch(() => setTimeout(pollCec, 60000));
  pollCec();
}

// ---- One place where every input ends up ---------------------------------

function act(action, repeat = false) {
  if (isSplashShowing()) return;       // nothing moves under the splash
  if (!S.channels.length) {
    if (action === 'refresh') refresh(true);
    return;
  }
  if (/^\d$/.test(action)) return typeDigit(action);
  if (digits && action === 'select') return commitDigits();
  switch (action) {
    case 'refresh': return refresh(true);
    case 'mute': return toggleMute();
    case 'fullscreen': return toggleFullscreen();
  }
  if (S.mode === 'settings') {
    switch (action) {
      case 'up': return moveSetting(-1);
      case 'down': return moveSetting(1);
      case 'left': return changeSetting(-1);
      case 'right': return changeSetting(1);
      case 'select': return selectSetting();
      case 'back': case 'info': case 'settings': return setMode('guide');
    }
    return;
  }
  if (S.mode === 'themes') {
    switch (action) {
      case 'up': return moveTheme(-TP_COLS);
      case 'down': return moveTheme(TP_COLS);
      case 'left': return moveTheme(-1);
      case 'right': return moveTheme(1);
      case 'select': return pickTheme(S.tpIndex);
      case 'back': case 'info': case 'settings':
        setMode('settings');
        return renderSettings();
    }
    return;
  }
  if (S.mode === 'guide') {
    switch (action) {
      case 'up': return moveRow(-heldRows(action, repeat), repeat);
      case 'down': return moveRow(heldRows(action, repeat), repeat);
      case 'left': return moveTime(-1);
      case 'right': return moveTime(1);
      case 'chUp': case 'padL': return moveRow(-S.L.rows, repeat);
      case 'chDown': case 'padR': return moveRow(S.L.rows, repeat);
      case 'select': return watch(focusChannel());
      case 'info': return openDetails();
      case 'settings': return openSettings();
      case 'back':
        if (tunedChannel()) { setMode('full'); showBanner(); }
        return;
    }
  } else if (S.mode === 'full') {
    switch (action) {
      case 'up': case 'chUp': case 'padR': return stepChannel(1);
      case 'down': case 'chDown': case 'padL': return stepChannel(-1);
      case 'back': return openGuide();
      case 'info': return el.banner.hidden ? showBanner() : hideBanner();
      case 'select':
        // The bar's highlighted button; with the bar away, bring it up first.
        return el.banner.hidden ? showBanner() : banButtons()[S.banBtn].click();
      case 'left': case 'right':
        if (!el.banner.hidden) moveBanButton(action === 'left' ? -1 : 1);
        return showBanner();
    }
  } else {
    switch (action) {
      case 'up': el.detText.scrollTop -= 42; return;
      case 'down': el.detText.scrollTop += 42; return;
      case 'select': closeDetails(); return watch(focusChannel());
      case 'back': case 'info': return closeDetails();
    }
  }
}

// ---- Keyboard --------------------------------------------------------------

const KEYS = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Enter: 'select', ' ': 'select', Escape: 'back', Backspace: 'back',
  PageUp: 'chUp', PageDown: 'chDown',
  i: 'info', g: 'back', r: 'refresh', m: 'mute', f: 'fullscreen', s: 'settings',
};

// Keys whose press the sleep timer used up: their auto-repeat, while still
// held, does nothing either.
const keysUsed = new Set();
window.addEventListener('keyup', e => keysUsed.delete(e.code));
window.addEventListener('blur', () => keysUsed.clear());

window.addEventListener('keydown', e => {
  // Any key at all counts for the sleep timer; one that answers its
  // question (or wakes the standby screen) does nothing else.
  if (e.repeat && keysUsed.has(e.code)) { e.preventDefault(); return; }
  if (idle.input()) { keysUsed.add(e.code); e.preventDefault(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const action = /^\d$/.test(e.key) ? e.key : KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!action) return;
  e.preventDefault();
  if (action !== 'mute') wake();
  act(action, e.repeat);
});

// ---- Mouse and touch -------------------------------------------------------
// A tap on a show is Select. A long press (or right click) opens its
// details. Dragging the grid scrolls channels and time.

let drag = null;

// The sleep timer sees every click, touch, wheel turn and real mouse move
// first. A press that answers its question or wakes the standby screen is
// used up there, with the click that follows it.
{
  // The first move only sets where the pointer is (screen coordinates can
  // be negative on a monitor left of the main one, so no marker value).
  let swallowUntil = 0, seen = false, lastX = 0, lastY = 0;
  const swallow = e => { e.preventDefault(); e.stopImmediatePropagation(); };
  window.addEventListener('pointerdown', e => {
    if (idle.input()) { swallowUntil = performance.now() + 800; swallow(e); }
  }, true);
  for (const name of ['pointerup', 'click', 'dblclick', 'contextmenu']) {
    window.addEventListener(name, e => { if (performance.now() < swallowUntil) swallow(e); }, true);
  }
  window.addEventListener('wheel', e => { if (idle.input()) swallow(e); }, { capture: true, passive: false });
  window.addEventListener('pointermove', e => {
    // Not the "moves" some browsers send when the page under a still pointer changes.
    if (seen && e.screenX === lastX && e.screenY === lastY) return;
    const first = !seen;
    seen = true;
    lastX = e.screenX; lastY = e.screenY;
    if (!first) idle.nudge();
  }, { capture: true, passive: true });
}

function focusNode(node) {
  S.focusCh = +node.dataset.ci;
  if (node.dataset.t) S.focusTime = +node.dataset.t;
  render();
}

el.grid.addEventListener('pointerdown', e => {
  if (e.button > 0 || S.mode !== 'guide') return;
  const node = e.target.closest('.cell[data-ci]');
  drag = { x: e.clientX, y: e.clientY, doneX: 0, doneY: 0, axis: '', moved: false, held: false, node };
  drag.timer = setTimeout(() => {
    if (!drag || drag.moved || !drag.node) return;
    drag.held = true;
    focusNode(drag.node);
    openDetails();
  }, 550);
});

window.addEventListener('pointermove', e => {
  if (!drag) return;
  const dx = (e.clientX - drag.x) / S.L.scale, dy = (e.clientY - drag.y) / S.L.scale;
  if (!drag.moved && Math.hypot(dx, dy) < 12) return;
  drag.moved = true;
  clearTimeout(drag.timer);
  drag.axis = drag.axis || (Math.abs(dx) > Math.abs(dy) ? 'x' : 'y');
  if (drag.axis === 'y') {
    const steps = Math.trunc(-dy / ROW);
    if (steps !== drag.doneY) { scrollRows(steps - drag.doneY); drag.doneY = steps; }
  } else {
    const steps = Math.trunc(-dx / (S.L.timeW / S.L.slots));
    if (steps !== drag.doneX) { scrollTime(steps - drag.doneX); drag.doneX = steps; }
  }
});

window.addEventListener('pointerup', () => {
  if (!drag) return;
  const d = drag;
  drag = null;
  clearTimeout(d.timer);
  wake();
  if (d.moved || d.held || !d.node || S.mode !== 'guide') return;
  focusNode(d.node);
  watch(focusChannel());
});
window.addEventListener('pointercancel', () => {
  if (drag) clearTimeout(drag.timer);
  drag = null;
});

el.grid.addEventListener('contextmenu', e => {
  e.preventDefault();
  const node = e.target.closest('.cell[data-ci]');
  if (!node || S.mode !== 'guide') return;
  if (drag) { clearTimeout(drag.timer); drag.held = true; }
  focusNode(node);
  openDetails();
});

let wheelRest = 0;
window.addEventListener('wheel', e => {
  e.preventDefault();
  if (isSplashShowing()) return;
  if (S.mode === 'details') { el.detText.scrollTop += e.deltaY; return; }
  if (S.mode !== 'guide' || !S.channels.length) return;
  const sideways = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
  wheelRest += sideways ? (e.deltaX || e.deltaY) : e.deltaY;
  const steps = Math.trunc(wheelRest / 50);
  if (!steps) return;
  wheelRest -= steps * 50;
  if (sideways) scrollTime(Math.sign(steps));
  else scrollRows(Math.sign(steps));
}, { passive: false });

function pictureClick() {
  wake();
  if (S.mode === 'full') return el.banner.hidden ? showBanner() : hideBanner();
  if (tunedChannel()) { setMode('full'); showBanner(); }
}
el.screen.addEventListener('click', pictureClick);
$('backdrop').addEventListener('click', pictureClick);
el.screen.addEventListener('dblclick', toggleFullscreen);

function button(node, fn) {
  node.addEventListener('click', e => {
    e.stopPropagation();
    if (node !== el.banMute) wake();
    fn();
    if (S.mode === 'full' && !el.banner.hidden) showBanner();   // keep it up while in use
  });
}
button(el.banGuide, openGuide);
button(el.banUp, () => stepChannel(1));
button(el.banDown, () => stepChannel(-1));
button(el.banMute, toggleMute);
button(el.detWatch, () => { closeDetails(); watch(focusChannel()); });
button(el.detBack, closeDetails);
button(el.banFull, toggleFullscreen);
button(el.setClose, () => setMode('guide'));
button(el.cog, () => (S.mode === 'settings' || S.mode === 'themes' ? setMode('guide') : S.mode === 'guide' && S.channels.length ? openSettings() : null));
el.setRows.addEventListener('click', e => {
  const node = e.target.closest('[data-row]');
  if (!node) return;
  S.setRow = +node.dataset.row;
  selectSetting();
});
el.tpGrid.addEventListener('click', e => {
  const tile = e.target.closest('[data-tp]');
  if (tile) pickTheme(+tile.dataset.tp);
});

// ---- Game controllers ------------------------------------------------------
// Standard mapping: A/Cross select, B/Circle back, X/Square info, D-pad or
// left stick to move. The shoulders: in the guide the left one is a page up
// and the right one a page down; while watching, left is channel down and
// right is channel up (the right shoulder always heads for higher channel
// numbers). A pad shows up only after its first button press on the page.

const PAD_BUTTONS = { 0: 'select', 1: 'back', 2: 'info', 3: 'settings', 4: 'padL', 5: 'padR', 9: 'settings', 12: 'up', 13: 'down', 14: 'left', 15: 'right' };
const PAD_REPEATS = new Set(['up', 'down', 'left', 'right', 'padL', 'padR']);
const padHeld = new Map();   // action -> time of next repeat
const padUsed = new Set();   // held buttons whose press the sleep timer used up

function pollPads(now) {
  const down = new Set();
  for (const pad of navigator.getGamepads ? navigator.getGamepads() : []) {
    if (!pad || !pad.connected) continue;
    for (const [index, action] of Object.entries(PAD_BUTTONS)) {
      if (pad.buttons[index] && pad.buttons[index].pressed) down.add(action);
    }
    const [ax = 0, ay = 0] = pad.axes;
    if (ax < -0.6) down.add('left'); else if (ax > 0.6) down.add('right');
    if (ay < -0.6) down.add('up'); else if (ay > 0.6) down.add('down');
  }
  for (const action of down) {
    const next = padHeld.get(action);
    if (next === undefined) {
      padHeld.set(action, now + 400);
      if (idle.input()) padUsed.add(action);   // no repeats until it is let go
      else act(action);
    } else if (PAD_REPEATS.has(action) && now >= next && !padUsed.has(action)) {
      padHeld.set(action, now + 110);
      if (!idle.input()) act(action, true);
    }
  }
  for (const action of padHeld.keys()) {
    if (!down.has(action)) { padHeld.delete(action); padUsed.delete(action); }
  }
  requestAnimationFrame(pollPads);
}
requestAnimationFrame(pollPads);

// ---- Keeping the listings fresh ---------------------------------------------
// Schedules are rebuilt on the server now and then, so the guide is read
// again every 15 minutes, when the tab comes back, and on R.

let retryMs = 5000, retryTimer = 0;

async function refresh(manual = false) {
  if (S.loading) return;
  S.loading = true;
  clearTimeout(retryTimer);
  const first = !S.channels.length;
  const focusId = first ? null : focusChannel().id;
  try {
    const [guide, pages] = await Promise.all([loadGuide(), webChannels]);
    for (const ch of guide.channels) ch.web = pages[ch.num] || null;
    S.channels = guide.channels;
    S.hasHd = guide.hasHd;
    S.dataEnd = guide.end;
    S.loadedAt = Date.now();
    retryMs = 5000;
    let wanted = focusId;
    if (first) {
      try { wanted = localStorage.getItem(LAST_CHANNEL_KEY); } catch { /* private mode */ }
      // ?watch=<number>: that channel, if the guide has it.
      const asked = /^\d+(\.\d+)?$/.test(START_NUM)
        && S.channels.find(c => parseFloat(c.num) === parseFloat(START_NUM));
      if (asked) wanted = asked.id;
    }
    const at = S.channels.findIndex(c => c.id === wanted);
    S.focusCh = at >= 0 ? at : (first ? 0 : S.focusCh);
    el.gridMsg.hidden = true;
    render();
    if (first) autoStart();
    if (manual) showOsd('Guide updated', 1500);
  } catch (err) {
    console.error('guide refresh failed:', err);
    if (first) {
      el.gridMsg.hidden = false;
      el.gridMsg.textContent = "Can't reach the TV server. Trying again…";
    }
    retryTimer = setTimeout(refresh, retryMs);
    retryMs = Math.min(60000, retryMs * 2);
  } finally {
    S.loading = false;
  }
}

setInterval(refresh, REFRESH_MS);

// Once a second: the clock, the half-hour realignment and the banner's
// progress bar. The grid is only redrawn when the minute changes.
let lastMinute = 0;
setInterval(() => {
  const minute = Math.floor(Date.now() / 60000);
  if (minute !== lastMinute) {
    lastMinute = minute;
    if (S.mode !== 'full') render();
  }
  if (!el.banner.hidden) fillBanner();
}, 1000);

// A forgotten tab must not keep the server streaming all night. Hidden for
// five minutes, it stops, and picks the channel up again when it is looked
// at. A web channel's page goes too: it may play a stream of its own (the TV
// Guide Channel page's promo) or sound. With the sleep timer on, a playing
// stream goes to standby at the same point instead, and a key brings it back.
let hiddenTimer = 0, suspendedId = null;
document.addEventListener('visibilitychange', () => {
  beacon.changed();
  if (document.hidden) {
    hiddenTimer = setTimeout(() => {
      if (idle.on && idlePlaying()) { idle.standby('hidden'); return; }
      const ch = tunedChannel();
      if (ch && web.showing) {
        suspendedId = ch.id;
        web.hide();
        stopSurf();
        beacon.changed();
        return;
      }
      if (!player.channel) return;
      suspendedId = player.channel.id;
      player.stop();
      stopSurf();
      beacon.changed();
    }, HIDDEN_STOP_MS);
    return;
  }
  clearTimeout(hiddenTimer);
  if (wakeOnShow) wakeUp();
  if (startPending) autoStart();
  if (suspendedId) {
    const ch = S.channels.find(c => c.id === suspendedId);
    suspendedId = null;
    if (ch && ch.web) tune(ch);   // a web channel: its page again
    else if (ch) { const st = streamOf(ch); player.tune(ch, { stream: st.num, watchSlow: st.hd }); }
  }
  if (Date.now() - S.loadedAt > 60000) refresh();
  render();
});

window.addEventListener('resize', () => { applyLayout(); applyZoom(); render(); });
// The grid measures its titles to place the episode numbers: measure
// again once a theme's font has arrived.
if (document.fonts) document.fonts.addEventListener('loadingdone', () => render());

// Start: the theme, then the splash over the loading guide. The guide is
// read in the meantime and is usually ready by the time the splash fades.
applyTheme(getSetting('theme'));
applyLayout();
const splashDone = showSplash(getSetting('theme'));
refresh();
