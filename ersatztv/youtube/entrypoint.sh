#!/bin/sh
# Fetch the newest yt-dlp release file, keep fetching it every YTDLP_REFRESH_HOURS, run the relay.
# YouTube changes often enough that a yt-dlp fixed at build time stops working within weeks.
set -u
URL="${YTDLP_URL:-https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp}"

fetch() {
    # Download beside the file and swap it in, so a request never sees half a file.
    if curl -fsSL --max-time 120 -o "$YTDLP.new" "$URL" && python3 "$YTDLP.new" --version >/dev/null 2>&1; then
        mv "$YTDLP.new" "$YTDLP"
        echo "$(date '+%F %T') yt-dlp $(python3 "$YTDLP" --version)"
    else
        rm -f "$YTDLP.new"
        echo "$(date '+%F %T') yt-dlp download failed; keeping the file we have"
    fi
}

fetch
[ -f "$YTDLP" ] || echo "$(date '+%F %T') no yt-dlp yet: streams fail until a download works"
if [ "${YTDLP_REFRESH_HOURS:-24}" -gt 0 ] 2>/dev/null; then
    (while sleep "$((YTDLP_REFRESH_HOURS * 3600))"; do fetch; done) &
fi
exec python3 -u /app/relay.py
