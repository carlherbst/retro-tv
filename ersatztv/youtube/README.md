# Channels from live streams and YouTube

Most channels here play files from a media server. Two kinds do not:

- **Live channels**: free 24-hour news streams (NBC News NOW, ABC News Live, BBC News and so on),
  passed straight through.
- **Channels built from a YouTube channel's films**: each film is streamed from YouTube when it
  airs, with your own commercials between films. Nothing is downloaded or stored.

Both use ErsatzTV's *Remote Streams* library and a small relay service, `relay.py`.

Pulling video with `yt-dlp` is against YouTube's terms of service. This is for watching at home.

## Why a relay

ErsatzTV can run a command for a remote stream (`script:` in the stream file), and its
documentation shows `yt-dlp` used that way. On v26.11.6 and v26.12.0 that never starts: the
library scan runs in a separate program, which signs ErsatzTV's internal stream address with a
random key the main program does not have. The request answers "not found", the item is stored
with no picture, and the channel shows *video input is required*.

A remote stream given as a plain `url:` is read directly and works. So each stream file points
at the relay, and the relay does the pulling.

```
YouTube / broadcaster ──► relay.py ──► ErsatzTV remote stream (url:) ──► channel
```

## The relay

`relay.py` is one file with no dependencies beyond Python 3, `ffmpeg` and `yt-dlp`. It answers
two kinds of address:

| Address | What it returns |
|---|---|
| `/live/<name>` | What the stream list has under `<name>`, as MPEG-TS: a live stream, or a shuffle of videos (below). |
| `/vod/<id>.m3u8` | One YouTube video (by its 11-character id) as an ordinary segmented playlist. |
| `/now/<name>` | What a shuffle is playing and what comes next, as JSON. |

