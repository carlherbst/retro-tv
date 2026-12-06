#!/usr/bin/env python3
"""Pull a stream with yt-dlp and pass it through as MPEG-TS over HTTP.

A name in the stream list is one address, or several sources tried in order: an address, a
list of YouTube videos played round the clock in a shuffled order ("shuffle"), or a card with
a line of text for when the others give nothing ("slate").
"""
import http.server
import json
import os
import random
import re
import select
import signal
import subprocess
import threading
import time
import urllib.request

PORT = int(os.environ.get("RELAY_PORT", "8090"))
YTDLP = os.environ.get("YTDLP", "/media/tools/yt-dlp")
STREAMS = os.environ.get("STREAMS_FILE", "/relay/streams.json")
FIRST_BYTE_TIMEOUT = 60
# A film has no single stream with picture and sound at 720p, so take the best
# H.264 picture up to 720p plus the best sound, both as segmented playlists.
VOD_FORMAT = "bv[height<=720][protocol^=m3u8][vcodec^=avc]+ba[protocol^=m3u8]"
# YouTube's stream addresses expire after about six hours.
VOD_CACHE_SECONDS = 3 * 3600
VOD_CACHE_MAX = 200
VOD_CACHE = {}
VOD_LOCK = threading.Lock()
BASE = ["python3", YTDLP, "-q", "--no-warnings", "--no-cache-dir"]
# With another source to fall back on, a source gets this long to give its first video.
FALLBACK_TIMEOUT = 15
# A source that gave nothing is passed over for this long, so a channel whose first source is
# down does not wait for it on every request.
RETRY_SECONDS = int(os.environ.get("RETRY_SECONDS", "300"))
SLATE_FONT = os.environ.get("SLATE_FONT", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")
FAILED = {}
# A shuffle's video list is read again this often.
LIST_CACHE_SECONDS = 3600
LIST_CACHE = {}
LIST_LOCK = threading.Lock()
# A shuffle is sent this many seconds ahead of the clock and no more: the reader takes it as a
# live stream and would otherwise be handed a whole film at once.
LEAD_SECONDS = 12
# The reader treats the end of a stream as the end of the programme and shows its fallback
# picture until the guide's next block. So a stream that ends is started again inside the
# same answer, at most this many times in a row without a minute of video in between.
RESTARTS = 5
VIDEO_ID = r"[A-Za-z0-9_-]{11}"
# Rows of a list that are left out: marked "skip", or videos only members or subscribers may watch.
CLOSED = {"skip", "subscriber_only", "premium_only", "needs_auth", "private"}


def log(*parts):
    print(time.strftime("%F %T"), *parts, flush=True)


def sources_for(path):
    """(name, sources) for a /live/ address: what the stream list has under that name."""
    match = re.fullmatch(r"/live/([a-z0-9-]+)", path)
    if not match:
        return None
    try:
        with open(STREAMS) as handle:
            entry = json.load(handle).get(match.group(1))
    except (OSError, ValueError) as problem:
        log("stream list:", problem)
        return None
    if isinstance(entry, dict) and "sources" in entry:
        entry = entry["sources"]
    sources = entry if isinstance(entry, list) else [entry]
    sources = [one for one in sources
               if (isinstance(one, str) and one)
               or (isinstance(one, dict) and (one.get("shuffle") or one.get("slate")))]
    return (match.group(1), sources) if sources else None


def live_command(address):
    # A live stream comes as separate picture and sound playlists, and each
    # starts on its own 5-second segment. -copyts keeps their original
    # clocks through the join; without it the sound lands a whole segment
    # early on about half of all pulls.
    return BASE + [address, "--hls-use-mpegts", "--downloader-args", "ffmpeg_i:-copyts",
                   "-S", "res:720", "-o", "-"]


def slate_command(text, seconds):
    """A card with one line of text and silence, at the speed of a clock, for so many seconds.

    Its clock starts at the time of day, so one card after another, or a card after a restart,
    never runs backwards for the reader.
    """
    # an apostrophe would end the filter's quoted text: the typographic one draws the same
    text = str(text).replace("\\", "").replace("'", "\u2019").replace(":", " ").replace("%", "")[:60]
    return ["ffmpeg", "-v", "error", "-nostdin", "-re", "-f", "lavfi", "-i", "color=c=0x10184a:s=1280x720:r=30",
            "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", str(seconds),
            "-vf", "drawtext=fontfile=%s:text='%s':fontcolor=0xd8d8d8:fontsize=h/12:"
                   "x=(w-text_w)/2:y=(h-text_h)/2" % (SLATE_FONT, text),
            "-c:v", "libx264", "-preset", "ultrafast", "-tune", "stillimage", "-pix_fmt", "yuv420p",
            "-g", "30", "-b:v", "500k", "-c:a", "aac", "-b:a", "96k",
            "-output_ts_offset", str(int(time.time()) % 86400), "-f", "mpegts", "-"]


def fetch(address):
    with urllib.request.urlopen(address, timeout=30) as response:
        return response.read().decode()


def segments(playlist):
    """(duration, address) for every segment of a media playlist."""
    found, duration = [], None
    for line in playlist.splitlines():
        if line.startswith("#EXTINF:"):
            duration = line[8:].split(",")[0]
        elif line and not line.startswith("#") and duration is not None:
            found.append((duration, line))
            duration = None
    return found


def vod(video):
    """Picture and sound segment lists for one video, resolved with yt-dlp and cached."""
    with VOD_LOCK:
        cached = VOD_CACHE.get(video)
    if cached and time.time() - cached["at"] < VOD_CACHE_SECONDS:
        return cached
    address = "https://www.youtube.com/watch?v=" + video
    result = subprocess.run(BASE + ["-f", VOD_FORMAT, "-g", address], capture_output=True,
                            text=True, stdin=subprocess.DEVNULL, timeout=90)
    streams = result.stdout.split()
    if len(streams) != 2:
        log("/vod/" + video, "could not resolve:", result.stderr.strip()[-300:])
        return None
    picture, sound = segments(fetch(streams[0])), segments(fetch(streams[1]))
    if not picture or len(picture) != len(sound):
        log("/vod/" + video, "picture and sound differ:", len(picture), "and", len(sound), "segments")
        return None
    lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-MEDIA-SEQUENCE:0",
             "#EXT-X-TARGETDURATION:%d" % (max(float(d) for d, _ in picture) + 1)]
    for number, (duration, _) in enumerate(picture):
        lines += ["#EXTINF:%s," % duration, "%s/%d.ts" % (video, number)]
    lines.append("#EXT-X-ENDLIST")
    entry = {"at": time.time(), "picture": picture, "sound": sound, "playlist": "\n".join(lines) + "\n"}
    now = time.time()
    with VOD_LOCK:
        for key in [k for k, e in VOD_CACHE.items() if now - e["at"] >= VOD_CACHE_SECONDS]:
            del VOD_CACHE[key]
        while len(VOD_CACHE) >= VOD_CACHE_MAX:
            del VOD_CACHE[min(VOD_CACHE, key=lambda k: VOD_CACHE[k]["at"])]
        VOD_CACHE[video] = entry
    log("/vod/" + video, "resolved,", len(picture), "segments")
    return entry


