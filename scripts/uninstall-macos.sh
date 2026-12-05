#!/usr/bin/env bash
set -euo pipefail

REMOVE_DATA=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --remove-data)
      REMOVE_DATA=true
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      echo "Usage: $0 [--remove-data]" >&2
      exit 1
      ;;
  esac
done

INSTALL_DIR="$HOME/Library/Application Support/T3CodeDiscordPresence"
PLIST_LABEL="dev.t3code.discord-presence"
PLIST_PATH="$HOME/Library/LaunchAgents/${PLIST_LABEL}.plist"
DOMAIN="gui/$(id -u)"

launchctl bootout "$DOMAIN/$PLIST_LABEL" >/dev/null 2>&1 || true
rm -f "$PLIST_PATH"
echo "Unloaded and removed: $PLIST_PATH"

if [[ "$REMOVE_DATA" == true ]]; then
  rm -rf "$INSTALL_DIR"
  echo "Removed directory: $INSTALL_DIR"
else
  rm -f "$INSTALL_DIR/presence.mjs" "$INSTALL_DIR/status.json"
  echo "Removed daemon (kept settings in $INSTALL_DIR; pass --remove-data to delete everything)."
fi
