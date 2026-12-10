"""The Now view: who watches what right now, the programme on air (XMLTV), recent
changes, /api/now and its live stream. Run: python3 -m unittest discover -s tests"""

import datetime as dt
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from test_server import ROOT, SNAP, TOKEN, free_port

SNAP_N = dict(SNAP, channels=SNAP["channels"] + [
    {"number": "12", "name": "Kids"}, {"number": "13", "name": "Toons"}, {"number": "34", "name": "Comedy"},
    {"number": "113", "name": "Toons HD", "group": "HD"}, {"number": "1013", "name": "Toons HD", "group": "HD"}])

EST = dt.timezone(dt.timedelta(hours=-5))
# 2026-11-10 23:30 to 2026-11-11 00:30 at -05:00, and the programmes around it.
XMLTV = """<?xml version="1.0" encoding="utf-8"?>
<tv generator-info-name="ersatztv">
<channel id="C13.7.ersatztv.org"><display-name>13 Toons</display-name><display-name>13</display-name><display-name>Toons</display-name><icon src="http://etv.invalid:8409/iptv/logos/toons.png?v=1"/></channel>
<channel id="C113.9.ersatztv.org"><display-name>113 Toons HD</display-name><display-name>113</display-name><display-name>Toons HD</display-name></channel>
<channel id="C34.8.ersatztv.org"><display-name>34</display-name><display-name>Comedy</display-name></channel>
<programme start="20261110230000 -0500" stop="20261110233000 -0500" channel="C13.7.ersatztv.org"><title lang="en">Earlier</title></programme>
<programme start="20261110233000 -0500" stop="20261111003000 -0500" channel="C13.7.ersatztv.org"><title lang="en">Late Show</title><sub-title lang="en">The Pilot</sub-title><episode-num system="onscreen">S01E02</episode-num><episode-num system="xmltv_ns">0.1.0/1</episode-num></programme>
<programme start="20261111003000 -0500" stop="20261111010000 -0500" channel="C13.7.ersatztv.org"><title lang="en">After Midnight</title></programme>
<programme start="20261110233000 -0500" stop="20261111003000 -0500" channel="C113.9.ersatztv.org"><title lang="en">Late Show</title><episode-num system="onscreen">S01E02</episode-num></programme>
<programme start="20261111000000 -0500" stop="20261111010000 -0500" channel="C34.8.ersatztv.org"><title lang="en">A Film</title></programme>
<programme start="20261101000000 -0500" stop="20261101010000 -0500" channel="C34.8.ersatztv.org"><title lang="en">Long Gone</title></programme>
</tv>"""