def joined(entry, number, sound_at=None, picture_by=0.0):
    """(bytes, "") for one picture segment joined with its sound segment, their clocks kept;
    (None, why) if the join fails.

    A sound segment's clock starts at zero where the picture's carries on from the segment
    before. Played one by one from a playlist that does not matter; sent end to end as one
    stream it does, so the shuffle gives the time the segment starts at as sound_at. It also
    moves a later video's picture on by picture_by, so one video follows another on one clock.
    """
    shift = [] if sound_at is None else ["-itsoffset", "%.3f" % sound_at]
    move = ["-itsoffset", "%.3f" % picture_by] if picture_by else []
    result = subprocess.run(
        ["ffmpeg", "-v", "error", "-nostdin"] + move + ["-i", entry["picture"][number][1]] + shift +
        ["-i", entry["sound"][number][1], "-map", "0:v:0", "-map", "1:a:0", "-c", "copy",
         "-copyts", "-muxdelay", "0", "-muxpreload", "0", "-f", "mpegts", "-"],
        capture_output=True, stdin=subprocess.DEVNULL, timeout=60)
    if result.returncode != 0 or not result.stdout:
        return None, result.stderr.decode(errors="replace").strip()[-200:]
    return result.stdout, ""


def seconds(text):
    """A length given as seconds or as h:mm:ss; 0 if it is neither."""
    try:
        total = 0.0
        for part in str(text).split(":"):
            total = total * 60 + float(part)
        return int(total)
    except ValueError:
        return 0


