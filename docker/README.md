# Retro TV guide viewer

<p align="center">
  <a href="../README.md">Home</a> &nbsp;·&nbsp;
  <b>Browser app</b> &nbsp;·&nbsp;
  <a href="../pi/README.md">Batocera Pi</a> &nbsp;·&nbsp;
  <a href="../pi-image/README.md">Retro TV box</a> &nbsp;·&nbsp;
  <a href="../roku-tv/README.md">Roku</a> &nbsp;·&nbsp;
  <a href="../ersatztv/README.md">ErsatzTV channels</a>
</p>

A late-90s cable guide in a web browser: open the page, the guide appears,
pick a show, it plays. The show keeps playing in the corner box while you browse.

It is a viewer only. It reads ErsatzTV's channel list, listings and streams, and can change
nothing on the server.

```
browser ──► retro-tv container (nginx)
              ├─ /        the guide (static files)
              └─ /iptv/…  read-only pass-through ──► ErsatzTV
```

## Screens

<table><tr><td align="center"><img src="../docs/img/readme/guide-playing-cable.png" width="600"><br><sub>The guide, with the picture in the corner box</sub></td><td align="center"><img src="../docs/img/readme/watching-cable.png" width="600"><br><sub>Watching: the channel banner over the picture</sub></td></tr></table>

<table><tr><td align="center"><img src="../docs/img/readme/details-cable.jpg" width="600"><br><sub>Show details</sub></td><td align="center"><img src="../docs/img/readme/settings-cable.png" width="600"><br><sub>Settings: theme, quality, picture, fast flipping</sub></td></tr></table>

<table><tr><td align="center"><img src="../docs/img/readme/guide-playing-vapor.png" width="600"><br><sub>The Vaporwave theme</sub></td><td align="center"><img src="../docs/img/readme/details-vapor.png" width="600"><br><sub>Vaporwave details, Audiowide titles</sub></td></tr></table>

<table><tr><td align="center"><img src="../docs/img/readme/splash-cable-1280.png" width="600"><br><sub>The Cable splash, shown on load</sub></td><td align="center"><img src="../docs/img/readme/splash-vapor-1280.png" width="600"><br><sub>The Vaporwave splash</sub></td></tr></table>

<table><tr><td align="center"><img src="../docs/img/readme/themes-guide.jpg" width="600"><br><sub>All nine themes: Cable, Vaporwave, Digital Cable / Satellite, DVR, Media Center / Aqua, Set-Top Web, TV Guide</sub></td><td align="center"><img src="../docs/img/readme/themes-splash.jpg" width="600"><br><sub>Their splashes, in the same order</sub></td></tr></table>

<table><tr><td align="center"><img src="../docs/img/readme/tv-guide-playing-cable.png" width="400"><br><sub>The ?tv layout at the CRT's 640×480</sub></td><td align="center"><img src="../docs/img/readme/tv-details-cable.png" width="400"><br><sub>Details at 640×480</sub></td></tr></table>

## Run it

Needs Docker with Compose, and an ErsatzTV server this machine can reach.

```bash
cd docker
cp .env.example .env        # then set ERSATZTV_URL in .env
docker compose up -d --build
```

Then open <http://localhost:8410>.

`.env` is git-ignored: the server's real address lives only there.

| Setting | Meaning |
|---|---|
| `ERSATZTV_URL` | Where ErsatzTV answers, as seen from this machine: `http://<server-ip>:8409`. No trailing slash. If the server is also on your tailnet, use its tailnet address and the viewer works at home and away. |
| `VIEWER_PORT` | Port the viewer is published on. Default `8410`. |
| `VIEWER_BIND` | Where that port is open. Default `127.0.0.1` (this machine only; see "Reach it from other devices" below). `0.0.0.0` also opens it to every device on the local network, with no login. |
| `WEB_CHANNELS` | Optional. Channels that show a web page instead of their stream, as `<channel number>=<page URL>`, separated by `;`. See "Web channels" below. |
| `TRACKER_URL` | Optional. The [channel tracker](../tracker/README.md) that counts watch time, as `http://<host>:<port>`. See "Watch beacons" below. The tracker's own settings are in its README. |
| `COMPOSE_FILE`, `UPLINK_PORT`, `UPLINK_BIND` | Only for the uplink add-on, below. |

