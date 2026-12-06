# The relay as a container: relay.py, ffmpeg, and a yt-dlp that keeps itself current.
# See README.md ("Run it in a container").
FROM debian:trixie-slim

RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        python3 ffmpeg ca-certificates curl unzip tini fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 relay \
    && mkdir -p /relay /data && chown relay /data

# yt-dlp needs a JavaScript runtime to read YouTube; Deno is the one it uses by default.
ARG DENO_VERSION=v2.5.6
RUN curl -fsSL -o /tmp/deno.zip \
        "https://github.com/denoland/deno/releases/download/${DENO_VERSION}/deno-x86_64-unknown-linux-gnu.zip" \
    && unzip -q /tmp/deno.zip -d /usr/local/bin && rm /tmp/deno.zip && deno --version

COPY relay.py entrypoint.sh asylum.tsv /app/
COPY streams.example.json /relay/streams.json
RUN chmod 755 /app/entrypoint.sh

USER relay
ENV YTDLP=/data/yt-dlp STREAMS_FILE=/relay/streams.json YTDLP_REFRESH_HOURS=24
EXPOSE 8090
ENTRYPOINT ["tini", "--", "/app/entrypoint.sh"]
