#!/usr/bin/env bash
set -euo pipefail

APP_ID=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --app-id)
      APP_ID="${2:-}"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      echo "Usage: $0 [--app-id <discord_application_id>]" >&2
      exit 1
      ;;
  esac
done

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "Error: Node.js (>= 22.5.0) is required." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
INSTALL_DIR="$HOME/Library/Application Support/T3CodeDiscordPresence"
LAUNCH_AGENTS_DIR="$HOME/Library/LaunchAgents"
LOGS_DIR="$HOME/Library/Logs"
PLIST_LABEL="dev.t3code.discord-presence"
PLIST_PATH="$LAUNCH_AGENTS_DIR/${PLIST_LABEL}.plist"
SETTINGS_PATH="$INSTALL_DIR/settings.json"

mkdir -p "$INSTALL_DIR" "$LAUNCH_AGENTS_DIR" "$LOGS_DIR"
cp "$REPO_ROOT/src/presence.mjs" "$INSTALL_DIR/presence.mjs"
chmod +x "$INSTALL_DIR/presence.mjs"

if [[ ! -f "$SETTINGS_PATH" ]]; then
  cp "$REPO_ROOT/settings.example.json" "$SETTINGS_PATH"
fi

if [[ -n "$APP_ID" ]]; then
  if [[ ! "$APP_ID" =~ ^[0-9]{17,20}$ ]]; then
    echo "Error: invalid Discord Application ID '$APP_ID' (expected 17-20 digits)." >&2
    exit 1
  fi
  SETTINGS_PATH="$SETTINGS_PATH" APP_ID="$APP_ID" "$NODE_BIN" -e '
    const fs = require("node:fs");
    const p = process.env.SETTINGS_PATH;
    const cfg = JSON.parse(fs.readFileSync(p, "utf8"));
    cfg.applicationId = process.env.APP_ID;
    fs.writeFileSync(p, JSON.stringify(cfg, null, 2) + "\n");
  '
fi

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${INSTALL_DIR}/presence.mjs</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOGS_DIR}/t3code-discord-presence.out.log</string>
  <key>StandardErrorPath</key>
  <string>${LOGS_DIR}/t3code-discord-presence.err.log</string>
</dict>
</plist>
EOF

DOMAIN="gui/$(id -u)"
launchctl bootout "$DOMAIN/$PLIST_LABEL" >/dev/null 2>&1 || true
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if ! launchctl print "$DOMAIN/$PLIST_LABEL" >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done
launchctl bootstrap "$DOMAIN" "$PLIST_PATH"

echo "Installed to: $INSTALL_DIR"
echo "Config path:  $SETTINGS_PATH"
echo "LaunchAgent:  $PLIST_PATH"