def load_server(hd_offset=None):
    saved = dict(os.environ)
    os.environ.update(TRACKER_TZ="UTC", TRACKER_DEVICES="192.0.2.58=Pi box", TRACKER_IDLE_MIN="90")
    os.environ.pop("ERSATZTV_URL", None)
    if hd_offset:
        os.environ["TRACKER_HD_OFFSET"] = hd_offset
    else:
        os.environ.pop("TRACKER_HD_OFFSET", None)
    d = tempfile.mkdtemp(prefix="tracker-now-")
    with open(os.path.join(d, "snapshot.json"), "w") as f:
        json.dump(SNAP_N, f)
    os.environ["DATA_DIR"] = d
    try:
        spec = importlib.util.spec_from_file_location("tracker_server_now", os.path.join(ROOT, "app", "server.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
    finally:
        os.environ.clear()
        os.environ.update(saved)
    mod.snapshot.refresh()
    return mod


def iso(t):
    return dt.datetime.fromtimestamp(t, EST).isoformat()


class NowRowsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.s = load_server()
        cls.T0 = dt.datetime(2026, 11, 10, 23, 50, tzinfo=EST).timestamp()

    def beacon(self, w, client, ch, dt_, addr="192.0.2.9", **kw):
        return w.beacon(dict({"client": client, "channel": ch, "kind": "stream", "ua": "desktop"}, **kw), addr, t=self.T0 + dt_)

    def test_beacon_claims_poller_direct_elsewhere(self):
        w = self.s.Watch()
        self.beacon(w, "client-aaaa", "24", 0, addr="192.0.2.58")
        # ErsatzTV runs 24 (the browser's own session) and 34 (somebody else, a Roku).
        w.poll_once([{"channelNumber": "24", "startedAt": iso(self.T0 - 5), "lastAccess": iso(self.T0 + 30)},
                     {"channelNumber": "34", "startedAt": iso(self.T0 - 600), "lastAccess": iso(self.T0 + 30)}], t=self.T0 + 31)
        rows = w.now_rows(t=self.T0 + 40)
        self.assertEqual([(r["channel"], r["device"], r["kind"]) for r in rows],
                         [("24", "Pi box", "stream"), ("34", "direct", "direct")])
        self.assertEqual(rows[1]["since"], round(self.T0 - 600))
        self.assertIsNone(rows[1]["unattended"])
        # The browser leaves: its channel is not shown as "direct" while ErsatzTV keeps the session.
        self.beacon(w, "client-aaaa", "24", 50, addr="192.0.2.58", event="stop")
        w.poll_once([{"channelNumber": "24", "startedAt": iso(self.T0 - 5), "lastAccess": iso(self.T0 + 50)},
                     {"channelNumber": "34", "startedAt": iso(self.T0 - 600), "lastAccess": iso(self.T0 + 55)}], t=self.T0 + 56)
        self.assertEqual([(r["channel"], r["device"]) for r in w.now_rows(t=self.T0 + 60)], [("34", "direct")])
        # A session gone quiet (no lastAccess for > 45 s) is not on now.
        self.assertEqual(w.now_rows(t=self.T0 + 120), [])

    def test_hd_twin_folds_into_its_channel(self):
        w = self.s.Watch()
        self.beacon(w, "client-bbbb", "113", 0)
        w.poll_once([{"channelNumber": "113", "startedAt": iso(self.T0 - 600), "lastAccess": iso(self.T0)}], t=self.T0 + 1)
        (r,) = w.now_rows(t=self.T0 + 5)
        self.assertEqual((r["channel"], r["tuned"], r["hd"], r["device"]), ("13", "113", True, "browser (desktop)"))
        # Nobody beaconing: the poller's session on the twin is direct on 13, in HD.
        w2 = self.s.Watch()
        w2.poll_once([{"channelNumber": "113", "startedAt": iso(self.T0 - 600), "lastAccess": iso(self.T0)}], t=self.T0 + 1)
        (r,) = w2.now_rows(t=self.T0 + 5)
        self.assertEqual((r["channel"], r["tuned"], r["hd"], r["device"]), ("13", "113", True, "direct"))

    def test_hd_twin_at_configured_offset(self):
        s = load_server(hd_offset="1000")
        w = s.Watch()
        w.beacon({"client": "client-cccc", "channel": "1013", "kind": "stream"}, "192.0.2.9", t=self.T0)
        w.beacon({"client": "client-dddd", "channel": "113", "kind": "stream"}, "192.0.2.10", t=self.T0)
        rows = {(r["channel"], r["tuned"]): r["hd"] for r in w.now_rows(t=self.T0 + 5)}
        # 1013 folds into 13; 113 is not a twin at offset 1000, so it stays itself.
        self.assertEqual(rows, {("13", "1013"): True, ("113", "113"): False})

    def test_idle_and_unattended(self):
        w = self.s.Watch()
        self.beacon(w, "client-eeee", "12", 0, idle=600)                 # 10 min since a key press
        (r,) = w.now_rows(t=self.T0 + 5)
        self.assertEqual((r["input"], r["unattended"]), (round(self.T0 - 600), False))
        self.beacon(w, "client-eeee", "12", 60, idle=660, idleAfter=600)  # past its sleep time
        (r,) = w.now_rows(t=self.T0 + 65)
        self.assertTrue(r["unattended"])
        self.assertEqual(r["since"], round(self.T0))                     # still on 12 since T0
        self.beacon(w, "client-eeee", "12", 120, idle=2)                  # back at the controls
        (r,) = w.now_rows(t=self.T0 + 125)
        self.assertEqual((r["unattended"], r["input"], r["since"]), (False, round(self.T0 + 118), round(self.T0)))
        # Default threshold (TRACKER_IDLE_MIN, 90 min).
        w2 = self.s.Watch()
        self.beacon(w2, "client-ffff", "12", 0, idle=90 * 60)
        self.assertTrue(w2.now_rows(t=self.T0 + 1)[0]["unattended"])

    def test_two_viewers_one_label_and_since_resets_on_change(self):
        w = self.s.Watch()
        self.beacon(w, "client-gggg", "34", 0)
        self.beacon(w, "client-hhhh", "34", 30)
        (r,) = w.now_rows(t=self.T0 + 31)
        self.assertEqual((r["count"], r["since"]), (2, round(self.T0)))
        self.beacon(w, "client-gggg", "34", 60)
        self.beacon(w, "client-gggg", "12", 90)
        rows = {r["channel"]: r for r in w.now_rows(t=self.T0 + 91)}
        self.assertEqual((rows["12"]["since"], rows["34"]["count"], rows["34"]["since"]), (round(self.T0 + 90), 1, round(self.T0 + 30)))

    def test_change_feed(self):
        w = self.s.Watch()
        w.now_rows(t=self.T0)                                            # first look: no feed
        self.beacon(w, "client-iiii", "34", 0, addr="192.0.2.58")
        w.now_rows(t=self.T0 + 1)
        self.beacon(w, "client-iiii", "12", 10, addr="192.0.2.58")
        w.now_rows(t=self.T0 + 11)
        self.beacon(w, "client-iiii", "113", 20, addr="192.0.2.58")      # SD -> HD twin: a change too
        w.now_rows(t=self.T0 + 21)
        # The viewer says stop on 113, a look happens, then it tunes 2 s later: one change.
        self.beacon(w, "client-iiii", "113", 30, addr="192.0.2.58", event="stop")
        w.now_rows(t=self.T0 + 31)
        self.beacon(w, "client-iiii", "34", 32, addr="192.0.2.58")
        w.now_rows(t=self.T0 + 33)
        self.beacon(w, "client-iiii", "34", 40, addr="192.0.2.58", event="stop")
        w.now_rows(t=self.T0 + 41)
        w.now_rows(t=self.T0 + 100)                                      # gone for good
        self.assertEqual([(c["device"], c["from"], c["to"]) for c in w.changes],
                         [("Pi box", None, "34"), ("Pi box", "34", "12"), ("Pi box", "12", "113"), ("Pi box", "113", "34"),
                          ("Pi box", "34", None)])
        self.assertEqual((w.changes[1]["t"], w.changes[3]["t"]), (round(self.T0 + 11), round(self.T0 + 31)))

    def test_live_matches_rows(self):
        w = self.s.Watch()
        self.beacon(w, "client-jjjj", "113", 0, addr="192.0.2.58")
        self.assertEqual(w.live(t=self.T0 + 1), [{"channel": "13", "devices": ["Pi box"]}])


class GuideTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.s = load_server()

    def test_xmltv_times(self):
        self.assertEqual(self.s.parse_xmltv_time("20261110233000 -0500"),
                         dt.datetime(2026, 11, 11, 4, 30, tzinfo=dt.timezone.utc).timestamp())
        self.assertEqual(self.s.parse_xmltv_time("20261111043000"),
                         dt.datetime(2026, 11, 11, 4, 30, tzinfo=dt.timezone.utc).timestamp())
        self.assertEqual(self.s.parse_xmltv_time("20261111053000 +0100"),
                         dt.datetime(2026, 11, 11, 4, 30, tzinfo=dt.timezone.utc).timestamp())

    def test_programme_across_midnight(self):
        t = dt.datetime(2026, 11, 11, 0, 10, tzinfo=EST).timestamp()   # ten past midnight, local
        chans, progs = self.s.parse_xmltv(io.BytesIO(XMLTV.encode()), t)
        self.assertEqual(chans["13"], {"name": "Toons", "icon": "http://etv.invalid:8409/iptv/logos/toons.png?v=1"})
        self.assertEqual(chans["34"]["name"], "Comedy")
        self.assertNotIn("Long Gone", [p["title"] for p in progs["34"]])  # outside the kept window
        cur, nxt = self.s.on_air(progs["13"], t)
        self.assertEqual((cur["title"], cur["sub"], cur["ep"], nxt["title"]), ("Late Show", "The Pilot", "S01E02", "After Midnight"))
        # just before midnight: the same programme; at its end, the next one
        self.assertEqual(self.s.on_air(progs["13"], t - 20 * 60)[0]["title"], "Late Show")
        self.assertEqual(self.s.on_air(progs["13"], cur["b"])[0]["title"], "After Midnight")
        self.assertEqual(self.s.on_air(progs["34"], t)[0]["title"], "A Film")

    def test_report_uses_twin_then_sd_guide(self):
        s = self.s
        t = dt.datetime(2026, 11, 11, 0, 10, tzinfo=EST).timestamp()
        g = s.guide
        g.chans, g.progs = s.parse_xmltv(io.BytesIO(XMLTV.encode()), t)
        w = s.Watch()
        saved = s.watch
        s.watch = w
        try:
            w.beacon({"client": "client-kkkk", "channel": "113", "kind": "stream"}, "192.0.2.58", t=t - 60)
            w.beacon({"client": "client-llll", "channel": "34", "kind": "stream"}, "192.0.2.9", t=t - 60)
            rep = s.now_report(t)
        finally:
            s.watch = saved
            g.chans, g.progs = {}, {}
        v = {x["channel"]: x for x in rep["viewers"]}
        self.assertEqual((v["13"]["tuned"], v["13"]["hd"], v["13"]["name"], v["13"]["device"]), ("113", True, "Toons", "Pi box"))
        self.assertEqual(v["13"]["programme"]["episode"], "S01E02")
        self.assertEqual(v["13"]["logo"], "/api/logo/13")               # the twin has no icon: its SD channel's
        self.assertEqual((v["34"]["programme"]["title"], v["34"]["logo"]), ("A Film", None))
        self.assertEqual(v["34"]["programme"]["stop"], round(dt.datetime(2026, 11, 11, 1, 0, tzinfo=EST).timestamp()))


class FakeEtv(BaseHTTPRequestHandler):
    sessions = []
    xmltv = b""

    def do_GET(self):
        if self.path == "/api/sessions" and self.headers.get("X-Etv-Api-Key") == "etv-key":
            body, ctype = json.dumps(self.sessions).encode(), "application/json"
        elif self.path == "/iptv/xmltv.xml":
            body, ctype = self.xmltv, "application/xml"
        elif self.path == "/iptv/logos/toons.png?v=1":
            body, ctype = b"\x89PNG\r\n\x1a\nfake", "image/png"
        else:
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


class NowApiTest(unittest.TestCase):
    """The server as a process, against a fake ErsatzTV whose guide runs around now."""

    @classmethod
    def setUpClass(cls):
        cls.etv = ThreadingHTTPServer(("127.0.0.1", 0), FakeEtv)
        threading.Thread(target=cls.etv.serve_forever, daemon=True).start()
        n = time.time()
        fmt = lambda t: dt.datetime.fromtimestamp(t, EST).strftime("%Y%m%d%H%M%S %z")  # noqa: E731
        FakeEtv.xmltv = XMLTV.replace("20261110233000 -0500", fmt(n - 600)).replace("20261111003000 -0500", fmt(n + 1200)).encode()
        FakeEtv.sessions = [{"channelNumber": "34", "startedAt": iso(n - 300), "lastAccess": iso(n - 1)}]
        cls.tmp = tempfile.TemporaryDirectory()
        cls.port = free_port()
        env = dict(os.environ, DATA_DIR=cls.tmp.name, PORT=str(cls.port), TRACKER_TOKEN=TOKEN, TRACKER_TZ="UTC",
                   ERSATZTV_URL=f"http://127.0.0.1:{cls.etv.server_address[1]}", ERSATZTV_API_KEY="etv-key",
                   TRACKER_POLL_SECONDS="0.3", TRACKER_ORIGINS="http://tv.example:8410", TRACKER_NOW_STREAMS="1")
        env.pop("TRACKER_HD_OFFSET", None)
        cls.proc = subprocess.Popen([sys.executable, "-I", os.path.join(ROOT, "app", "server.py")], env=env,
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(50):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{cls.port}/healthz", timeout=1)
                break
            except OSError:
                time.sleep(0.1)
        req = urllib.request.Request(f"http://127.0.0.1:{cls.port}/api/snapshot", data=json.dumps(SNAP_N).encode(),
                                     method="PUT", headers={"X-Tracker-Token": TOKEN, "Content-Type": "application/json"})
        urllib.request.urlopen(req, timeout=5).read()

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        cls.proc.wait(5)
        cls.etv.shutdown()
        cls.tmp.cleanup()

    def url(self, path):
        return f"http://127.0.0.1:{self.port}{path}"

    def beacon(self, ch, event="watch"):
        req = urllib.request.Request(self.url("/api/watch/beacon"), method="POST",
                                     data=json.dumps({"client": "client-api1", "channel": ch, "kind": "stream", "event": event}).encode(),
                                     headers={"Content-Type": "text/plain", "Origin": "http://tv.example:8410"})
        urllib.request.urlopen(req, timeout=5).read()

    def get_now(self):
        with urllib.request.urlopen(self.url("/api/now"), timeout=10) as r:
            return json.loads(r.read())

    def test_now_stream_and_logo(self):
        time.sleep(0.8)                                  # a poll or two
        d = self.get_now()
        self.assertTrue(d["guide"]["fetchedAt"])
        self.assertEqual([(v["channel"], v["device"], v["kind"]) for v in d["viewers"]], [("34", "direct", "direct")])
        # The live stream: the first event at once, the next one after a beacon.
        r = urllib.request.urlopen(self.url("/api/now/stream"), timeout=10)
        self.assertEqual(r.headers["Content-Type"].split(";")[0], "text/event-stream")
        # One stream at a time here (TRACKER_NOW_STREAMS=1): a second is turned away.
        with self.assertRaises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(self.url("/api/now/stream"), timeout=5)
        self.assertEqual(e.exception.code, 503)

        def next_event():
            data = None
            while True:
                line = r.readline().decode().rstrip("\n")
                if line.startswith("data: "):
                    data = json.loads(line[6:])
                elif line == "" and data is not None:
                    return data

        first = next_event()
        self.assertEqual([v["channel"] for v in first["viewers"]], ["34"])
        self.beacon("113")
        ev = next_event()
        v = {x["channel"]: x for x in ev["viewers"]}
        self.assertEqual((v["13"]["tuned"], v["13"]["hd"], v["13"]["programme"]["title"], v["13"]["programme"]["episode"]),
                         ("113", True, "Late Show", "S01E02"))
        self.assertEqual(v["13"]["logo"], "/api/logo/13")
        self.assertEqual(ev["changes"][0]["to"], "113")
        r.close()
        with urllib.request.urlopen(self.url("/api/logo/13"), timeout=5) as lr:
            self.assertEqual((lr.headers["Content-Type"], lr.read()[:4]), ("image/png", b"\x89PNG"))
            self.assertIn("max-age", lr.headers["Cache-Control"])
        with self.assertRaises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(self.url("/api/logo/34"), timeout=5)
        self.assertEqual(e.exception.code, 404)
        self.beacon("113", event="stop")


if __name__ == "__main__":
    unittest.main()
