# A hidden browser, a virtual display, a sound server and ffmpeg: capture.py shows a web page
# and passes its picture and sound on as MPEG-TS. See README.md.
FROM debian:trixie-slim

# non-free holds Intel's VAAPI driver with H.264 encoding; without a GPU the image uses x264.
RUN sed -i 's/^Components: main$/Components: main contrib non-free non-free-firmware/' \
        /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        chromium xvfb pulseaudio pulseaudio-utils ffmpeg feh xdotool python3 tini \
        fonts-dejavu-core fonts-liberation ca-certificates \
        intel-media-va-driver-non-free mesa-va-drivers \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 capture

COPY capture.py entrypoint.sh /app/
RUN chmod 755 /app/entrypoint.sh

USER capture
ENV HOME=/home/capture XDG_RUNTIME_DIR=/tmp/runtime
EXPOSE 8091
ENTRYPOINT ["tini", "--", "/app/entrypoint.sh"]
