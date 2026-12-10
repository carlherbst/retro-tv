#!/bin/sh
# Start the sound server the browsers play into, then the capture service.
set -eu
mkdir -p "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"
rm -rf "$XDG_RUNTIME_DIR/pulse" "$HOME/.config/pulse"
pulseaudio --daemonize=yes --exit-idle-time=-1 --disable-shm=yes --log-target=stderr
exec python3 -u /app/capture.py
