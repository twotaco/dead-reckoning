#!/bin/sh
# Installs the Animates device agent on a board and pairs it with one device.
# The device card gives the line that runs this, with its one-time code:
#   curl -fsSL __ANIMATES_ORIGIN__/pi | sh -s -- CODE
set -eu

ORIGIN="__ANIMATES_ORIGIN__"
CODE="${1:-}"
if [ -z "$CODE" ]; then
  echo "Paste the whole line from the device card; it ends with this board's code." >&2
  exit 1
fi
if [ "$(uname -s)" = "Darwin" ]; then
  # Using the code here would make this Mac the device's board and unpair the real one.
  echo "This is a Mac, not the device's board. Open a terminal on the board first," >&2
  echo "for example: ssh <user>@<board-name>.local, then paste the line there." >&2
  echo "The code hasn't been used, so the same line still works." >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "This board needs Python 3. Raspberry Pi OS includes it; on others, install python3 first." >&2
  exit 1
fi

DIR="$HOME/.animates"
mkdir -p "$DIR"
curl -fsSL "$ORIGIN/api/controller/agent.py" -o "$DIR/animates_agent.py.new"
mv "$DIR/animates_agent.py.new" "$DIR/animates_agent.py"
# Safe Return Home modules, and the voice and motion parts' module. The agent runs without them, so a failed
# download isn't fatal.
for module in device_driver.py return_home.py roomba_960_driver.py bounded_movement.py movement_loop.py voice_and_motion.py; do
  if curl -fsSL "$ORIGIN/api/controller/agent/$module" -o "$DIR/$module.new"; then
    mv "$DIR/$module.new" "$DIR/$module"
  else
    rm -f "$DIR/$module.new"
  fi
done

# A running agent holds parts that allow one connection (a Roomba on Wi-Fi), so pause it while pairing checks them.
PAUSED=""
if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet animates-agent 2>/dev/null; then
  echo "Pausing the agent that's already running, so pairing can check every part…"
  sudo systemctl stop animates-agent
  PAUSED=1
fi

# A board's voice: playing and recording use aplay and arecord (package alsa-utils). Only a note: the agent runs without them.
if ! command -v aplay >/dev/null 2>&1 || ! command -v arecord >/dev/null 2>&1; then
  echo "Note: aplay and arecord aren't installed, so a speaker or microphones on this board won't work."
  echo "      Install them with: sudo apt install alsa-utils"
fi

if ! python3 "$DIR/animates_agent.py" pair --server "$ORIGIN" --code "$CODE"; then
  # Nothing changed: the agent that was running goes back to work.
  [ -n "$PAUSED" ] && sudo systemctl start animates-agent
  exit 1
fi

if command -v systemctl >/dev/null 2>&1 && [ -d /etc/systemd/system ] && command -v sudo >/dev/null 2>&1; then
  PYTHON="$(command -v python3)"
  sudo tee /etc/systemd/system/animates-agent.service >/dev/null <<EOF
[Unit]
Description=Animates device agent
After=network-online.target
Wants=network-online.target

[Service]
User=$(id -un)
ExecStart=$PYTHON $DIR/animates_agent.py run
Restart=always
RestartSec=30

[Install]
WantedBy=multi-user.target
EOF
  sudo systemctl daemon-reload
  sudo systemctl enable animates-agent >/dev/null 2>&1
  sudo systemctl restart animates-agent
  echo "The agent now runs in the background and starts with the board."
else
  echo "Start the agent with: python3 $DIR/animates_agent.py run"
fi