def listed(text, where):
    """(id, seconds, title) for every video in a list: JSON from a service, or a table."""
    found = []
    if text.lstrip()[:1] in ("{", "["):
        def walk(node):
            if isinstance(node, list):
                for one in node:
                    walk(one)
            elif isinstance(node, dict):
                video = node.get("video_id") or node.get("id")
                if isinstance(video, str) and re.fullmatch(VIDEO_ID, video):
                    if all(node.get(key) == value for key, value in where.items()):
                        found.append((video, seconds(node.get("duration_s") or node.get("duration") or 0),
                                      str(node.get("title") or video)))
                else:
                    for one in node.values():
                        walk(one)
        walk(json.loads(text))
        return found
    # A table with a tab between columns: id, title, length (the film table make-streams.py
    # writes; yt-dlp's listing has the same first three).
    for line in text.splitlines():
        cells = line.split("\t")
        # the fourth column: "skip" in a film table, or what YouTube says about who may watch
        if len(cells) >= 3 and re.fullmatch(VIDEO_ID, cells[0]) and not set(cells[3:4]) & CLOSED:
            found.append((cells[0], seconds(cells[2]), cells[1]))
    return found


def videos_of(source):
    """The videos of a shuffle source, read from a file, a web address or a YouTube listing."""
    key = json.dumps(source, sort_keys=True)
    with LIST_LOCK:
        cached = LIST_CACHE.get(key)
    if cached and time.time() - cached[0] < LIST_CACHE_SECONDS:
        return cached[1]
    places = source["shuffle"] if isinstance(source["shuffle"], list) else [source["shuffle"]]
    shortest, longest = int(source.get("min_seconds", 60)), int(source.get("max_seconds", 6 * 3600))
    videos, seen, where = [], set(), ""
    try:
        for where in places:  # several lists make one shuffle
            if re.match(r"https?://(www\.)?youtube\.com/", where):
                if re.fullmatch(r"https?://(www\.)?youtube\.com/@[^/]+/?", where):
                    where = where.rstrip("/") + "/videos"  # a channel's uploads, not its shorts and streams
                text = subprocess.run(
                    BASE + ["--flat-playlist", "--playlist-end", str(int(source.get("newest", 300))),
                            "--print", "%(id)s\t%(title)s\t%(duration)s\t%(availability)s", where],
                    capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=180).stdout
            elif re.match(r"https?://", where):
                text = fetch(where)
            else:
                with open(where) as handle:
                    text = handle.read()
            for one in listed(text, source.get("where") or {}):
                if shortest <= one[1] <= longest and one[0] not in seen:
                    seen.add(one[0])
                    videos.append(one)
    except Exception as problem:
        log("list", where, "failed:", repr(problem)[:200])
        videos = []
    if not videos and cached:
        return cached[1]  # the list could not be read this time: keep the one we had
    if videos:
        with LIST_LOCK:
            LIST_CACHE[key] = (time.time(), videos)
    return videos


def on_air(name, videos, at):
    """(index into the order, seconds into that video, the order): what a shuffle plays at a time.

    The clock decides, not the viewer: the videos run end to end from a fixed point in time,
    reshuffled on every pass, so a channel and its HD copy, or a viewer who comes back, land
    in the same video at the same place.
    """
    total = sum(length for _, length, _ in videos)
    cycle, position = divmod(int(at), total)
    order = sorted(videos)
    random.Random("%s:%d" % (name, cycle)).shuffle(order)
    for index, (_, length, _) in enumerate(order):
        if position < length:
            return index, position, order
        position -= length
    return 0, 0, order


