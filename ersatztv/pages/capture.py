#!/usr/bin/env python3
"""Show a web page in a hidden browser and pass its picture and sound on as MPEG-TS over HTTP.

Nothing runs until the first request for a page. The browser and the encoder start then, every
later request joins the same stream, and both stop a while after the last request has gone.
"""
import http.server
import json
import os
import queue
import re
import shutil
import signal
import subprocess
import threading
import time

PORT = int(os.environ.get("CAPTURE_PORT", "8091"))
PAGES = os.environ.get("PAGES_FILE", "/pages/pages.json")
# Seconds a page keeps running with nobody watching, so changing channel and back is instant.
IDLE_SECONDS = int(os.environ.get("IDLE_SECONDS", "120"))
# "vaapi", "x264" or "auto" (VAAPI when a test encode on the render device works).
ENCODER = os.environ.get("ENCODER", "auto")
RENDER_DEVICE = os.environ.get("RENDER_DEVICE", "/dev/dri/renderD128")
BROWSER = os.environ.get("BROWSER", "chromium")
SLATE_TEXT = os.environ.get("SLATE_TEXT", "PLEASE STAND BY")
FONT = os.environ.get("SLATE_FONT", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")
WORK = os.environ.get("WORK_DIR", "/tmp/capture")
PACKET = 188
CHUNK = PACKET * 348
# A viewer this many chunks behind is too slow to keep; it is dropped, the rest carry on.
BACKLOG = 400

LOCK = threading.Lock()
RUNNING = {}
DISPLAYS = set()
VAAPI = None


def log(*parts):
    print(time.strftime("%F %T"), *parts, flush=True)


def page_settings(name):
    """One page's settings from the page list, or None. The list is reread on every request."""
    try:
        with open(PAGES) as handle:
            entry = json.load(handle).get(name)
    except (OSError, ValueError) as error:
        log("page list:", error)
        return None
    if isinstance(entry, str):
        entry = {"url": entry}
    if not isinstance(entry, dict) or not re.match(r"https?://", str(entry.get("url", ""))):
        return None
    try:
        settings = {"url": entry["url"],
                    "width": int(entry.get("width", 640)) // 2 * 2,
                    "height": int(entry.get("height", 480)) // 2 * 2,
                    "fps": int(entry.get("fps", 30)),
                    "reload_hours": float(entry.get("reload_hours", 0)),
                    "settle_seconds": float(entry.get("settle_seconds", 8))}
    except (TypeError, ValueError):
        return None
    if not (160 <= settings["width"] <= 1920 and 120 <= settings["height"] <= 1080
            and 5 <= settings["fps"] <= 60):
        return None
    return settings


def vaapi_works():
    """True if the render device encodes H.264. Tested once, with a one-frame encode."""
    global VAAPI
    if VAAPI is None:
        if ENCODER == "x264" or not os.path.exists(RENDER_DEVICE):
            VAAPI = False
        else:
            try:
                test = subprocess.run(
                    ["ffmpeg", "-v", "error", "-nostdin", "-vaapi_device", RENDER_DEVICE,
                     "-f", "lavfi", "-i", "color=s=640x480:r=30", "-frames:v", "1",
                     "-vf", "format=nv12,hwupload", "-c:v", "h264_vaapi", "-f", "null", "-"],
                    capture_output=True, stdin=subprocess.DEVNULL, timeout=20)
                VAAPI = test.returncode == 0
                if not VAAPI:
                    log("VAAPI not usable:", test.stderr.decode(errors="replace").strip()[-200:])
            except (OSError, subprocess.TimeoutExpired) as error:
                VAAPI = False
                log("VAAPI not usable:", error)
        log("encoder:", "h264_vaapi" if VAAPI else "libx264")
    return VAAPI


def wait_for(test, seconds):
    end = time.time() + seconds
    while time.time() < end:
        if test():
            return True
        time.sleep(0.05)
    return False


class Page:
    """One page being shown: its display, sound sink, browser and encoder, and who is watching."""

    def __init__(self, name, settings):
        self.name, self.settings = name, settings
        self.viewers = set()
        self.processes = {}
        self.stopped = threading.Event()
        self.last_viewer_left = time.time()
        self.display = next(n for n in range(100, 200) if n not in DISPLAYS)
        DISPLAYS.add(self.display)
        self.sink = "page_" + re.sub(r"[^a-z0-9]", "_", name)
        self.sink_module = None
        self.profile = os.path.join(WORK, name)
        self.env = dict(os.environ, DISPLAY=":%d" % self.display, PULSE_SINK=self.sink)

    def spawn(self, key, command, **options):
        self.processes[key] = subprocess.Popen(command, env=self.env, stdin=subprocess.DEVNULL,
                                               start_new_session=True, **options)
        return self.processes[key]

    def start(self):
        width, height, fps = (self.settings[k] for k in ("width", "height", "fps"))
        size = "%dx%d" % (width, height)
        self.spawn("display", ["Xvfb", ":%d" % self.display, "-screen", "0", size + "x24",
                               "-nocursor", "-nolisten", "tcp"], stderr=subprocess.DEVNULL)
        if not wait_for(lambda: os.path.exists("/tmp/.X11-unix/X%d" % self.display), 5):
            raise RuntimeError("the display did not start")
        # The picture until the browser has drawn: a card in a window of its own, which the
        # browser later covers. (A picture set as the display's background is not captured.)
        os.makedirs(WORK, exist_ok=True)
        slate = os.path.join(WORK, self.name + ".png")
        text = SLATE_TEXT.replace("\\", "").replace("'", "").replace(":", " ").replace("%", "")
        subprocess.run(
            ["ffmpeg", "-v", "error", "-nostdin", "-y", "-f", "lavfi", "-i",
             "color=c=0x10184a:s=" + size, "-frames:v", "1", "-vf",
             "drawtext=fontfile=%s:text='%s':fontcolor=0xd8d8d8:fontsize=h/12:"
             "x=(w-text_w)/2:y=(h-text_h)/2" % (FONT, text), slate],
            stdin=subprocess.DEVNULL, timeout=20)
        if os.path.exists(slate):
            self.spawn("card", ["feh", "--borderless", "--geometry", size + "+0+0", slate],
                       stderr=subprocess.DEVNULL)
        loaded = subprocess.run(
            ["pactl", "load-module", "module-null-sink", "sink_name=" + self.sink,
             "rate=48000", "channels=2"], capture_output=True, text=True, timeout=10)
        if loaded.returncode != 0:
            raise RuntimeError("no sound sink: " + loaded.stderr.strip()[-200:])
        self.sink_module = loaded.stdout.strip()

        command = ["ffmpeg", "-v", "error", "-nostdin"]
        if vaapi_works():
            command += ["-vaapi_device", RENDER_DEVICE]
        command += ["-f", "x11grab", "-draw_mouse", "0", "-framerate", str(fps),
                    "-video_size", size, "-i", ":%d" % self.display,
                    "-f", "pulse", "-fragment_size", "4096", "-i", self.sink + ".monitor",
                    "-fps_mode", "cfr", "-r", str(fps)]
        # A key frame every second, so a viewer who joins has a picture within a second.
        if vaapi_works():
            command += ["-vf", "format=nv12,hwupload", "-c:v", "h264_vaapi", "-b:v", "5M",
                        "-maxrate", "6M", "-g", str(fps), "-bf", "0",
                        # This encoder states the picture format once, at the start; repeat it
                        # on every key frame, or a viewer who joins later cannot decode.
                        "-bsf:v", "dump_extra=freq=keyframe"]
        else:
            command += ["-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency",
                        "-pix_fmt", "yuv420p", "-b:v", "4M", "-maxrate", "5M", "-bufsize", "5M",
                        "-g", str(fps)]
        command += ["-c:a", "aac", "-b:a", "160k", "-ar", "48000",
                    "-ac", "2", "-f", "mpegts", "-mpegts_flags", "+resend_headers",
                    "-pat_period", "0.5", "-flush_packets", "1", "-"]
        encoder = self.spawn("encoder", command, stdout=subprocess.PIPE, bufsize=0)
        threading.Thread(target=self.pump, args=(encoder,), daemon=True).start()
        self.start_browser()
        threading.Thread(target=self.watch, daemon=True).start()
        log(self.name, "started on display :%d" % self.display)

    def start_browser(self):
        shutil.rmtree(self.profile, ignore_errors=True)
        width, height = self.settings["width"], self.settings["height"]
        self.browser_started = time.time()
        self.spawn("browser", [
            BROWSER, "--kiosk", "--no-first-run", "--no-default-browser-check", "--no-sandbox",
            "--disable-gpu", "--disable-dev-shm-usage", "--disable-infobars",
            "--disable-translate", "--disable-features=Translate,MediaRouter",
            "--disable-session-crashed-bubble", "--noerrdialogs", "--hide-scrollbars",
            "--autoplay-policy=no-user-gesture-required", "--force-device-scale-factor=1",
            "--window-position=%d,0" % width, "--window-size=%d,%d" % (width, height),
            "--user-data-dir=" + self.profile, "--app=" + self.settings["url"]],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        threading.Thread(target=self.reveal, args=(self.processes["browser"],), daemon=True).start()

    def reveal(self, browser):
        """The browser opens beside the display, so its blank first seconds are not on air.
        Move it into view once the page has had time to draw; the card shows until then."""
        if self.stopped.wait(self.settings["settle_seconds"]):
            return
        for _ in range(20):
            if browser.poll() is not None or self.stopped.is_set():
                return
            moved = subprocess.run(
                ["xdotool", "search", "--onlyvisible", "--class", "chrom", "windowmove", "%@", "0", "0",
                 "windowraise", "%@"],
                env=self.env, capture_output=True, stdin=subprocess.DEVNULL)
            if moved.returncode == 0:
                return
            time.sleep(0.5)
        log(self.name, "the browser window did not appear")

    def pump(self, encoder):
        """Hand the encoder's output to every viewer, in whole transport packets."""
        held = b""
        while True:
            data = encoder.stdout.read(CHUNK)
            if not data:
                break
            held += data
            whole = len(held) - len(held) % PACKET
            if not whole:
                continue
            chunk, held = held[:whole], held[whole:]
            with LOCK:
                viewers = list(self.viewers)
            for viewer in viewers:
                try:
                    viewer.put_nowait(chunk)
                except queue.Full:
                    self.leave(viewer)
                    viewer.slow = True
        if not self.stopped.is_set():
            log(self.name, "the encoder stopped")
            stop(self)

    def watch(self):
        """Restart a browser that died or is due a reload; stop when nobody has watched for a while."""
        while not self.stopped.wait(2):
            with LOCK:
                idle = not self.viewers and time.time() - self.last_viewer_left > IDLE_SECONDS
            if idle:
                log(self.name, "nobody watching, stopping")
                stop(self)
                return
            browser = self.processes.get("browser")
            reload_after = self.settings["reload_hours"] * 3600
            due = reload_after and time.time() - self.browser_started > reload_after
            if browser and (browser.poll() is not None or due):
                log(self.name, "reloading the page" if browser.poll() is None else "the browser died, restarting")
                end(browser)
                if not self.stopped.is_set():
                    self.start_browser()

    def join(self):
        viewer = queue.Queue(BACKLOG)
        viewer.slow = False
        self.viewers.add(viewer)
        return viewer

    def leave(self, viewer):
        with LOCK:
            if viewer in self.viewers:
                self.viewers.discard(viewer)
                self.last_viewer_left = time.time()

    def close(self):
        self.stopped.set()
        for key in ("browser", "encoder", "card", "display"):
            if key in self.processes:
                end(self.processes[key])
        if self.sink_module:
            subprocess.run(["pactl", "unload-module", self.sink_module],
                           capture_output=True, timeout=10)
        shutil.rmtree(self.profile, ignore_errors=True)
        for viewer in list(self.viewers):
            try:
                viewer.put_nowait(None)
            except queue.Full:
                pass


def end(process):
    """Stop a process and everything it started."""
    for sign in (signal.SIGTERM, signal.SIGKILL):
        if process.poll() is not None:
            return
        try:
            os.killpg(process.pid, sign)
        except ProcessLookupError:
            return
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            pass


def stop(page):
    with LOCK:
        if RUNNING.get(page.name) is page:
            del RUNNING[page.name]
        elif page.stopped.is_set():
            return
    page.close()
    with LOCK:
        DISPLAYS.discard(page.display)
    log(page.name, "stopped")


def watch_page(name):
    """(page, viewer queue) for a page, starting it if it is not running. None if unknown."""
    settings = page_settings(name)
    if not settings:
        return None
    with LOCK:
        page = RUNNING.get(name)
        if page and page.settings != settings:
            page = None
        if page:
            return page, page.join()
        old = RUNNING.pop(name, None)
        page = Page(name, settings)
        RUNNING[name] = page
        viewer = page.join()
    if old:
        stop(old)
    try:
        page.start()
    except Exception as error:  # a missing program, a display that will not start
        log(name, "could not start:", error)
        stop(page)
        return None
    return page, viewer


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, *args):
        pass

    def do_HEAD(self):
        self.answer(body=False)

    def do_GET(self):
        self.answer(body=True)

    def answer(self, body):
        path = self.path.split("?")[0]
        if path == "/healthz":
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            if body:
                with LOCK:
                    names = sorted(RUNNING)
                self.wfile.write(("ok " + " ".join(names)).strip().encode() + b"\n")
            return
        match = re.fullmatch(r"/page/([a-z0-9-]+)", path)
        if not match or (not body and not page_settings(match.group(1))):
            self.send_error(404)
            return
        if not body:
            self.send_response(200)
            self.send_header("Content-Type", "video/mp2t")
            self.end_headers()
            return
        watching = watch_page(match.group(1))
        if not watching:
            self.send_error(404)
            return
        page, viewer = watching
        log(page.name, "viewer joined from", self.client_address[0])
        try:
            self.send_response(200)
            self.send_header("Content-Type", "video/mp2t")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            while True:
                chunk = viewer.get(timeout=30)
                if chunk is None:
                    break
                self.wfile.write(chunk)
        except (OSError, queue.Empty):
            pass
        finally:
            page.leave(viewer)
            log(page.name, "viewer left" + (" (too slow)" if viewer.slow else ""))


def shutdown(*_):
    for page in list(RUNNING.values()):
        stop(page)
    os._exit(0)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    log("listening on", PORT)
    http.server.ThreadingHTTPServer(("", PORT), Handler).serve_forever()
