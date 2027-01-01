# T3 Code Discord Rich Presence

Zero-dependency Discord Rich Presence daemon for [T3 Code](https://t3.codes). Displays **all active AI models**, **Today / Month / All-Time token usage**, live agent actions, context window usage, and official T3 Code + provider badges directly on your Discord profile.

## Preview

**When agents are running:**

```text
Playing T3 Code
🌌 Orchestrator (Neon) · Gemini 4 Neon ×5 · ⚡ GPT-6.2-Sol
🔥 Today 231M · 📆 Month 2.57B · ✨ All 36.4B
[00:42 elapsed]
```

* Hovering large icon: `🌌 T3 Code v0.1.14 Nightly · 💻 Running command · 🤖 7 active (+5 sub)`
* Hovering small badge: `✨ Antigravity + Codex · 3 models · 📊 25% ctx`

**Standby (when T3 Code is open with no running turns):**

```text
Playing T3 Code
🌙 Standby · Last: Orchestrator (Neon)
🔥 Today 231M · 📆 Month 2.57B · ✨ All 36.4B
```

## Features

- **All active AI models**: Lists every model currently running across parallel threads/agents with provider emojis and concurrency counts (`×N`).
- **Today / Month / All-Time token totals**: Reads T3 Code's usage caches (`usage-scan-cache-v*.json` and `usage-antigravity-cache-v*.json`) with mtime/size caching and adds live SQLite turn deltas (`statev2.sqlite`) in ~11 ms warm.
- **Dynamic icons**: Official T3 Code icons (`nightly`, `black`, `blueprint`) paired with live provider badges (`Antigravity`, `Codex`, `Claude`, `Cursor`, `Grok`, `OpenCode`, `Kiro`).
- **Privacy-first by default**: Project names, git branches, and thread titles are disabled out of the box (`showProject: false`, `showBranch: false`, `showThreadTitle: false`).
- **Zero npm dependencies**: Pure Node.js built-ins (`node:sqlite`, `node:net`, `node:fs`, `node:crypto`).
- **Resilient background daemon**:
  - Uses `~/.t3/userdata/server-runtime.json` PID checks (`process.kill(pid, 0)`) instead of spawning `tasklist.exe` / `ps`.
  - Ignores transient single-tick misses or SQLite busy hiccups before clearing Discord status.
  - Auto-recovers when Discord restarts.
- **Cross-platform**: Supports Windows (Task Scheduler), macOS (LaunchAgent), and Linux (named pipe / Unix domain sockets including Flatpak & Snap paths).

## Requirements

- **Node.js `>= 22.5.0`** (required for built-in `node:sqlite`)
- **T3 Code Desktop**
- **Discord Desktop** (local IPC socket/pipe)

## Quick Start

### 1. Create a Discord Application

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. Name it `T3 Code` (this name appears as the header of your Rich Presence card).
3. Copy the **Application ID** from **General Information**.
4. *(Optional)* Upload the T3 Code icon ([nightly-web-icon-512x512.png](https://raw.githubusercontent.com/pingdotgg/t3code/main/assets/nightly/nightly-web-icon-512x512.png)) as the **App Icon** in General Information. Card large/small images load automatically via HTTPS URLs and do not require uploading art assets.

### 2. Install & Run

#### Windows (Task Scheduler, windowless)

```powershell
git clone https://github.com/lingmulongtai/t3code-discord-presence.git
cd t3code-discord-presence
powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1 -ApplicationId <YOUR_DISCORD_APPLICATION_ID>
```

Installs to `%LOCALAPPDATA%\T3CodeDiscordPresence`, registers a user-level interactive Task Scheduler entry `T3 Code Discord Presence` (runs at logon, no console popup, restarts on failure), and starts immediately.

To uninstall:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-windows.ps1
# Add -RemoveData to delete settings.json as well
```

#### macOS (LaunchAgent)

```bash
git clone https://github.com/lingmulongtai/t3code-discord-presence.git
cd t3code-discord-presence
./scripts/install-macos.sh --app-id <YOUR_DISCORD_APPLICATION_ID>
```

Installs to `~/Library/Application Support/T3CodeDiscordPresence` and registers `~/Library/LaunchAgents/dev.t3code.discord-presence.plist`.

To uninstall:

```bash
./scripts/uninstall-macos.sh
# Add --remove-data to delete settings.json as well
```

#### Linux / Manual

```bash
git clone https://github.com/lingmulongtai/t3code-discord-presence.git
cd t3code-discord-presence
cp settings.example.json settings.json
# Edit settings.json and replace YOUR_DISCORD_APPLICATION_ID
npm run check
npm start
```

> Make sure Discord Desktop has **Settings → Activity Privacy → Display current activity as a status message** enabled.

## Configuration

Edit `settings.json` (changes apply automatically on the next 5-second tick without restarting):

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Enable or pause Rich Presence updates. |
| `applicationId` | `string` | `""` | Discord Application ID (17–20 digits). |
| `iconTheme` | `"nightly" \| "black" \| "blueprint"` | `"nightly"` | T3 Code large icon style. |
| `largeImageUrl` | `string` | *(optional)* | Custom HTTPS PNG URL overriding `iconTheme`. |
| `brandName` | `string` | `"🌌 T3 Code"` | Custom brand prefix for the large icon hover tooltip (`large_text`). |
| `showVersion` | `boolean` | `true` (`false` if `brandName` set) | Append the T3 Code server version after `brandName` in `large_text`. |
| `providerIcons` | `Record<string, string>` | *(optional)* | Map of provider ID to custom HTTPS PNG URL. |
| `showAllActiveModels` | `boolean` | `true` | Show every active model when multiple runs are active. |
| `showTokenStats` | `boolean` | `true` | Show Today / Month / All-Time token counts. |
| `showAction` | `boolean` | `true` | Show live agent action (e.g. `💻 Running command`). |
| `showContextUsage` | `boolean` | `true` | Show context window percentage in the provider tooltip. |
| `showParallelCount` | `boolean` | `true` | Show active run + subagent counts in the large icon tooltip. |
| `showProject` | `boolean` | `false` | Include project folder name (disabled for privacy). |
| `showBranch` | `boolean` | `false` | Include git branch name when `showProject` is `true`. |
| `showThreadTitle` | `boolean` | `false` | Include truncated thread title when `showProject` is enabled. |
| `hiddenProjectPatterns` | `string[]` | `["OneDrive"]` | Substrings to omit when `showProject` is enabled. |
| `showIdle` | `boolean` | `true` | Show Standby card while T3 Code is open with no running turns. |
| `idleTimeoutMinutes` | `number` | `30` | Clear Standby card after N minutes of inactivity (`0` = never). |
| `showButtons` | `boolean` | `true` | Show profile action buttons (`T3 Code`, `GitHub`). |
| `buttons` | `{ label, url }[]` | T3 Code + GitHub | Custom buttons (max 2, label up to 32 chars). |
| `peerServer` | `object` | `{ enabled: false, port: 37731, ... }` | Optional HTTP status server for multi-machine Tailnet sync. |
| `peers` | `object[]` | `[]` | Peer endpoints (`{ name, url, token, includeTokenStats }`) to merge into Discord presence. |

### Multi-Machine Peer Sync (Optional)

Run the daemon on multiple machines (e.g., Windows desktop + macOS laptop) and link them over Tailscale so whichever machine is active updates Discord with combined active models and Today / Month / All-Time token totals.

1. Generate a shared secret token (never commit `settings.json`):
   ```bash
   node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'
   ```
2. On each machine, enable `peerServer` and list the other machine(s) under `peers` in `settings.json`:
   ```json
   {
     "peerServer": {
       "enabled": true,
       "host": "0.0.0.0",
       "port": 37731,
       "token": "REPLACE_WITH_SHARED_HEX_TOKEN",
       "label": "Mac",
       "allowTailnetOnly": true
     },
     "peers": [
       {
         "name": "PC",
         "url": "http://100.x.y.z:37731/status",
         "token": "REPLACE_WITH_SHARED_HEX_TOKEN",
         "includeTokenStats": true
       }
     ]
   }
   ```
   - `allowTailnetOnly: true` restricts `GET /status` to loopback and Tailscale CGNAT (`100.64.0.0/10`) / IPv6 (`fd7a:115c:a1e0::/48`) peers, plus requires `Authorization: Bearer <token>`.
   - `peer-cache.json` remembers each peer's token counts while offline so Today / Month / All-Time totals remain accurate.

### Environment Overrides

- `T3_HOME`: Override T3 Code data directory (defaults to `~/.t3`).
- `T3_PRESENCE_CONFIG`: Path to `settings.json`.
- `T3_PRESENCE_STATUS`: Path to `status.json`.
- `T3_PRESENCE_PEER_CACHE`: Path to `peer-cache.json`.

## Development & Tests

```bash
npm test          # Run zero-dependency unit tests (node --test)
npm run check     # Print the live Active Rich Presence payload without connecting to Discord
npm run check:idle
```

## Privacy & Architecture

- Opens `~/.t3/userdata/statev2.sqlite` strictly **read-only** (`DatabaseSync(..., { readOnly: true })`).
- Reads `~/.t3/caches/*.json` and `~/.t3/userdata/usage-*-cache-*.json` locally; never modifies T3 Code state.
- Communicates solely with the local Discord Desktop client via IPC (`SET_ACTIVITY`). No prompts, code, file contents, or external telemetry are ever transmitted.

## License

[MITNC-1.1](./LICENSE)
