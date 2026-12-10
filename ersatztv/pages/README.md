# Channels from web pages

A web page can air as an ordinary channel: a weather loop, a clock, a camera page, a dashboard.
`capture.py` shows the page in a hidden browser and passes its picture and sound on as a video
stream, which ErsatzTV reads like any other remote stream. Every device that plays ErsatzTV
gets the channel, not only the browser app (whose own [web channels](../../docker/README.md)
show the page directly and need none of this).

Nothing runs until somebody tunes in. ErsatzTV asks for the stream only while a channel is
being watched; the browser and the encoder start on that request and stop two minutes after
the last one has gone.

```
web page ──► hidden browser ──► capture.py ──► ErsatzTV remote stream (url:) ──► channel
```

It is the same arrangement as the [relay for live streams and YouTube](../youtube/README.md),
with a browser as the source. Use the relay for anything that is already video; a captured
page is drawn again and encoded again, which costs more and looks worse than passing video on.
Pages that play protected video (the paid streaming services) come out black.

## What it does

| Address | What it returns |
|---|---|
| `/page/<name>` | The page listed under `<name>` in the page list, as MPEG-TS (H.264 and AAC). |
| `/healthz` | `ok`, followed by the names of the pages running now. |

- **One capture, many viewers.** A channel and its HD copy, or a second request for any
  reason, join the stream that is already running.
- **A picture at once.** The stream starts in well under a second with a "PLEASE STAND BY"
  card. The browser opens out of sight and is moved into view after `settle_seconds`, so its
  blank first seconds never air.
- **Sound.** The browser may start sound by itself (music on a weather loop); it is captured
  with the picture.
- **Recovery.** A browser that dies is started again, with the card showing meanwhile. If the
  encoder dies the stream ends, and ErsatzTV asks again.

## The page list

A JSON file, reread on every request, so a page is added without a restart. Names are lower
case letters, digits and `-`. See `pages.example.json`.

```json
{
  "weatherstar": {"url": "https://weather.example/?kiosk=true", "width": 640, "height": 480},
  "clock": "https://clock.example/"
}
```

| Key | Default | Meaning |
|---|---|---|
| `url` | | The page. `http://` or `https://`. |
| `width`, `height` | `640`, `480` | Size of the browser window and of the video. |
| `fps` | `30` | Frames per second. |
| `settle_seconds` | `8` | How long the card stays up while the page loads. |
| `reload_hours` | `0` | Start the browser afresh this often while the page stays on air. `0`: never. |

Changing a page's entry while it is running restarts it on the next request.

## Run it

```bash
docker build -t page-capture ersatztv/pages
docker run -d --name page-capture -p 8091:8091 --shm-size=256m \
    -v /path/to/pages:/pages:ro page-capture
```

Run it where ErsatzTV can reach it and keep it inside your network: it has no login, and it
opens whatever the page list says. The browser runs without its own sandbox (as an
unprivileged user in the container), so list only pages you trust.

Settings (environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `CAPTURE_PORT` | `8091` | Port to listen on. |
| `PAGES_FILE` | `/pages/pages.json` | The page list. |
| `IDLE_SECONDS` | `120` | How long a page keeps running with nobody watching. |
| `ENCODER` | `auto` | `vaapi`, `x264`, or `auto`: VAAPI if a test encode on the render device works. |
| `RENDER_DEVICE` | `/dev/dri/renderD128` | The GPU for VAAPI. |
| `SLATE_TEXT` | `PLEASE STAND BY` | The words on the card. |

For VAAPI give the container the GPU: `--device /dev/dri:/dev/dri --group-add <gid of the
render group>`. Without it the image encodes with x264, which at 640×480 is a small load.
ErsatzTV encodes the channel again in its own profile either way.

What it costs, measured with one 640×480 page on a desktop PC and on a server with an Intel
Arc: 15 MB of memory and no processor time while idle; about 300 to 700 MB and a tenth to a
fifth of one core while a page is on air.

## Make it a channel

1. Put a stream file in ErsatzTV's Remote Streams library folder. The file name is the guide
   title.

   ```yaml
   # Local Forecast.yml
   url: "http://<capture>:8091/page/weatherstar"
   is_live: true
   duration: 24:00:00
   ```
2. Scan the library. The scan looks at the stream, which starts the page for a moment.
3. Make a smart collection: `type:remote_stream AND title:"Local Forecast"`.
4. Build the channel as usual: a schedule with that one collection and no filler, a playout,
   the channel, and its HD copy.

The guide shows the file's name in blocks of the stream file's `duration`: `24:00:00` gives one
all-day block, `00:30:00` half-hour blocks. ErsatzTV asks for the stream again at each block's
end; the page keeps running across it, and a recording across such a boundary showed no gap.

## When it stops working

| Symptom | Cause | Fix |
|---|---|---|
| The card stays up | The page did not load: wrong address, or the container cannot reach it | Open the address from the container's host; check the page list. |
| Picture, no sound | The page waits for a click before it plays | Nothing to press here; look for a setting in the page's address that starts sound. |
| `/page/<name>` answers 404 | The name is not in the page list, or its entry is not valid | Check the list: `url`, sizes from 160×120 to 1920×1080, 5 to 60 frames per second. |
| *video input is required* on a new channel | The library was scanned while the service was down | Touch the `.yml`, scan again, reset the playout. |
