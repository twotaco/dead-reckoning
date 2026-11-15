#!/bin/sh
# Installs the Animates gateway on this computer and pairs it with one World.
# The Gateways panel gives the line that runs this, with its one-time code:
#   curl -fsSL __ANIMATES_ORIGIN__/gateway | sh -s -- CODE
set -eu

ORIGIN="__ANIMATES_ORIGIN__"
CODE="${1:-}"
if [ -z "$CODE" ]; then
  echo "Paste the whole line from the Gateways panel; it ends with the one-time code." >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "This computer needs Python 3. Install it and try again." >&2
  exit 1
fi

DIR="$HOME/.animates-gateway"
mkdir -p "$DIR"

curl -fsSL "$ORIGIN/api/gateway/gateway.py" -o "$DIR/animates_gateway.py.new"
mv "$DIR/animates_gateway.py.new" "$DIR/animates_gateway.py"
chmod 755 "$DIR/animates_gateway.py"

if ! python3 "$DIR/animates_gateway.py" pair --server "$ORIGIN" --code "$CODE"; then
  exit 1
fi

# Log in to any device that doesn't have a login yet, reading from the terminal
python3 "$DIR/animates_gateway.py" login --missing </dev/tty || true

# Say which programs the gateway needs that this computer lacks, and offer to install them
python3 "$DIR/animates_gateway.py" tools --offer </dev/tty || true

# The service starts without this terminal's folders, so it would not find programs
# installed by Homebrew and the like. Give it the folders this terminal has.
SERVICE_PATH="${PATH:-/usr/bin:/bin:/usr/sbin:/sbin}"

SYSTEM="$(uname -s)"

if [ "$SYSTEM" = "Darwin" ]; then
  PLIST="$HOME/Library/LaunchAgents/world.animates.gateway.plist"
  mkdir -p "$(dirname "$PLIST")"
  cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>world.animates.gateway</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(command -v python3)</string>
    <string>$DIR/animates_gateway.py</string>
    <string>run</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$SERVICE_PATH</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$DIR/gateway.log</string>
  <key>StandardErrorPath</key>
  <string>$DIR/gateway.log</string>
</dict>
</plist>
EOF
  # Installing again (Reconnect) replaces the running gateway rather than failing
  launchctl bootout "gui/$(id -u)/world.animates.gateway" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    launchctl print "gui/$(id -u)/world.animates.gateway" >/dev/null 2>&1 || break
    sleep 1
  done
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "Gateway is running. It will start again when you log in."

elif command -v systemctl >/dev/null 2>&1; then
  PYTHON="$(command -v python3)"
  mkdir -p "$HOME/.config/systemd/user"
  cat >"$HOME/.config/systemd/user/animates-gateway.service" <<EOF
[Unit]
Description=Animates gateway
After=network-online.target
Wants=network-online.target

[Service]
Environment="PATH=$SERVICE_PATH"
ExecStart=$PYTHON $DIR/animates_gateway.py run
Restart=always
RestartSec=30

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable animates-gateway
  systemctl --user restart animates-gateway
  echo "Gateway is running. It will start again when you log in."

else
  echo "Start the gateway with: python3 $DIR/animates_gateway.py run"
fi
