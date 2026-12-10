// Viewer settings. They belong to the browser they were set in (kept in
// its localStorage), so a phone, a laptop and a TV can each have their own.

import { THEMES } from './themes.js';

const KEY = 'retro-tv.settings';   // js/theme-boot.js reads the same key before the first paint

// id, label, the choices as [value, label, what it means], and the default.
export const SETTINGS = [
  {
    id: 'theme', label: 'Theme', default: 'cable',
    options: THEMES.map(t => [t.id, t.label, t.help]),
  },
  {
    // Only offered when the server has HD twins (see data.js).
    id: 'quality', label: 'Quality', default: 'sd',
    options: [
      ['sd', 'Standard', 'The 4:3 picture made for the old TV. Lightest on the connection.'],
      ['hd', 'HD', 'The same channels in widescreen 1080p, for modern screens. Needs a faster connection.'],
    ],
  },
  {
    id: 'picture', label: 'Picture', default: 'fit',
    options: [
      ['fit', 'Original', 'The whole 4:3 picture, as on the TV. Widescreen shows have black bars.'],
      ['fill', 'Fill the screen', 'Zooms in while watching to hide the black bars around widescreen shows. For wide monitors.'],
    ],
  },
  {
    id: 'epnum', label: 'Episode numbers', default: 'on',
    options: [
      ['on', 'On', 'Season and episode (S01E02) beside a show\'s title in the guide, the panel and the channel bar.'],
      ['off', 'Off', 'Titles only, as the old guides printed them.'],
    ],
  },
  {
    // The sleep timer (js/idle.js). "Server" is whatever IDLE_TIMEOUT_MIN says.
    id: 'sleep', label: 'Sleep', default: 'server',
    options: [
      ['server', 'As the server says', 'Asks "Are you still watching?" when the show ends after this long without a key press, as set on the server (IDLE_TIMEOUT_MIN; off unless set). No answer: it stops.'],
      ['60', 'After 1 hour', 'After an hour without a key press, asks "Are you still watching?" once the show on then ends. No answer: it stops.'],
      ['90', 'After 90 min', 'After 90 minutes without a key press, asks "Are you still watching?" once the show on then ends. No answer: it stops.'],
      ['180', 'After 3 hours', 'After three hours without a key press, asks "Are you still watching?" once the show on then ends. No answer: it stops.'],
      ['off', 'Off', 'Never asks; plays until you stop it. The server keeps the channel running all that time.'],
    ],
  },
  {
    id: 'warm', label: 'Fast flipping', default: 'on',
    options: [
      ['on', 'On', 'When you stop on a channel while flipping, the next one is started ahead of time, so it appears at once.'],
      ['off', 'Off', 'A channel is only started when you tune to it. Easier on the server, slower to flip.'],
    ],
  },
];

let values = null;

function load() {
  values = {};
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* unreadable: use defaults */ }
  for (const s of SETTINGS) {
    values[s.id] = s.options.some(o => o[0] === stored[s.id]) ? stored[s.id] : s.default;
  }
}

export function getSetting(id) {
  if (!values) load();
  return values[id];
}

// Move a setting to its next (or previous) choice and remember it.
export function cycleSetting(id, step = 1) {
  if (!values) load();
  const s = SETTINGS.find(x => x.id === id);
  const at = s.options.findIndex(o => o[0] === values[id]);
  values[id] = s.options[((at + step) % s.options.length + s.options.length) % s.options.length][0];
  try { localStorage.setItem(KEY, JSON.stringify(values)); } catch { /* private mode */ }
  return values[id];
}

// Set a setting to a given choice (the theme picker) and remember it.
export function setSetting(id, value) {
  if (!values) load();
  const s = SETTINGS.find(x => x.id === id);
  if (!s.options.some(o => o[0] === value)) return values[id];
  values[id] = value;
  try { localStorage.setItem(KEY, JSON.stringify(values)); } catch { /* private mode */ }
  return values[id];
}