After changing a file under `web/`, run `docker compose up -d --build` again. After changing only
`.env`, `docker compose up -d` is enough.

### If the guide says "Can't reach the TV server"

…although `curl $ERSATZTV_URL/iptv/channels.m3u` works on the machine itself: containers on
Docker's bridge networks cannot reach other machines there. Some distributions ship with IP
forwarding switched off (`sysctl net.ipv4.ip_forward` prints `0`), and Docker needs it.

Either switch forwarding on (a system setting; your call), or use the uplink add-on, which needs no
system change. Add this line to `.env` and run `docker compose up -d --build` again:

```
COMPOSE_FILE=compose.yaml:compose.uplink.yaml
```

That starts a second small container, `retro-tv-uplink`, on the host's network. The viewer sends
its ErsatzTV requests to it and it passes them on. It listens on the Docker bridge address only
(`172.17.0.1:8411`; change with `UPLINK_BIND` and `UPLINK_PORT`), so other machines cannot reach it.
The [channel tracker](../tracker/README.md)'s session poller, when the tracker runs, goes through
it too (only `GET /api/sessions`, with the tracker's own API key); the add-on does not start the
tracker by itself.

## Reach it from other devices

The viewer's port is published on loopback, so out of the box only this machine can open it.
Two ways to let phones, tablets and other computers in:

- **On the home network:** set `VIEWER_BIND=0.0.0.0` in `.env` and run `docker compose up -d`.
  The viewer is then at `http://<this machine's address>:8410` for every device on the network,
  with no login.
- **Through a reverse proxy:** point any proxy that can reach `127.0.0.1:8410` at it (Caddy,
  nginx, Traefik). That gives it a name and HTTPS, and with a VPN such as Tailscale it works
  away from home too. One option is [Gantry](https://github.com/awall451/gantry), a Docker
  dashboard with a reverse proxy built in, by the same author: it finds the container by its
  published port and serves it as `http://retro-tv.localhost` and, over Tailscale,
  `https://retro-tv.<your domain>`.

Keep it on your own network or VPN. Do not publish it to the internet: there is no login.

## Using it

| | Keyboard | Controller | Mouse / touch |
|---|---|---|---|
| Move around the guide | Arrow keys | D-pad or left stick | Drag the grid, or the wheel (Shift + wheel for time) |
| Watch the highlighted show | Enter | A / Cross | Click or tap it |
| Show details | I | X / Square | Right-click or long-press |
| Back (guide ⇄ picture) | Esc or Backspace | B / Circle | Tap the picture, then **Guide** |
| Channel up / down while watching | Page Up / Page Down, or Up / Down | R1 / L1, or D-pad | **Ch +** / **Ch −** on the banner |
| Page through channels in the guide | Page Up / Page Down | L1 / R1 | Drag |
| Go to a channel by number | Type the number | | |
| Channel banner while watching | Enter | A / Cross | Click or tap the picture |
| Use the banner's buttons | Left / Right, then Enter | D-pad left / right, then A / Cross | Click or tap them |
| Sound on / off | M | | **Mute** on the banner |
| Browser full screen | F | | **Full screen** on the banner, or double-click the picture |
| Settings | S | Y / Triangle, or Start | The cog, top right of the guide |
| Re-read the listings now | R | | |

- Select always tunes the channel and goes straight to the picture, even on a show that has not
  started yet: you get what is on now, like a real TV.
- The mouse pointer hides after 3 seconds without movement and comes back when the mouse moves,
  in every layout (including `?tv` on the Pi box, so a plugged-in mouse still works).
- Up and Down keep your place in time. They never jump back to "now".
- Down on the last channel wraps round to the first, and Up on the first to the last. Holding Up
  or Down speeds up the longer it is held, and stops at the end of the list.
- The right shoulder button always heads for higher channel numbers: a page down in the guide,
  channel up while watching.
- Short programmes that share a title (cartoon shorts) are drawn as one cell per half hour. The
  details screen lists them one by one.
- Times are shown in the viewing device's own time zone.
- The page remembers the last channel. Next time it opens on the guide with that channel already
  playing in the corner box, like a television being switched on (the first channel on a first
  visit). A browser that will not play sound before a key press or click starts it muted and
  says so. A tab opened in the background waits until it is looked at.
- **The splash.** Opening or reloading the page shows the theme's splash for about 2½ seconds
  while the listings load: a little television for Cable, a sunset over a scrolling grid for
  Vaporwave, and a scene in each newer theme's style (a glowing orb, a dish in orbit, a friendly
  TV, a green play button, a gel icon, a sunburst, a still of the TV Guide Channel). The scenes are drawn in
  `js/splash.js`; the grid is a true perspective projection,
  so the same code can draw it on a Pi's boot screen.
- **Making a theme.** A theme is a `[data-theme="…"]` block of tokens in `css/guide.css`, an
  entry in `js/themes.js` and a splash scene in `js/splash.js`. Besides colours and faces, a
  theme can set the shape tokens: fills that are gradients (`--fill-program`, `--fill-sel`…),
  corner radius (`--r`, `--r-chan`, `--frame-r`), gloss or bevels (`--cell-shadow`), a glow on
  the highlight (`--sel-shadow`), a backdrop behind the picture (`--band`), letter case and
  spacing. The grid's geometry stays the same in every theme. Theme ids are lowercase letters
  only (`js/theme-boot.js` checks). The Roku app has all nine too, with flat fills where this page has gradients
  (`../roku-tv/README.md`), and the Retro TV box's boot splash follows the theme.
- Add `?tv` to the address for the plain 640×480 layout, whatever the window's shape.
- Add `&screen=4:3` when the screen shows the window as 4:3 whatever its pixel count (a CRT fed
  720×480 from the Pi's composite jack): the page is laid out for square pixels and stretched.
- Add `?watch` to start in the picture instead of the guide: after the splash, the channel
  watched last time (the first channel on a first visit) plays in the full window with no key
  pressed, for a screen nobody stands at. `?watch=5` starts on channel 5 instead, falling back
  to the last-watched channel if the guide has no channel 5. Back or Escape opens the guide as
  usual. It combines with the others: `?tv&watch`, `?watch&screen=4:3`. Where the browser
  allows no sound before the first key, the picture starts muted, as it does in the guide.
- **Full screen** on a phone or tablet also turns the screen on its side. (iPhones cannot put a
  page in full screen; there the button hands the picture to the phone's own video player.)

### Settings

The cog opens settings. They are kept by the browser they were set in, so each device has its own.

| Setting | Choices |
|---|---|
| Theme | **Cable**: the late-90s guide, navy and yellow, flat cells. **Vaporwave**: purple cells, pink highlights, cyan text, chrome titles. **Digital Cable**: black and deep blue, glossy rounded bars, a glowing light-blue highlight. **Satellite**: navy into purple, rounded tabs, gold. **DVR**: soft blues, rounded white pills, green highlight. **Media Center**: glassy see-through tiles, green glow, a thin face. **Aqua**: light pinstripes, white rounded cells, a blue gel highlight. **Set-Top Web**: purple and black, chunky bevelled buttons, capitals. **TV Guide**: the look of the TV Guide Channel page below (channel 1), with its colours, 3-D frames, shadowed lettering and the PrevueGrid font; the highlight is a solid yellow box. Each theme has its own splash (below); changing the theme replays it. The looks are in the style of their era; no real logos or names. |
| Quality | **Standard**: the 4:3 picture made for the old TV. **HD**: the same channels in widescreen 1080p. The guide, names and numbers do not change. Only shown when the server has HD twins (below). |
| Picture | **Original**: the whole 4:3 picture, as on the TV. **Fill the screen**: while watching, zooms in until the black bars around a widescreen show are off the screen; a true 4:3 show is left as it is. For wide monitors. The zoom follows the picture, so it can change when a 4:3 commercial follows a widescreen film. |
| Episode numbers | **On** (the default): a show's season and episode, as `S01E02` (`S01E02-E03` for a double episode), after its title in the guide and before the episode's name in the panel and the channel bar. A long title is cut short before the number is; a cell too small for both shows only the title. Films and programmes without numbers show none. **Off**: titles only. The numbers come from the guide data (ErsatzTV's `episode-num`). |
| Sleep | **As the server says** (`IDLE_TIMEOUT_MIN`, off unless set), **After 1 hour**, **After 90 min**, **After 3 hours** or **Off**: when to ask "Are you still watching?" (see "Sleep timer" below). |
| Fast flipping | **On**: once you stop flipping for a moment, the next channel is warmed up (see below). **Off**: channels start only when tuned. |
| Power | Only on the [Pi box](../pi-image/README.md): **Power off**, pressed twice, shuts the box down cleanly. A read-only **Network** line under it shows how the box is connected (wired, or the Wi-Fi band and signal). |

### Sleep timer

Every channel being watched is a live transcode on the server, and a television left on all night
keeps one running. The sleep timer asks, the way streaming services do:

- **Idle** means no key, remote button, controller button, click, touch or wheel turn for the
  sleep time (a moving mouse counts too). Any of them restarts the count.
- **It never cuts into a programme.** Once the time is up, the viewer waits for the end of the
  show on the channel being watched (its stop time in the guide data) and only then asks
  **ARE YOU STILL WATCHING?**, with a countdown and "press any key". A show running more than
  three hours past that point, or a channel without listings, gets the question at once.
- **A key answers it** and the channel plays on; that key does nothing else.
- **No answer**: the stream stops completely (the player lets go of the channel, so the server
  ends its transcode about a minute later, as for any channel nobody watches) and a standby
  screen stays up: near black, a small dim "STANDBY" card with the clock, and "press any key to
  resume". The card moves a little every minute, so a CRT or an OLED left like this all night
  has nothing to burn in. A key or a click (a moving mouse alone does not) starts the same
  channel again.
- **A hidden tab** (another tab, a minimised window, a phone's home screen) goes to the same
  standby screen after five minutes, without asking, while the timer is on. With it off, a hidden
  tab stops after five minutes and picks the channel up again by itself (see "Good to know").

The server sets the time for every device; each device can choose its own under Settings, Sleep.

| Variable | Default | Meaning |
|---|---|---|
| `IDLE_TIMEOUT_MIN` | `0` (off) | Minutes without input before the question. 90 is a good start for a box that is a TV. |
| `IDLE_PROMPT_SEC` | `60` | How long the question waits for a key. |

Put them in `.env` (compose passes them on) and run `docker compose up -d`; on the Pi box they go in
`/etc/retro-tv.env`, then `sudo pi-image/setup.sh`. They reach the app as the `idle` key of
`/config.json` (`web/config.d/idle.sh`, see "Server settings"). To try it without waiting, add
`?idle=1&idleprompt=15` to the address: a one-minute timer and a 15-second question, for that
page only.

On the [Pi box](../pi-image/README.md) with an HDMI TV, switching the TV off goes to standby at
once and switching it on resumes, when the box's HDMI-CEC service is running (`/pi/cec`).

### HD twins on the server

HD is not a second set of channels in the guide. For each channel the server can have a hidden
"twin" that plays the same programme at the same time in HD, and the Quality setting makes the
viewer ask for the twin instead. The viewer recognises a twin in ErsatzTV's channel list by two
things:

- its **Group** is `HD`
- its **number** is the channel's number plus 1000 (channel 1 → 1001); plus 100, the older
  numbering, is still recognised

In ErsatzTV a twin is a channel with Playout Source **Mirror**, Mirror Source Channel set to the
channel it copies, an HD FFmpeg profile, Streaming Engine **Next**, and **Show In EPG** on (so Kodi gets guide data for it).
See `../ersatztv/README.md` ("HD copies of every channel") for why not Legacy.
A channel without a twin simply plays in Standard.

### Web channels

A channel can show a web page instead of its stream: a weather loop, a live camera, a clock.
The page runs in the browser that watches it, full window (and in the corner box in the guide),
so the server encodes nothing for it. The channel's row in the guide, its name and its listings
still come from ErsatzTV as before, and devices that play ErsatzTV directly (Kodi, the Roku app)
keep playing the channel's own stream. Give the channel something to play there.

A web channel has to be a real channel in ErsatzTV. The viewer takes its channel list from
ErsatzTV and matches each `WEB_CHANNELS` entry to it by channel number; a number ErsatzTV does
not have is not in the guide, so its page never shows. Make the channel in ErsatzTV first (any
content will do), then name its number here.

Set `WEB_CHANNELS` in `.env`, then `docker compose up -d`:

```
WEB_CHANNELS=192=https://weather.example/?kiosk=true;250=https://cam.example/live
```

- **Format:** `<channel number>=<URL>`, entries separated by `;` (or spaces). The URL must
  start with `http://` or `https://`, or be a path on the viewer itself starting with a single
  `/`. It must be plain ASCII without spaces, `;`, quotes, backslashes, `<`, `>` or control
  characters: percent-encode those (`%3B`, `%22`, ...). A site's host must be a name or an IPv4
  address; a frame policy cannot name an IPv6 address (`http://[fd00::7]/`), so give such a
  site a host name (in DNS or the hosts file of the machine that runs the browser). A port
  must be 1-65535, and the URL cannot carry a user name or password (`user:pw@host`). A bad
  entry is skipped with a line in the container log that names only its channel number and
  the reason, never the URL; the rest still work. A channel listed twice keeps its last entry.
- **A page of the viewer's own** is given as a path, so it works under whatever address the
  viewer is opened with (the Pi box's `127.0.0.1:8410` as well as a browser's). For example the
  TV Guide Channel page (below) as a channel, its top half playing that channel's own stream:
  `7=/tvguide.html?tv&promo=7`. Give ErsatzTV's channel 7 the promos and trailers to play; Kodi
  and the Roku app show that stream on 7. Such a page shares the viewer's origin, so the sandbox
  below does not hold it in: list only the viewer's own pages that way.
- **Security:** the viewer's Content-Security-Policy allows frames only from the sites named in
  the setting (`frame-src`, built from each URL's scheme, host and port; never `*`), plus the
  viewer itself (`'self'`). Without the setting it stays as it was. The page itself must allow
  being framed by the viewer's address: no `X-Frame-Options`, or a `frame-ancestors` that names
  the viewer. The viewer's own pages allow it (`frame-ancestors 'self'`): only the viewer can
  frame them.
- **The page is to watch, not to use.** It gets no clicks and never keeps the keyboard focus,
  so the keys, remote and controller go on steering the viewer: channel up and down, the guide
  and typed numbers work as on any channel. It runs sandboxed (scripts and its own storage; no
  popups, forms or navigating away) with `allow="autoplay; fullscreen"`. **Mute** cannot reach
  a page's own sound.
  The page is told the viewer's origin (`Referer` with scheme, host and port, never a path):
  embedded players such as YouTube's refuse to play without it (error 153). A YouTube playlist
  works as a channel through its embed address,
  `https://www.youtube-nocookie.com/embed/videoseries?list=<playlist>&autoplay=1&loop=1&rel=0&controls=0`,
  if its videos allow embedding; it starts at the playlist's first video on every tune.
- **Leaving the channel removes the page,** sound and all. HD and "Fill the screen" do not
  apply to web channels; the box is 4:3.
- **Sound:** the page may start its own sound (music on a weather loop) only if the browser
  allows it: after a key press or click on the viewer, or always on the [Pi box](../pi-image/README.md),
  whose kiosk runs Chromium with `--autoplay-policy=no-user-gesture-required`.
- The map reaches the app as `webChannels` in the server settings (`/config.json`, see
  "Server settings" below; written by `web/config.d/web-channels.sh`). On the Pi box, set
  `WEB_CHANNELS` in `/etc/retro-tv.env` and run `setup.sh` again. That file is read by a shell, so put the
  value in single quotes (`WEB_CHANNELS='192=https://…?a=1&b=2'`): unquoted, a URL is cut off
  at its first `&` and the channel silently shows its stream.

### Watch beacons

With `TRACKER_URL` set, the viewer tells the [channel tracker](../tracker/README.md) (an optional
second container, `docker compose --profile tracker up -d`) which channel it is playing: once a
stream's first frame, every minute while playing, and on leaving. Each beacon is a small `text/plain`
POST to `<TRACKER_URL>/api/watch/beacon` with the channel number, HD or not, the channels being
warmed for fast flipping, the kind of screen (`tv`, `mobile`, `desktop`) and a random id kept in
the browser's storage (`retro-tv.client-id`), so the tracker can join one screen's minutes.
Nothing else: no titles, no names. A stream counts only while it really plays: not while it
tunes, retries or sits buffering (a picture that has not moved for 20 seconds sends a stop
beacon), and also in a hidden tab until the viewer stops it there. With the [sleep timer](#sleep-timer) on, each beacon also carries
`idle` (seconds since the last key press, click or touch) and `idleAfter` (the sleep time in
seconds), so the tracker can keep a TV left on with nobody at the controls apart from watching;
going to standby sends a stop beacon. With the timer off, beacons carry neither.

- `TRACKER_URL` is the address browsers use, so not `localhost` unless every viewer runs on this
  machine. If the viewer is opened over `https://`, the tracker must be `https://` too.
- At start the setting goes into `/config.json` as `"tracker": {"url": "<origin>"}`
  (`web/config.d/tracker.sh`, see "Server settings") and the tracker's origin is added to the
  Content-Security-Policy's `connect-src`. Without it (or with a value that is not a plain
  `http(s)://host[:port]`, which is skipped with a warning in the log) the key is missing,
  nothing is sent and `connect-src` is `'self'`.
- The tracker accepts beacons only from the viewer's own address (`TRACKER_ORIGINS` there;
  localhost is always allowed).
- On the [Retro TV box](../pi-image/README.md), set `TRACKER_URL` in `/etc/retro-tv.env` and run
  `setup.sh` again.

### Padding and slow connections

A live channel only exists a little ahead of real time: the server keeps the last ~40 seconds
of 4-second segments and makes new ones about as fast as they play. Out of the box the player
(hls.js) plays 3 segments behind the newest, so a dip in the connection longer than ~12 seconds
empties the buffer and the picture stops. `js/player.js` keeps more in hand:

- **It plays further back** (7 segments, ~28 s). Joining a channel that is already running
  starts that far back at once.
- **On a channel that has just started** there is nothing older yet, so playback runs 4% slow
  (pitch kept, hard to notice) until about 26 seconds are queued, then normal speed. That takes
  a few minutes; measured: 14 s of padding at the start, about 1 s more every 25 s.
- **HD that cannot keep up drops to Standard.** While watching an HD twin, every segment's
  download time is compared with its length. If the last four took more than 85% of their
  playing time to fetch, or the picture stalled twice in a minute, the viewer switches to the
  channel's Standard stream and says "Slow connection: switched to Standard". It stays on
  Standard for 10 minutes, then the next tune tries HD again. Choosing a Quality by hand ends it
  at once. Each device decides for itself: a phone on mobile data can drop to Standard while a
  TV on Wi-Fi stays HD. Tested with the connection throttled to 3 Mbps: HD ran dry within 15 s
  and switched at ~18 s; Standard then played without stalling.
- Add `?debug` to the address to get `rtvPlayer.stats()` in the browser console: live latency,
  seconds queued, playback rate, bandwidth estimate.

Safari on iPhones plays HLS itself, so none of this applies there.

**"Fill the screen" in Firefox for Android.** The bar finder (`js/bars.js`) looks at a tiny copy
of the frame twice a second. Firefox for Android gives a 2D canvas an all-black copy of
hardware-decoded video (no error; every pixel 0), so the bars were never found. After six
pure-black reads in a row during playback the finder switches to reading the frame through
WebGL, which Firefox does show; if that is blind too it stops. `?debug` shows which way it is
reading (`method 2d / webgl / none`).

Other players that read ErsatzTV's channel list directly (Kodi) will see the twins as extra
channels unless they skip the `HD` group (filter the M3U, or show only the channel group the
normal channels are in). More on twins: [`../ersatztv/README.md`](../ersatztv/README.md), "HD
copies of every channel".

### The TV Guide Channel page

`tvguide.html` is a second page on the same server: the scrolling listings channel of the late
1990s, drawn from the same channel list and guide data. It follows the Amiga "Prevue Grid"
software the channel ran until 2000, as the Prevue fan community measured it: navy rows and a
brighter time bar, yellow channel numbers and times, grey listings with a heavy black shadow,
bevelled frames, triangle arrows for shows running past the 90-minute window, "No Data" in the
holes, and the PrevueGrid font, a fan conversion of the Amiga lettering whose rating badges are
glyphs of their own (`fonts/PrevueGrid-NOTICE.txt`). Every channel scrolls past in turn, about two
seconds a row, parking on the first channels for a few seconds at the top of every pass, under a
clock with seconds. The top half is split as the channel's was: a 4:3 video box on one side and a
text promo on the other, the sides swapping every few minutes. The video is a channel's live
stream, `&promo=<channel number>`, so the promos, commercials and infomercials are a channel
curated on the server like everything else and the page stores nothing; without it the box is
black. The text side cycles "coming up" cards built from the listings, a fresh one every twelve
seconds: the channel, the show in quotes with its rating, when it is on, the channel number. It
takes the same `?tv` and `&screen=4:3` parameters as the guide. The [Pi box](../pi-image/README.md) can show it as its page
(`PAGE=tvguide`, `TVGUIDE_PROMO=`), and [tvguide/](tvguide/README.md) is the generator that
streams it, so ErsatzTV can carry it as a channel of its own.

### Server settings

Settings that belong to the server rather than to one screen (those that
come from `.env`, or from `/etc/retro-tv.env` on the Pi box) reach the app
through one file, `/config.json`. When the container starts,
`web/config.envsh` runs each piece in `web/config.d/` (one per feature);
a piece checks its variables, adds its key to the file, and adds any other
site the page has to reach to the Content-Security-Policy. A bad value is
skipped with a warning in the log, and the container still starts. The
Pi box's `setup.sh` runs the same script and keeps the file in
`/var/lib/retro-tv/`, outside the app folder. With nothing set the file is
`{}` and the policy is the same as before.

## Good to know

- **One stream while watching.** Each stream is a live transcode on the server. Highlighting
  shows in the guide streams nothing; only the channel you watch is streamed.
- **Flipping channels warms up the next one.** After a channel up or down, once you have stayed
  on a channel for 3 seconds and its picture plays, the viewer starts the next channel in the
  same direction on the server ahead of time, so the following flip shows a picture in a
  fraction of a second instead of 2 to 4. Only one channel is warmed at a time, none while you
  are still flipping, and it stops 30 seconds after your last flip. Choosing from the guide or
  typing a number is always a cold start.
- **Flipping skips the channels in between.** The banner shows each channel's name and programme
  at once, but a channel's stream is only asked for once you stop on it: a single change starts
  after 0.3 seconds, and while you keep changing channels (each change within 3 seconds of the
  last) only once no further change has come for 1.8 seconds. Measured: twenty channel-ups one
  second apart ask the server for 2 streams (the first channel passed and the one landed on),
  then one warm-up; before, they asked for 20 streams and 20 warm-ups. Every stream started
  keeps the server busy for about 90 seconds after you leave it (see below).
- **The server can only run so many channels at once** (8 on a consumer NVIDIA card), and a
  channel keeps running there for a while after you leave it (about 90 seconds on ErsatzTV
  v26). Surfing through more than that in one stretch fills the server: the new channel then
  fails until older ones time out. The viewer retries by itself.
- **A hidden tab stops after 5 minutes** and picks the channel up again when you come back, so a
  forgotten tab does not keep the server working all night. With the sleep timer on it shows
  the standby screen instead; a key picks the channel up again (see
  "Sleep timer").
- **Sound may start off.** Browsers allow sound only after a key press or click on the page. A
  controller button does not count, so if you start with a controller you may see "Sound is off":
  press any key or click once.
- **Listings refresh** every 15 minutes, when the tab comes back into view, and on R.
- Checked in Chrome on Linux (desktop and phone-sized windows). Safari and iPhones use the
  browser's own HLS player instead of hls.js; that path has not been tried on a real device yet.

## What gets through to ErsatzTV

Only `GET` requests, and only these paths (see `web/nginx.conf.template`):

| Path | What |
|---|---|
| `/iptv/channels.m3u` | Channel list |
| `/iptv/xmltv.xml` | Listings |
| `/iptv/channel/<n>.m3u8` | A channel's HLS entry playlist |
| `/iptv/session/<n>/…` | The live playlist and video segments behind it |
| `/iptv/logos/…`, `/iptv/artwork/…` | Channel logos, posters and stills |

Everything else, including ErsatzTV's web pages and all of `/api/`, answers 404 here. The viewer
never uses ErsatzTV's API key.

ErsatzTV writes its own address into those files. The proxy asks under a made-up host name and
cuts that origin out of the text, so the browser only ever sees paths on the viewer.

Check it yourself:

```bash
B=http://127.0.0.1:8410
curl -s $B/iptv/channels.m3u | grep -c '://'              # 0: no addresses left
curl -s $B/iptv/xmltv.xml | grep -c '://'                 # 0
curl -s -o /dev/null -w '%{http_code}\n' $B/api/sessions  # 404
curl -s -o /dev/null -w '%{http_code}\n' $B/iptv/channel/1.ts   # 404
ffprobe "$B/iptv/channel/1.m3u8?mode=segmenter"           # h264 640x480 + aac
```

## Files

```
docker/
├── compose.yaml              the viewer (one read-only container, port on loopback), the TV Guide generator (profile "tvguide") and the channel tracker (profile "tracker", ../tracker/)
├── compose.uplink.yaml       add-on for hosts whose containers cannot route out
├── .env.example              copy to .env
├── tvguide/                  the TV Guide Channel generator: the page rendered and streamed as HLS for ErsatzTV
├── web/
│   ├── Dockerfile            pinned nginx (unprivileged) + the app
│   ├── nginx.conf.template   static files and the read-only /iptv/ proxy
│   ├── config.envsh          server settings -> /config.json and the CSP (below, "Server settings")
│   ├── config.d/             one piece per feature with a server setting
│   │   └── tracker.sh        TRACKER_URL -> "tracker" and the CSP's connect-src (watch beacons)
│   ├── uplink/               the uplink's nginx config (same image)
│   └── app/
│       ├── index.html
│       ├── tvguide.html      the TV Guide Channel page (below), with css/tvguide.css and js/tvguide.js
│       ├── css/guide.css     colors, type, the 2 px grid
│       ├── js/data.js        reads the channel list and listings
│       ├── js/player.js      the one video player (hls.js, or Safari's own)
│       ├── js/warm.js        keeps the next channel running while flipping
│       ├── js/web.js         web channels: a page in the picture's box instead of the video

│       ├── js/beacon.js      watch beacons for the channel tracker (TRACKER_URL)
│       ├── js/bars.js        finds black bars in the picture (for "Fill the screen")
│       ├── js/settings.js    the settings and where they are kept
│       ├── js/idle.js        the sleep timer: "Are you still watching?" and the standby screen
│       ├── js/config.js      reads the server settings (/config.json) once
│       ├── js/themes.js      the themes (Cable, Vaporwave and seven more): names, splash, browser tint
│       ├── js/theme-boot.js  puts the saved theme on <html> before the first paint
│       ├── js/splash.js      the splash scenes and the perspective floor grid
│       ├── js/app.js         the guide, the three screens, every input
│       ├── fonts/            the themes' fonts (SIL Open Font License) and PrevueGrid for the TV Guide page and theme (see its NOTICE)
│       └── vendor/           hls.js 1.7.3 (Apache-2.0), served from here, not a CDN
└── design/mockup.html        the original design mockup
```

No build step: the app is plain HTML, CSS and JavaScript modules.

## Troubleshooting

| Seen | Cause and fix |
|---|---|
| "Can't reach the TV server. Trying again…" | The container cannot reach `ERSATZTV_URL`. Try `curl $ERSATZTV_URL/iptv/channels.m3u` on this machine. If that fails, fix the address in `.env`, then `docker compose up -d`. If it works, see the uplink add-on under "Run it". |
| "Channel unavailable, retrying…", or ErsatzTV's own error picture, after surfing | Too many channels were started in a short time and the server ran out of video encoders. Wait a minute; it retries by itself. |
| "Channel unavailable, retrying…" on one channel only | The server did not start that stream. It retries by itself; if it keeps failing, look at that channel in ErsatzTV. |
| `compose up` fails with "copy .env.example to .env" | Do that, and set `ERSATZTV_URL`. |
| Port 8410 is taken | Set another `VIEWER_PORT` in `.env`, then `docker compose up -d`. Update any reverse-proxy route to the same number. |
| The guide shows old listings | Press R. The server's schedules are sometimes rebuilt. |
| A picture inside the picture has black bars | That is how the file was made (a widescreen show on a 4:3 channel), not the viewer. |