Settings (environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `RELAY_PORT` | `8090` | Port to listen on. |
| `YTDLP` | `/media/tools/yt-dlp` | Path to the `yt-dlp` release file (run with `python3`). |
| `STREAMS_FILE` | `/relay/streams.json` | The stream list; see `streams.example.json`. Reread on every request. |

Run it anywhere ErsatzTV can reach and that can reach the internet. We run it as a small
deployment beside ErsatzTV, using ErsatzTV's own image (it already has `python3` and `ffmpeg`)
and reading `yt-dlp` from a shared volume. Keep it inside your network: only names in the
stream list and YouTube video ids are accepted, but it has no login.

Memory: allow about 150 MB per stream being pulled. A channel and its HD copy pull separately.

### Run it in a container

The `Dockerfile` here builds the relay with `ffmpeg`, Deno (the JavaScript runtime `yt-dlp`
needs for YouTube) and a start script that downloads the newest `yt-dlp` release file, and
again every 24 hours (`YTDLP_REFRESH_HOURS`; `0` turns that off). A `yt-dlp` fixed at build
time stops working within weeks; this one keeps itself current.

```bash
docker build -t retro-tv-relay ersatztv/youtube
docker run -d --name relay -p 8090:8090 -v /path/to/relay:/relay:ro retro-tv-relay
```

`/path/to/relay` holds your `streams.json`; without the mount the example list is used. The
`yt-dlp` file lives in `/data` (mount a volume there to keep it across restarts). It idles at
about 20 MB.

### Two things the relay does that matter

**Live sound stays in step.** YouTube sends a live stream's picture and sound as two separate
playlists in 5-second pieces. Joined naively, each starts on its own piece and their clocks are
dropped, so on about half of all pulls the sound runs exactly 5.0 seconds ahead of the picture.
The relay passes `-copyts` to the join, which keeps the original clocks.

**Films can be joined partway through.** A channel tuned in the middle of a film makes ErsatzTV
jump to that point. One long piped stream cannot jump: it is read from the start, and ErsatzTV
gives up after 30 seconds. YouTube's own playlist with separate picture and sound streams takes
20 to 30 seconds to jump under ErsatzTV's `+igndts` input option. So the relay serves a single
ordinary playlist and joins each picture segment with its sound segment when asked. A jump then
takes about 2 seconds anywhere in the film.

## A live channel

1. Add a line to the stream list: a short name and the stream's address. For YouTube use the
   channel's `/live` address, so it follows the broadcaster's current stream.
2. Put a stream file in the Remote Streams library folder. The file name is the guide title.

   ```yaml
   # NBC News NOW.yml
   url: "http://<relay>:8090/live/nbc-news-now"
   is_live: true
   duration: 24:00:00
   ```
3. Scan the library **while the stream is up**. ErsatzTV looks at the stream during the scan; if
   it is down, the item is stored empty and the channel fails until it is scanned again.
4. Make a smart collection for it: `type:remote_stream AND title:"NBC News NOW"`.
5. Build the channel as usual: a schedule with that one collection and no filler, a playout, the
   channel, and its HD copy.

The guide shows one all-day block with the channel's name. A live feed carries the broadcaster's
own advertising; your commercials cannot be inserted.

Some broadcasters end and restart their YouTube stream. If a channel keeps answering "not
currently live", look for the broadcaster's own site stream; `yt-dlp` supports many.

## Fallbacks, and a shuffle of videos

A name in the stream list can hold several sources, tried in order. The first that gives
video is used; one that gives nothing is passed over for five minutes.

```json
{
  "asylum": ["https://example.net/the-asylum.m3u8", {"shuffle": "/app/asylum.tsv"}],
  "saved": {"shuffle": "https://tabs.example/api/export", "where": {"kind": "video"}},
  "some-channel": ["https://www.youtube.com/@SomeChannel/live",
                   {"shuffle": "https://www.youtube.com/@SomeChannel/videos", "newest": 100}]
}
```

A source is an address (a live stream, as before) or a **shuffle**: a list of YouTube videos
played end to end, round the clock, in an order reshuffled on every pass. The clock decides
what is on, not the viewer, so a channel and its HD copy, or a viewer who comes back, land in
the same video at the same place. Uses: a fallback for a live feed that is sometimes down, a
channel from a list of saved videos, a channel that is live when its owner is and plays their
uploads otherwise.

| Key | Meaning |
|---|---|
| `shuffle` | Where the list is, or several places in `[...]` merged into one list: a file (the film table `make-streams.py` writes; rows marked `skip` are left out), a web address that answers JSON (any objects with `video_id` or `id`, and `duration_s` or `duration`), or a YouTube channel or playlist address (a bare `@Name` address means that channel's uploads; videos only members may watch are left out). |
| `where` | For JSON: keep only objects with these values, such as `{"status": "queued"}`. |
| `newest` | For a YouTube address: how many of the newest videos to list. Default 300. |
| `min_seconds`, `max_seconds` | Leave out videos shorter or longer. Defaults 60 and 6 hours. |

A last source can be a **card**: `{"slate": "WE'LL BE RIGHT BACK"}` shows that line on a plain
background, with silence, while the sources before it give nothing. It is for a camera or
stream that is usually live: the card runs for five minutes, then the stream starts again
from the first source, so the picture returns by itself.

```json
{"crossing": ["https://www.youtube.com/watch?v=<id>", {"slate": "WE'LL BE RIGHT BACK"}]}
```

The list is read again every hour. A video that has gone from YouTube is skipped when its turn
comes. One video follows another in the same stream, on one clock. Give the stream file
`is_live: true`; the guide shows the channel's name, not the videos' (ask `/now/<name>` for
those). When the list changes, so does the order.

**A stream must not end.** ErsatzTV takes the end of a remote stream as the end of the
programme and shows its fallback picture until the guide's next block. So the relay starts a
source that ends again inside the same answer (or moves to the next source), and it is worth
keeping the stream file's `duration` short, an hour say: that is the longest a channel can
stay dark after a failure the relay could not cover. Note that `24:00:00` is read as 24 days;
write a day as `1.00:00:00`.

## A channel of films from a YouTube channel

`make-streams.py` turns a channel listing into stream files, in two steps so you can read and
edit the list in between.

```bash
yt-dlp --flat-playlist --print "%(id)s|%(duration)s|%(title)s" \
    https://www.youtube.com/@SomeChannel/videos > listing.txt

./make-streams.py list listing.txt films.tsv          # films an hour or longer, titles cleaned
# read films.tsv; set status to "skip" for anything unwanted, fix any title
./make-streams.py write films.tsv out/ --relay http://<relay>:8090
```

- `list` keeps videos between one hour and 2¼ hours, takes the film's name out of titles like
  `Hook sentence! | Ape vs Monster | Full Sci-Fi Movie`, and marks a film listed twice.
- `write` makes one `.yml` per kept row:

  ```yaml
  # Ape vs Monster.yml
  url: "http://<relay>:8090/vod/HKaLoC9Ms6U.m3u8"
  is_live: false
  duration: 01:28:07
  ```

Copy the files into a folder of their own inside the Remote Streams library (the folder name
becomes a tag), scan, and build the channel on `type:remote_stream AND tag:<folder>`.

The scan looks at every film once, a few seconds each. `asylum.tsv` is the list we air from
The Asylum Movie Channel.

**Commercials** go between films, not inside them: a streamed film has no break points. A
post-roll filler preset in *Pad* mode (to the next quarter hour) plus a fallback preset gives
films that start on :00, :15, :30 or :45 with a few minutes of ads between them.

## When it stops working

| Symptom | Cause | Fix |
|---|---|---|
| Every YouTube channel goes dark at once | YouTube changed something | Replace the `yt-dlp` file with the newest release. No restart needed. |
| One live channel shows the offline picture | The broadcaster moved or ended its stream | Update its address in the stream list. |
| One film fails | It was removed from YouTube | Mark it `skip` in the table, delete its `.yml`, scan. |
| *video input is required* on a new channel | The library was scanned while the stream was down | Touch the `.yml`, scan again, reset the playout. |