def vod_response(path):
    """(content type, body) for a video's playlist or one of its joined segments."""
    match = re.fullmatch(r"/vod/([A-Za-z0-9_-]{11})\.m3u8", path)
    if match:
        entry = vod(match.group(1))
        return ("application/vnd.apple.mpegurl", entry["playlist"].encode()) if entry else None
    match = re.fullmatch(r"/vod/([A-Za-z0-9_-]{11})/(\d+)\.ts", path)
    if not match:
        return None
    entry = vod(match.group(1))
    number = int(match.group(2))
    if not entry or number >= len(entry["picture"]):
        return None
    body, problem = joined(entry, number)
    if body is None:
        log(path, "join failed:", problem)
        return None
    return ("video/mp2t", body)


def stop(process):
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait()


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, *args):
        pass

    def plain(self, status, text):
        body = (text + "\n").encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_HEAD(self):
        path = self.path.split("?")[0]
        if path.startswith("/vod/"):
            known = re.fullmatch(r"/vod/[A-Za-z0-9_-]{11}(\.m3u8|/\d+\.ts)", path)
            self.send_response(200 if known else 404)
            self.send_header("Content-Type", "video/mp2t" if path.endswith(".ts")
                             else "application/vnd.apple.mpegurl")
        else:
            self.send_response(200 if sources_for(path) else 404)
            self.send_header("Content-Type", "video/mp2t")
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/healthz":
            return self.plain(200, "ok")
        if path.startswith("/vod/"):
            try:
                answer = vod_response(path)
            except Exception as problem:
                log(path, "failed:", repr(problem)[:200])
                answer = None
            if not answer:
                return self.plain(404, "unknown or unavailable video")
            kind, body = answer
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass  # the viewer went away mid-segment
            return
        if path.startswith("/now/"):
            return self.now("/live/" + path[5:])
        found = sources_for(path)
        if not found:
            return self.plain(404, "unknown stream")
        name, sources = found
        self.answered = False
        failures = 0
        while failures < RESTARTS:
            began = time.time()
            outcome = self.play_once(path, name, sources)
            if outcome != "ended":
                break
            failures = 0 if time.time() - began > 60 else failures + 1
            log(path, "the source ended; starting again")
            time.sleep(1)
        if not self.answered:
            self.plain(502, "the source gave no video")

    def play_once(self, path, name, sources):
        """Play the first source that gives video. "gone" if the viewer left, "ended" if the
        source stopped by itself, None if no source gave anything."""
        for index, source in enumerate(sources):
            last = index == len(sources) - 1
            if not last and time.time() - FAILED.get((name, index), 0) < RETRY_SECONDS:
                continue
            if isinstance(source, dict) and source.get("slate"):
                # The card runs until the sources before it are due another try, then ends,
                # and the stream starts again from the first source.
                outcome = self.pipe(path, slate_command(source["slate"], RETRY_SECONDS + 5), 20, "card")
            elif isinstance(source, dict):
                outcome = self.shuffle(path, name, source)
            else:
                outcome = self.live(path, source, FIRST_BYTE_TIMEOUT if last else FALLBACK_TIMEOUT)
            if outcome:
                FAILED.pop((name, index), None)
                return outcome
            FAILED[(name, index)] = time.time()
            if not last:
                log(path, "source", index + 1, "gave nothing, trying the next")
        return None

    def begin(self):
        """Send the answer's first lines, once."""
        if not self.answered:
            self.send_response(200)
            self.send_header("Content-Type", "video/mp2t")
            self.end_headers()
            self.answered = True

    def now(self, path):
        """What a shuffle is playing, as JSON: for a guide or a 'now playing' line."""
        found = sources_for(path)
        source = next((one for one in found[1] if isinstance(one, dict)), None) if found else None
        videos = videos_of(source) if source else []
        if not videos:
            return self.plain(404, "no shuffle under that name")
        index, position, order = on_air(found[0], videos, time.time())
        video, length, title = order[index]
        following = order[(index + 1) % len(order)]
        body = json.dumps({"video": video, "title": title, "seconds_in": position, "length": length,
                           "next": {"video": following[0], "title": following[2]},
                           "videos": len(order)}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def live(self, path, address, patience):
        """Pass one address through. None if it gave no video, "gone" if the viewer left,
        "ended" if the source stopped."""
        return self.pipe(path, live_command(address), patience, "video")

    def pipe(self, path, command, patience, what):
        """Run a command and pass on what it writes. None if it wrote nothing, "gone" if the
        viewer left, "ended" if it stopped."""
        started = time.time()
        process = subprocess.Popen(command, stdout=subprocess.PIPE,
                                   stdin=subprocess.DEVNULL, start_new_session=True)
        sent, outcome = 0, "ended"
        try:
            ready, _, _ = select.select([process.stdout], [], [], patience)
            chunk = os.read(process.stdout.fileno(), 65536) if ready else b""
            if not chunk:
                log(path, "no video within", int(time.time() - started), "s")
                return None
            log(path, "start, first", what, "after", round(time.time() - started, 1), "s")
            self.begin()
            while chunk:
                self.wfile.write(chunk)
                sent += len(chunk)
                ready, _, _ = select.select([process.stdout], [], [], FIRST_BYTE_TIMEOUT)
                if not ready:
                    log(path, "source quiet for", FIRST_BYTE_TIMEOUT, "s")
                    break
                chunk = os.read(process.stdout.fileno(), 65536)
            log(path, "source ended after", int(time.time() - started), "s")
        except (BrokenPipeError, ConnectionResetError):
            outcome = "gone"
        finally:
            stop(process)
            log(path, "closed,", sent // 1048576, "MB in", int(time.time() - started), "s")
        return outcome

    def shuffle(self, path, name, source):
        """Play what the clock says is on, from where it is, and carry on into the videos
        after it for as long as the viewer stays. None if no video could be played, "gone"
        if the viewer left, "ended" if it had to stop."""
        started, played, sent, base, first, previous = time.time(), 0.0, 0, 0.0, True, None
        try:
            while True:
                videos = videos_of(source)
                if not videos:
                    break
                # What is on at the moment the viewer will see: now, plus what is already sent.
                index, position, order = on_air(name, videos, started + played)
                video, length, title = order[index]
                if not first:
                    # A video that follows another starts at its beginning. Lengths in the list
                    # are whole seconds, so the look-up can land on the video just played.
                    if video == previous:
                        index = (index + 1) % len(order)
                        video, length, title = order[index]
                    position = 0
                elif length - position < 15:
                    index, position = (index + 1) % len(order), 0  # about to end; not worth joining
                entry = None
                for attempt in range(3):  # gone from YouTube: the one after it, from its start
                    video, length, title = order[(index + attempt) % len(order)]
                    entry = vod(video)
                    if entry:
                        break
                    position = 0
                if not entry:
                    break
                number, clock = 0, 0.0
                while (number < len(entry["picture"]) - 1
                       and clock + float(entry["picture"][number][0]) <= position):
                    clock += float(entry["picture"][number][0])
                    number += 1
                log(path, "start:", title[:60], "(%s) from %d s" % (video, clock))
                while number < len(entry["picture"]):
                    body, problem = joined(entry, number, base + clock, base)
                    clock += float(entry["picture"][number][0])
                    if body is None:
                        log(path, "segment", number, "failed:", problem)
                        break
                    self.begin()
                    self.wfile.write(body)
                    sent += len(body)
                    played += float(entry["picture"][number][0])
                    number += 1
                    ahead = played - (time.time() - started) - LEAD_SECONDS
                    if ahead > 0:
                        time.sleep(ahead)
                base += clock
                first, previous = False, video
        except (BrokenPipeError, ConnectionResetError):
            log(path, "closed,", sent // 1048576, "MB in", int(time.time() - started), "s")
            return "gone"
        if self.answered:
            log(path, "stopped after", int(time.time() - started), "s")
        return "ended" if sent else None


if __name__ == "__main__":
    server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    log("relay listening on", PORT)
    server.serve_forever()
