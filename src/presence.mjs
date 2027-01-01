#!/usr/bin/env node
import { randomUUID, timingSafeEqual } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createConnection, createServer } from "node:net";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const INTERVAL_MS = 5_000;
const CATALOG_TTL_MS = 60_000;
const PEER_FETCH_TIMEOUT_MS = 3_000;
const PEER_GRACE_MS = 15_000;
const T3_DIR = process.env.T3_HOME ? resolve(process.env.T3_HOME) : join(homedir(), ".t3");
const USERDATA_DIR = join(T3_DIR, "userdata");
const DATABASE_PATH = join(USERDATA_DIR, "statev2.sqlite");
const RUNTIME_PATH = join(USERDATA_DIR, "server-runtime.json");
const VERSION_PATH = join(USERDATA_DIR, "desktop-last-started-version");
const CACHES_DIR = join(T3_DIR, "caches");

const SIBLING_CONFIG = fileURLToPath(new URL("./settings.json", import.meta.url));
const PARENT_CONFIG = fileURLToPath(new URL("../settings.json", import.meta.url));
const SIBLING_STATUS = fileURLToPath(new URL("./status.json", import.meta.url));
const PARENT_STATUS = fileURLToPath(new URL("../status.json", import.meta.url));
const SIBLING_PEER_CACHE = fileURLToPath(new URL("./peer-cache.json", import.meta.url));
const PARENT_PEER_CACHE = fileURLToPath(new URL("../peer-cache.json", import.meta.url));

const USE_PARENT_FILES = existsSync(PARENT_CONFIG) && !existsSync(SIBLING_CONFIG);

const CONFIG_PATH =
  process.env.T3_PRESENCE_CONFIG ||
  (existsSync(SIBLING_CONFIG)
    ? SIBLING_CONFIG
    : existsSync(PARENT_CONFIG)
      ? PARENT_CONFIG
      : SIBLING_CONFIG);

const STATUS_PATH = process.env.T3_PRESENCE_STATUS || (USE_PARENT_FILES ? PARENT_STATUS : SIBLING_STATUS);
const PEER_CACHE_PATH =
  process.env.T3_PRESENCE_PEER_CACHE || (USE_PARENT_FILES ? PARENT_PEER_CACHE : SIBLING_PEER_CACHE);

const DEFAULT_CONFIG = {
  enabled: true,
  applicationId: "",
  iconTheme: "nightly",
  showProject: false,
  showBranch: false,
  showThreadTitle: false,
  showAllActiveModels: true,
  showTokenStats: true,
  showAction: true,
  showContextUsage: true,
  showParallelCount: true,
  showIdle: true,
  idleTimeoutMinutes: 30,
  showButtons: true,
  hiddenProjectPatterns: ["OneDrive"],
  buttons: [
    { label: "T3 Code", url: "https://t3.codes" },
    { label: "GitHub", url: "https://github.com/pingdotgg/t3code" },
  ],
  peerServer: {
    enabled: false,
    host: "0.0.0.0",
    port: 37731,
    token: "",
    label: "",
    allowTailnetOnly: true,
  },
  peers: [],
};

const THEME_ICONS = {
  nightly: "https://raw.githubusercontent.com/pingdotgg/t3code/main/assets/nightly/nightly-web-icon-512x512.png",
  black: "https://raw.githubusercontent.com/pingdotgg/t3code/main/assets/prod/t3-black-web-icon-512x512.png",
  blueprint: "https://raw.githubusercontent.com/pingdotgg/t3code/main/assets/dev/blueprint-web-icon-512x512.png",
};

const PROVIDER_ICONS = {
  antigravity: "https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/antigravity-color.png",
  codex: "https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/codex-color.png",
  claudeAgent: "https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/claude-color.png",
  cursor: "https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/cursor.png",
  grok: "https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/grok.png",
  opencode: "https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/opencode.png",
  kiro: "https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/kiro.png",
};

const MODEL_FAMILY_ICONS = {
  openai: "https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/openai.png",
  claude: "https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/claude-color.png",
  gemini: "https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark/gemini-color.png",
};

const PROVIDER_NAMES = {
  antigravity: "Antigravity",
  claudeAgent: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  grok: "Grok",
  opencode: "OpenCode",
  kiro: "Kiro",
  pi: "Pi",
  muse: "Muse",
  fx: "fx",
  "meta-muse": "Meta Muse",
  "chatgpt-dot": "ChatGPT Dot",
};

const PROVIDER_EMOJIS = {
  antigravity: "🌌",
  codex: "⚡",
  claudeAgent: "✴️",
  cursor: "💠",
  grok: "🚀",
  opencode: "🧩",
};

const EFFORT_LABELS = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
  persistent: "Persistent",
  ultracode: "Ultracode",
  ultrathink: "Ultrathink",
};

const CACHE_PROVIDERS = [
  "antigravity",
  "codex",
  "claudeAgent",
  "cursor",
  "grok",
  "opencode",
  "kiro",
  "pi",
  "muse",
  "fx",
  "meta-muse",
  "chatgpt-dot",
];

let cachedCatalog;
let cachedCatalogAt = 0;
let idleFallbackStartMs = Date.now();

export function loadConfig(configPath = CONFIG_PATH) {
  const raw = JSON.parse(readFileSync(configPath, "utf8"));
  return {
    ...DEFAULT_CONFIG,
    ...raw,
    hiddenProjectPatterns: Array.isArray(raw.hiddenProjectPatterns)
      ? raw.hiddenProjectPatterns
      : DEFAULT_CONFIG.hiddenProjectPatterns,
    buttons: Array.isArray(raw.buttons) ? raw.buttons : DEFAULT_CONFIG.buttons,
    peerServer: {
      ...DEFAULT_CONFIG.peerServer,
      ...(raw.peerServer && typeof raw.peerServer === "object" ? raw.peerServer : {}),
    },
    peers: Array.isArray(raw.peers) ? raw.peers : DEFAULT_CONFIG.peers,
  };
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function formatVersionString(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^(\d+\.\d+\.\d+)(?:-([a-zA-Z]+))?/.exec(trimmed);
  if (!match) return `v${trimmed.slice(0, 24)}`;
  const base = `v${match[1]}`;
  const channel = match[2]
    ? ` ${match[2].charAt(0).toUpperCase()}${match[2].slice(1).toLowerCase()}`
    : "";
  return `${base}${channel}`;
}

function readT3Version() {
  const runtimeVersion = formatVersionString(readJsonSafe(RUNTIME_PATH)?.serverVersion);
  if (runtimeVersion) return runtimeVersion;
  try {
    return formatVersionString(readFileSync(VERSION_PATH, "utf8")) ?? "Nightly";
  } catch {
    return "Nightly";
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function isT3Running() {
  const rt = readJsonSafe(RUNTIME_PATH);
  if (!rt || typeof rt !== "object") return false;
  return isProcessAlive(Number(rt.pid));
}

function getCatalog() {
  const now = Date.now();
  if (cachedCatalog && now - cachedCatalogAt < CATALOG_TTL_MS) {
    return cachedCatalog;
  }

  const providers = {};
  for (const id of CACHE_PROVIDERS) {
    const data = readJsonSafe(join(CACHES_DIR, `${id}.json`));
    if (!data || typeof data !== "object") continue;

    const models = new Map();
    if (Array.isArray(data.models)) {
      for (const m of data.models) {
        if (!m || typeof m.slug !== "string") continue;
        const optionLabels = {};
        const descriptors = m.capabilities?.optionDescriptors;
        if (Array.isArray(descriptors)) {
          for (const d of descriptors) {
            if (!d || typeof d.id !== "string" || !Array.isArray(d.options)) continue;
            const map = {};
            for (const o of d.options) {
              if (o && o.id != null && typeof o.label === "string") {
                map[String(o.id)] = o.label;
              }
            }
            optionLabels[d.id] = map;
          }
        }
        models.set(m.slug, {
          name: typeof m.name === "string" && m.name.trim() ? m.name.trim() : null,
          optionLabels,
        });
      }
    }

    providers[id] = {
      displayName:
        typeof data.displayName === "string" && data.displayName.trim()
          ? data.displayName.trim()
          : (PROVIDER_NAMES[id] ?? id),
      version: typeof data.version === "string" && data.version.trim() ? data.version.trim() : null,
      models,
    };
  }

  cachedCatalog = {
    providers,
    t3Version: readT3Version(),
  };
  cachedCatalogAt = now;
  return cachedCatalog;
}

export function clampText(value, max = 128) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (trimmed.length < 2) return undefined;
  if (trimmed.length <= max) return trimmed;
  return trimmed.slice(0, max - 1) + "…";
}

function capitalize(word) {
  if (!word) return "";
  return word.charAt(0).toUpperCase() + word.slice(1);
}

export function formatModelSlugFallback(slug) {
  if (typeof slug !== "string" || !slug.trim()) return "Unknown Model";
  const s = slug.trim();
  if (/^gpt-/i.test(s)) {
    const rest = s.slice(4).split("-").map((part) => (/^\d/.test(part) ? part : capitalize(part)));
    return `GPT-${rest.join(" ")}`;
  }
  if (/^claude-/i.test(s)) {
    const parts = s.split("-");
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      if (/^\d+$/.test(parts[i]) && i + 1 < parts.length && /^\d+$/.test(parts[i + 1])) {
        out.push(`${parts[i]}.${parts[i + 1]}`);
        i += 1;
      } else {
        out.push(capitalize(parts[i]));
      }
    }
    return out.join(" ");
  }
  if (/^gemini-/i.test(s)) {
    return s.split("-").map((part) => (/^\d/.test(part) ? part : capitalize(part))).join(" ");
  }
  return s.split("-").map(capitalize).join(" ");
}

function resolveModelInfo(providerId, modelSlug, optionsJson, catalog) {
  const providerMeta = catalog?.providers?.[providerId];
  const modelMeta = modelSlug ? providerMeta?.models?.get(modelSlug) : undefined;
  const modelName = modelMeta?.name ?? formatModelSlugFallback(modelSlug);
  const providerDisplayName =
    providerMeta?.displayName ?? PROVIDER_NAMES[providerId] ?? capitalize(providerId || "Agent");
  const providerVersion = providerMeta?.version ?? null;
  const providerEmoji = PROVIDER_EMOJIS[providerId] ?? "🤖";

  let effort = null;
  let fastMode = false;
  let ultracode = false;
  if (typeof optionsJson === "string" && optionsJson.trim()) {
    try {
      const parsed = JSON.parse(optionsJson);
      if (Array.isArray(parsed)) {
        for (const opt of parsed) {
          if (!opt || typeof opt.id !== "string") continue;
          if (
            opt.id === "thought_level" ||
            opt.id === "reasoningEffort" ||
            opt.id === "effort" ||
            opt.id === "variant"
          ) {
            const val = String(opt.value ?? "").trim();
            const lower = val.toLowerCase();
            if (val && !(opt.id === "variant" && (lower === "t3:default" || lower === "default" || lower === "none"))) {
              const rawLabel =
                modelMeta?.optionLabels?.[opt.id]?.[val] ??
                EFFORT_LABELS[lower] ??
                capitalize(val);
              effort = lower === "xhigh" && rawLabel === "Extra" ? "Extra High" : rawLabel;
            }
          } else if (
            (opt.id === "fastMode" && opt.value === true) ||
            (opt.id === "serviceTier" && opt.value === "priority")
          ) {
            fastMode = true;
          } else if (opt.id === "ultracode" && opt.value === true) {
            ultracode = true;
          }
        }
      }
    } catch {
      // Ignore malformed options JSON.
    }
  }

  return {
    modelName,
    providerDisplayName,
    providerVersion,
    providerEmoji,
    effort,
    fastMode,
    ultracode,
  };
}

export function resolveLargeImage(config) {
  if (typeof config?.largeImageUrl === "string" && /^https?:\/\//i.test(config.largeImageUrl.trim())) {
    return config.largeImageUrl.trim();
  }
  return THEME_ICONS[config?.iconTheme] ?? THEME_ICONS.nightly;
}

export function resolveBrandHeader(config, t3Version) {
  const customBrand =
    typeof config?.brandName === "string" && config.brandName.trim()
      ? config.brandName.trim()
      : null;
  const prefix = customBrand ?? "T3 Code";
  const includeVersion =
    typeof config?.showVersion === "boolean" ? config.showVersion : !customBrand;
  return includeVersion && t3Version ? `${prefix} ${t3Version}` : prefix;
}

export function resolveSmallImage(providerId, modelSlug, config) {
  if (config?.providerIcons && typeof config.providerIcons[providerId] === "string") {
    const custom = config.providerIcons[providerId].trim();
    if (/^https?:\/\//i.test(custom)) return custom;
  }
  if (PROVIDER_ICONS[providerId]) return PROVIDER_ICONS[providerId];
  const lower = (modelSlug ?? "").toLowerCase();
  if (/^(gpt-|o1|o3|o4)/.test(lower)) return MODEL_FAMILY_ICONS.openai;
  if (lower.startsWith("claude-")) return MODEL_FAMILY_ICONS.claude;
  return MODEL_FAMILY_ICONS.gemini;
}

export function formatAction(latestItemRaw, runStatus = null) {
  const fallbackForStatus = () => {
    if (runStatus === "preparing" || runStatus === "starting" || runStatus === "queued") {
      return "Starting";
    }
    if (runStatus === "waiting") return "Waiting";
    return "Working";
  };

  if (typeof latestItemRaw !== "string" || !latestItemRaw) return fallbackForStatus();
  let item;
  try {
    item = JSON.parse(latestItemRaw);
  } catch {
    return fallbackForStatus();
  }

  if (
    item.status === "completed" &&
    item.type !== "assistant_message" &&
    item.type !== "user_input_request" &&
    item.type !== "secret_request"
  ) {
    return runStatus === "waiting" ? "Waiting" : "Thinking";
  }

  switch (item.type) {
    case "command_execution":
      return "Running command";
    case "file_change":
      return "Editing code";
    case "file_search":
      return "Searching files";
    case "web_search":
      return "Web search";
    case "reasoning":
      return "Thinking";
    case "assistant_message":
      return "Writing response";
    case "subagent":
      return "Running subagents";
    case "todo_list":
      return "Planning";
    case "compaction":
      return "Compacting context";
    case "user_input_request":
    case "secret_request":
      return "Awaiting input";
    case "dynamic_tool": {
      const tool = String(item.toolName ?? "").toLowerCase();
      if (/read|view|list_dir|cat/.test(tool)) return "Reading files";
      if (/edit|write|patch|replace/.test(tool)) return "Editing code";
      if (/grep|find|search|glob/.test(tool)) return "Searching code";
      if (/web|fetch|browser|preview/.test(tool)) return "Browsing web";
      if (/bash|shell|exec|command|terminal/.test(tool)) return "Running command";
      if (/subagent|delegate|agent|swarm|workflow/.test(tool)) return "Running subagents";
      return "Running tool";
    }
    default:
      return fallbackForStatus();
  }
}

export function formatProject(projectTitle, branch, config) {
  if (!config?.showProject) return null;
  if (typeof projectTitle !== "string") return null;
  const clean = projectTitle.trim();
  if (!clean || clean === "No project" || clean.startsWith("scratch-")) return null;

  const lower = clean.toLowerCase();
  const patterns = Array.isArray(config.hiddenProjectPatterns) ? config.hiddenProjectPatterns : [];
  for (const pat of patterns) {
    if (typeof pat === "string" && pat.trim() && lower.includes(pat.trim().toLowerCase())) {
      return null;
    }
  }

  const branchClean =
    config.showBranch && typeof branch === "string" && branch.trim()
      ? branch.trim().slice(0, 20)
      : null;

  return branchClean ? `${clean} (${branchClean})` : clean;
}

function getContextPct(ctxRaw) {
  if (typeof ctxRaw !== "string" || !ctxRaw) return null;
  try {
    const parsed = JSON.parse(ctxRaw);
    const used = Number(parsed?.usedTokens);
    const max = Number(parsed?.maxTokens);
    if (!Number.isFinite(used) || !Number.isFinite(max) || max <= 0) return null;
    return Math.min(100, Math.max(0, Math.round((used / max) * 100)));
  } catch {
    return null;
  }
}

function resolveButtons(config) {
  if (config?.showButtons === false) return undefined;
  if (!Array.isArray(config?.buttons)) return undefined;
  const valid = [];
  for (const btn of config.buttons) {
    if (!btn || typeof btn.label !== "string" || typeof btn.url !== "string") continue;
    const label = clampText(btn.label, 32);
    const url = btn.url.trim();
    if (!label || !/^https?:\/\//i.test(url) || url.length > 512) continue;
    valid.push({ label, url });
    if (valid.length >= 2) break;
  }
  return valid.length > 0 ? valid : undefined;
}

let cachedScanTotals = null;
let cachedAgyTotals = null;
let cachedSummaryTotals = null;
let cachedFileDiscoveryAt = 0;
let cachedScanPath = null;
let cachedAgyPath = null;
let cachedSummaryPath = null;

function discoverUsageCacheFiles() {
  const now = Date.now();
  if (now - cachedFileDiscoveryAt < CATALOG_TTL_MS && (cachedScanPath || cachedAgyPath || cachedSummaryPath)) {
    return;
  }
  cachedFileDiscoveryAt = now;
  try {
    const entries = readdirSync(USERDATA_DIR);
    let bestScanVer = -1;
    let bestScan = null;
    let bestAgyVer = -1;
    let bestAgy = null;
    let bestSummaryVer = -1;
    let bestSummary = null;

    for (const name of entries) {
      let m = /^usage-scan-cache-v(\d+)\.json$/.exec(name);
      if (m && Number(m[1]) > bestScanVer) {
        bestScanVer = Number(m[1]);
        bestScan = join(USERDATA_DIR, name);
      }
      m = /^usage-antigravity-cache-v(\d+)\.json$/.exec(name);
      if (m && Number(m[1]) > bestAgyVer) {
        bestAgyVer = Number(m[1]);
        bestAgy = join(USERDATA_DIR, name);
      }
      m = /^usage-summary-cache-v(\d+)\.json$/.exec(name);
      if (m && Number(m[1]) > bestSummaryVer) {
        bestSummaryVer = Number(m[1]);
        bestSummary = join(USERDATA_DIR, name);
      }
    }
    cachedScanPath = bestScan;
    cachedAgyPath = bestAgy;
    cachedSummaryPath = bestSummary;
  } catch {
    // Keep any previously discovered paths on transient fs errors.
  }
}

function readCachedScanTotals(todayKey, todayStartMs, monthStartMs) {
  if (!cachedScanPath) return null;
  try {
    const st = statSync(cachedScanPath);
    if (
      cachedScanTotals &&
      cachedScanTotals.path === cachedScanPath &&
      cachedScanTotals.mtimeMs === st.mtimeMs &&
      cachedScanTotals.size === st.size &&
      cachedScanTotals.todayKey === todayKey
    ) {
      return cachedScanTotals;
    }
    const parsed = JSON.parse(readFileSync(cachedScanPath, "utf8"));
    let today = 0;
    let month = 0;
    let all = 0;
    let maxTs = 0;
    const seen = new Set();
    for (const entry of Object.values(parsed?.files || {})) {
      const recs = [...(entry?.r || []), ...(entry?.t || [])];
      for (const r of recs) {
        if (typeof r?.[8] === "string" && r[8]) {
          const k = `${entry.p}\0${r[8]}`;
          if (seen.has(k)) continue;
          seen.add(k);
        }
        const ts = Number(r?.[0] || 0);
        const total = (Number(r?.[3]) || 0) + (Number(r?.[4]) || 0) + (Number(r?.[5]) || 0) + (Number(r?.[6]) || 0);
        if (!Number.isFinite(total) || total <= 0) continue;
        all += total;
        if (ts >= monthStartMs) month += total;
        if (ts >= todayStartMs) today += total;
        if (ts > maxTs) maxTs = ts;
      }
    }
    cachedScanTotals = { path: cachedScanPath, mtimeMs: st.mtimeMs, size: st.size, todayKey, today, month, all, maxTs };
    return cachedScanTotals;
  } catch {
    return cachedScanTotals;
  }
}

function readCachedAgyTotals(todayKey, todayStartMs, monthStartMs) {
  if (!cachedAgyPath) return null;
  try {
    const st = statSync(cachedAgyPath);
    if (
      cachedAgyTotals &&
      cachedAgyTotals.path === cachedAgyPath &&
      cachedAgyTotals.mtimeMs === st.mtimeMs &&
      cachedAgyTotals.size === st.size &&
      cachedAgyTotals.todayKey === todayKey
    ) {
      return cachedAgyTotals;
    }
    const parsed = JSON.parse(readFileSync(cachedAgyPath, "utf8"));
    let today = 0;
    let month = 0;
    let all = 0;
    let maxTs = 0;
    const seen = new Set();
    for (const dbEntry of Object.values(parsed?.databases || {})) {
      for (const r of dbEntry?.c || []) {
        if (typeof r?.[8] === "string" && r[8]) {
          if (seen.has(r[8])) continue;
          seen.add(r[8]);
        }
        const ts = Number(r?.[0] || 0);
        const total = (Number(r?.[3]) || 0) + (Number(r?.[4]) || 0) + (Number(r?.[5]) || 0) + (Number(r?.[6]) || 0);
        if (!Number.isFinite(total) || total <= 0) continue;
        all += total;
        if (ts >= monthStartMs) month += total;
        if (ts >= todayStartMs) today += total;
        if (ts > maxTs) maxTs = ts;
      }
    }
    cachedAgyTotals = { path: cachedAgyPath, mtimeMs: st.mtimeMs, size: st.size, todayKey, today, month, all, maxTs };
    return cachedAgyTotals;
  } catch {
    return cachedAgyTotals;
  }
}

function readCachedSummaryFallback(todayKey, monthPrefix) {
  if (!cachedSummaryPath) return null;
  try {
    const st = statSync(cachedSummaryPath);
    if (
      cachedSummaryTotals &&
      cachedSummaryTotals.path === cachedSummaryPath &&
      cachedSummaryTotals.mtimeMs === st.mtimeMs &&
      cachedSummaryTotals.size === st.size &&
      cachedSummaryTotals.todayKey === todayKey
    ) {
      return cachedSummaryTotals;
    }
    const parsed = JSON.parse(readFileSync(cachedSummaryPath, "utf8"));
    const summary = parsed?.entries?.[0]?.summary;
    const buckets = Array.isArray(summary?.buckets) ? summary.buckets : [];
    let today = 0;
    let month = 0;
    let all = 0;
    for (const b of buckets) {
      const t = b?.totals;
      if (!t) continue;
      const total =
        (Number(t.uncachedInputTokens) || 0) +
        (Number(t.cachedInputTokens) || 0) +
        (Number(t.cacheCreationTokens) || 0) +
        (Number(t.outputTokens) || 0);
      all += total;
      if (typeof b.day === "string") {
        if (b.day.startsWith(monthPrefix)) month += total;
        if (b.day === todayKey) today += total;
      }
    }
    const readAtMs = Date.parse(summary?.readAt || "");
    const maxTs = Number.isFinite(readAtMs) ? readAtMs : 0;
    cachedSummaryTotals = { path: cachedSummaryPath, mtimeMs: st.mtimeMs, size: st.size, todayKey, today, month, all, maxTs };
    return cachedSummaryTotals;
  } catch {
    return cachedSummaryTotals;
  }
}

function getTokenUsageStats(db) {
  const now = new Date();
  const pad2 = (n) => String(n).padStart(2, "0");
  const monthKey = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
  const todayKey = `${monthKey}-${pad2(now.getDate())}`;
  const monthPrefix = `${monthKey}-`;
  const todayStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const monthStartMs = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  discoverUsageCacheFiles();
  const scan = readCachedScanTotals(todayKey, todayStartMs, monthStartMs);
  const agy = readCachedAgyTotals(todayKey, todayStartMs, monthStartMs);

  let baseToday = 0;
  let baseMonth = 0;
  let baseAll = 0;
  let maxCacheTs = 0;

  if (scan || agy) {
    baseToday = (scan?.today ?? 0) + (agy?.today ?? 0);
    baseMonth = (scan?.month ?? 0) + (agy?.month ?? 0);
    baseAll = (scan?.all ?? 0) + (agy?.all ?? 0);
    maxCacheTs = Math.max(scan?.maxTs ?? 0, agy?.maxTs ?? 0);
  } else {
    const summary = readCachedSummaryFallback(todayKey, monthPrefix);
    if (summary) {
      baseToday = summary.today;
      baseMonth = summary.month;
      baseAll = summary.all;
      maxCacheTs = summary.maxTs;
    }
  }

  let deltaToday = 0;
  let deltaMonth = 0;
  let deltaAll = 0;
  if (db) {
    try {
      const todayStartIso = new Date(todayStartMs).toISOString();
      const monthStartIso = new Date(monthStartMs).toISOString();
      const sinceIso = maxCacheTs > 0 ? new Date(maxCacheTs).toISOString() : "1970-01-01T00:00:00.000Z";
      const tokExpr = `
        (COALESCE(json_extract(payload_json, '$.turnTokenUsage.inputTokens'), 0)
         + COALESCE(json_extract(payload_json, '$.turnTokenUsage.cacheCreationTokens'), 0)
         + COALESCE(json_extract(payload_json, '$.turnTokenUsage.outputTokens'), 0))
      `;
      const row = db
        .prepare(`
          SELECT
            SUM(CASE WHEN completed_at >= ? THEN ${tokExpr} ELSE 0 END) AS delta_today,
            SUM(CASE WHEN completed_at >= ? THEN ${tokExpr} ELSE 0 END) AS delta_month,
            SUM(${tokExpr}) AS delta_all
          FROM orchestration_v2_projection_provider_turns
          WHERE completed_at > ?
        `)
        .get(todayStartIso, monthStartIso, sinceIso);
      deltaToday = Number(row?.delta_today) || 0;
      deltaMonth = Number(row?.delta_month) || 0;
      deltaAll = Number(row?.delta_all) || 0;
    } catch {
      // Ignore SQLite delta failures and fall back to cache totals.
    }
  }

  return {
    todayKey,
    monthKey,
    today: baseToday + deltaToday,
    month: baseMonth + deltaMonth,
    all: baseAll + deltaAll,
  };
}

export function formatCompactTokens(n) {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 100e9 ? 0 : n >= 10e9 ? 1 : 2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 100e6 ? 0 : n >= 10e6 ? 1 : 2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 100e3 ? 0 : 1)}K`;
  return String(Math.round(n));
}

export function formatTokenStatsLine(stats) {
  return `Tokens: Today ${formatCompactTokens(stats.today)} · Month ${formatCompactTokens(stats.month)} · All ${formatCompactTokens(stats.all)}`;
}

export function formatModelsLine(groups) {
  if (groups.length === 0) return "";
  const render = (slice, remaining) => {
    const parts = [];
    for (const g of slice) {
      const suffix = g.count > 1 ? ` ×${g.count}` : "";
      parts.push(`${g.modelName}${suffix}`);
    }
    if (remaining > 0) parts.push(`+${remaining} more`);
    return parts.join(" · ");
  };
  const full = render(groups, 0);
  if (full.length <= 128) return full;
  for (let keep = groups.length - 1; keep >= 1; keep -= 1) {
    const candidate = render(groups.slice(0, keep), groups.length - keep);
    if (candidate.length <= 128) return candidate;
  }
  return clampText(full, 128) ?? "";
}

export function summarizeActiveModels(activeRuns, catalog = { providers: {} }) {
  const map = new Map();
  const providerNames = [];
  const seenProviders = new Set();

  for (const run of activeRuns) {
    const hasPreResolved = typeof run.modelName === "string" && run.modelName.trim();
    const rawSlug = run.model ?? run.modelSlug;
    if (!hasPreResolved && (typeof rawSlug !== "string" || !rawSlug.trim())) continue;

    const info = hasPreResolved
      ? {
          modelName: run.modelName.trim(),
          providerDisplayName:
            run.providerDisplayName ?? PROVIDER_NAMES[run.provider] ?? capitalize(run.provider || "Agent"),
          providerEmoji: run.providerEmoji ?? PROVIDER_EMOJIS[run.provider] ?? "🤖",
        }
      : resolveModelInfo(run.provider, rawSlug, run.model_options, catalog);

    if (!seenProviders.has(info.providerDisplayName)) {
      seenProviders.add(info.providerDisplayName);
      providerNames.push(info.providerDisplayName);
    }
    const key = `${run.provider}\0${info.modelName}`;
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(key, {
        provider: run.provider,
        providerDisplayName: info.providerDisplayName,
        providerEmoji: info.providerEmoji,
        modelName: info.modelName,
        count: 1,
      });
    }
  }

  const groups = [...map.values()];
  return {
    groups,
    providerNames,
    modelsLine: formatModelsLine(groups),
  };
}

export function readLocalSnapshot(config = loadConfig(), options = {}) {
  const catalog = getCatalog();
  const host =
    String(config?.peerServer?.label || hostname() || "local")
      .trim()
      .slice(0, 32) || "local";
  const t3Running = options.forceT3Running ?? isT3Running();

  let db = null;
  try {
    if (existsSync(DATABASE_PATH)) {
      db = new DatabaseSync(DATABASE_PATH, { readOnly: true, timeout: 2_000 });
    }

    const tokenStats =
      config?.showTokenStats !== false
        ? getTokenUsageStats(db)
        : { todayKey: "", monthKey: "", today: 0, month: 0, all: 0 };

    if (!db) {
      return {
        version: 1,
        host,
        t3Running,
        t3Version: catalog.t3Version,
        activeRuns: [],
        subagentCount: 0,
        runsToday: 0,
        threadsToday: 0,
        lastCompleted: null,
        tokenStats,
        updatedAt: new Date().toISOString(),
      };
    }

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayStats = db
      .prepare(`
        SELECT COUNT(*) AS runs_today, COUNT(DISTINCT thread_id) AS threads_today
        FROM orchestration_v2_projection_runs
        WHERE requested_at >= ?
      `)
      .get(todayStart.toISOString());
    const runsToday = Number(todayStats?.runs_today ?? 0);
    const threadsToday = Number(todayStats?.threads_today ?? 0);

    const rawActiveRuns =
      !t3Running || options.forceIdle
        ? []
        : db
            .prepare(`
              SELECT
                run.run_id,
                run.thread_id,
                run.provider,
                run.status AS run_status,
                COALESCE(
                  NULLIF((
                    SELECT json_extract(t.payload_json, '$.model')
                    FROM orchestration_v2_projection_provider_turns t
                    WHERE (
                      (attempt.attempt_id IS NOT NULL AND t.run_attempt_id = attempt.attempt_id)
                      OR (attempt.provider_turn_id IS NOT NULL AND t.provider_turn_id = attempt.provider_turn_id)
                    )
                      AND t.status = 'running'
                    ORDER BY t.ordinal DESC
                    LIMIT 1
                  ), ''),
                  json_extract(run.payload_json, '$.modelSelection.model')
                ) AS model,
                json_extract(run.payload_json, '$.modelSelection.options') AS model_options,
                json_extract(run.payload_json, '$.startedAt') AS started_at,
                run.requested_at,
                thread.interaction_mode,
                json_extract(pt.payload_json, '$.contextUsage') AS context_usage
              FROM orchestration_v2_projection_runs run
              LEFT JOIN orchestration_v2_projection_threads thread ON thread.thread_id = run.thread_id
              LEFT JOIN orchestration_v2_projection_run_attempts attempt
                ON attempt.attempt_id = json_extract(run.payload_json, '$.activeAttemptId')
              LEFT JOIN orchestration_v2_projection_provider_threads pt
                ON pt.provider_thread_id = COALESCE(attempt.provider_thread_id, run.provider_thread_id)
              WHERE run.status IN ('preparing', 'starting', 'running', 'waiting', 'queued')
                AND run.completed_at IS NULL
                AND NOT (
                  run.status = 'queued'
                  AND json_valid(run.payload_json)
                  AND json_extract(run.payload_json, '$.queueHeld') IS 1
                )
                AND thread.deleted_at IS NULL
              ORDER BY COALESCE(json_extract(run.payload_json, '$.startedAt'), run.requested_at) DESC
            `)
            .all();

    const validRuns = rawActiveRuns.filter((r) => typeof r.model === "string" && r.model.trim());
    const latestItemStmt =
      validRuns.length > 0 && config?.showAction !== false
        ? db.prepare(`
            SELECT json_object(
              'type', i.type,
              'status', i.status,
              'toolName', json_extract(i.payload_json, '$.toolName'),
              'title', json_extract(i.payload_json, '$.title')
            ) AS latest_item
            FROM orchestration_v2_projection_turn_items i
            WHERE i.thread_id = ?
              AND i.run_id = ?
              AND i.type NOT IN ('user_message', 'checkpoint', 'notification', 'system_notice', 'handoff')
            ORDER BY i.ordinal DESC
            LIMIT 1
          `)
        : null;

    const activeThreadIds = new Set();
    const activeRuns = validRuns.map((run) => {
      activeThreadIds.add(run.thread_id);
      const info = resolveModelInfo(run.provider, run.model, run.model_options, catalog);
      const startedAtMs = Date.parse(run.started_at || run.requested_at);
      const latestItemRow = latestItemStmt ? latestItemStmt.get(run.thread_id, run.run_id) : null;
      return {
        provider: run.provider,
        providerDisplayName: info.providerDisplayName,
        providerVersion: info.providerVersion,
        providerEmoji: info.providerEmoji,
        modelSlug: run.model,
        modelName: info.modelName,
        effort: info.effort,
        fastMode: info.fastMode,
        ultracode: info.ultracode,
        interactionMode: run.interaction_mode ?? null,
        runStatus: run.run_status ?? "running",
        startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : Date.now(),
        action: config?.showAction !== false ? formatAction(latestItemRow?.latest_item, run.run_status) : null,
        contextPct: config?.showContextUsage !== false ? getContextPct(run.context_usage) : null,
      };
    });

    let subagentCount = 0;
    const subagentCoveredThreads = new Set();
    if (t3Running && !options.forceIdle) {
      let runningSubagents = [];
      try {
        runningSubagents = db
          .prepare(`
            SELECT
              sub.subagent_id,
              sub.thread_id,
              sub.provider,
              sub.origin,
              sub.child_thread_id,
              sub.status,
              sub.started_at,
              COALESCE(
                NULLIF(json_extract(sub.payload_json, '$.executedModel'), ''),
                NULLIF(json_extract(sub.payload_json, '$.modelSelection.model'), ''),
                NULLIF(json_extract(sub.payload_json, '$.model'), ''),
                json_extract(parent_run.payload_json, '$.modelSelection.model')
              ) AS model,
              COALESCE(
                json_extract(sub.payload_json, '$.modelSelection.options'),
                json_extract(parent_run.payload_json, '$.modelSelection.options')
              ) AS model_options,
              json_extract(sub.payload_json, '$.remoteChild') IS NOT NULL AS is_remote
            FROM orchestration_v2_projection_subagents sub
            JOIN orchestration_v2_projection_threads owner ON owner.thread_id = sub.thread_id
            LEFT JOIN orchestration_v2_projection_runs parent_run ON parent_run.run_id = sub.run_id
            WHERE sub.status IN ('running', 'pending', 'waiting')
              AND owner.deleted_at IS NULL
              AND owner.archived_at IS NULL
          `)
          .all();
      } catch {
        // Ignore schema variations on older T3 Code databases.
      }

      for (const sub of runningSubagents) {
        const coveredByChildRun = Boolean(sub.child_thread_id && activeThreadIds.has(sub.child_thread_id));
        if (coveredByChildRun) {
          continue;
        }
        const parentActive = activeThreadIds.has(sub.thread_id);
        const isNative = sub.origin === "provider_native";
        const isRemote = Boolean(sub.is_remote);
        const hasModel = typeof sub.model === "string" && sub.model.trim();
        if (hasModel && (!parentActive || (!isNative && !isRemote))) {
          const info = resolveModelInfo(sub.provider, sub.model, sub.model_options, catalog);
          const startedAtMs = Date.parse(sub.started_at || "");
          subagentCoveredThreads.add(sub.thread_id);
          activeRuns.push({
            provider: sub.provider,
            providerDisplayName: info.providerDisplayName,
            providerVersion: info.providerVersion,
            providerEmoji: info.providerEmoji,
            modelSlug: sub.model,
            modelName: info.modelName,
            effort: info.effort,
            fastMode: info.fastMode,
            ultracode: info.ultracode,
            interactionMode: null,
            runStatus: sub.status ?? "running",
            isSubagent: true,
            ...(isRemote ? { isRemoteSubagent: true } : {}),
            startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : Date.now(),
            action: config?.showAction !== false ? "Running subagents" : null,
            contextPct: null,
          });
        } else if (!isRemote) {
          subagentCount += 1;
        }
      }

      let pendingBgRows = [];
      try {
        pendingBgRows = db
          .prepare(`
            SELECT
              pt.thread_id,
              COALESCE(latest_run.provider, pt.provider) AS provider,
              pt.updated_at,
              json_extract(pt.payload_json, '$.pendingBackgroundTasks') AS pending_tasks,
              json_extract(pt.payload_json, '$.contextUsage') AS context_usage,
              json_extract(latest_run.payload_json, '$.modelSelection.model') AS model,
              json_extract(latest_run.payload_json, '$.modelSelection.options') AS model_options,
              json_extract(latest_run.payload_json, '$.startedAt') AS started_at,
              latest_run.requested_at AS requested_at
            FROM orchestration_v2_projection_provider_threads pt
            JOIN orchestration_v2_projection_threads owner ON owner.thread_id = pt.thread_id
            LEFT JOIN orchestration_v2_projection_runs latest_run
              ON latest_run.run_id = (
                SELECT r.run_id
                FROM orchestration_v2_projection_runs r
                WHERE r.thread_id = pt.thread_id
                ORDER BY r.ordinal DESC
                LIMIT 1
              )
            WHERE owner.deleted_at IS NULL
              AND owner.archived_at IS NULL
              AND json_valid(pt.payload_json)
              AND json_array_length(pt.payload_json, '$.pendingBackgroundTasks') > 0
              AND EXISTS (
                SELECT 1 FROM json_each(pt.payload_json, '$.pendingBackgroundTasks') AS task
                WHERE json_extract(task.value, '$.awaited') = 1
                   OR json_extract(task.value, '$.kind') IN ('subagent', 'background_task')
              )
          `)
          .all();
      } catch {
        // Ignore schema variations on older T3 Code databases.
      }

      const seenBgThreads = new Set();
      for (const bg of pendingBgRows) {
        if (
          activeThreadIds.has(bg.thread_id) ||
          subagentCoveredThreads.has(bg.thread_id) ||
          seenBgThreads.has(bg.thread_id)
        ) {
          continue;
        }
        if (typeof bg.model !== "string" || !bg.model.trim()) continue;
        seenBgThreads.add(bg.thread_id);

        let hasSubagentTask = false;
        try {
          const tasks = JSON.parse(bg.pending_tasks || "[]");
          hasSubagentTask = Array.isArray(tasks) && tasks.some((t) => t?.kind === "subagent");
        } catch {}

        const info = resolveModelInfo(bg.provider, bg.model, bg.model_options, catalog);
        const startedAtMs = Date.parse(bg.started_at || bg.requested_at || bg.updated_at || "");
        activeRuns.push({
          provider: bg.provider,
          providerDisplayName: info.providerDisplayName,
          providerVersion: info.providerVersion,
          providerEmoji: info.providerEmoji,
          modelSlug: bg.model,
          modelName: info.modelName,
          effort: info.effort,
          fastMode: info.fastMode,
          ultracode: info.ultracode,
          interactionMode: null,
          runStatus: "background",
          isBackground: true,
          startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : Date.now(),
          action: config?.showAction !== false ? (hasSubagentTask ? "Running subagents" : "Background task") : null,
          contextPct: config?.showContextUsage !== false ? getContextPct(bg.context_usage) : null,
        });
      }
    }

    let lastCompleted = null;
    if (t3Running && activeRuns.length === 0) {
      const latestCompleted = db
        .prepare(`
          SELECT
            run.provider,
            json_extract(run.payload_json, '$.modelSelection.model') AS model,
            json_extract(run.payload_json, '$.modelSelection.options') AS model_options,
            run.completed_at
          FROM orchestration_v2_projection_runs run
          WHERE run.completed_at IS NOT NULL
          ORDER BY run.completed_at DESC
          LIMIT 1
        `)
        .get();
      if (latestCompleted?.model) {
        const lastInfo = resolveModelInfo(
          latestCompleted.provider,
          latestCompleted.model,
          latestCompleted.model_options,
          catalog,
        );
        const completedAtMs = Date.parse(latestCompleted.completed_at || "");
        lastCompleted = {
          provider: latestCompleted.provider,
          providerDisplayName: lastInfo.providerDisplayName,
          modelSlug: latestCompleted.model,
          modelName: lastInfo.modelName,
          completedAtMs: Number.isFinite(completedAtMs) ? completedAtMs : null,
        };
      }
    }

    return {
      version: 1,
      host,
      t3Running,
      t3Version: catalog.t3Version,
      activeRuns,
      subagentCount,
      runsToday,
      threadsToday,
      lastCompleted,
      tokenStats,
      updatedAt: new Date().toISOString(),
    };
  } finally {
    db?.close();
  }
}

function normalizeEffortLabel(label) {
  if (typeof label !== "string") return null;
  const trimmed = label.trim();
  if (!trimmed) return null;
  return trimmed === "Extra" ? "Extra High" : trimmed;
}

function normalizeActionLabel(label) {
  if (typeof label !== "string") return null;
  const cleaned = label.replace(/^[^\p{L}\p{N}]+/u, "").trim();
  return cleaned || null;
}

export function buildActivityFromSnapshots(localSnapshot, peerResults = [], peerCache = {}, config = {}) {
  const localTokens = localSnapshot?.tokenStats ?? { todayKey: "", monthKey: "", today: 0, month: 0, all: 0 };
  let totalToday = Number(localTokens.today) || 0;
  let totalMonth = Number(localTokens.month) || 0;
  let totalAll = Number(localTokens.all) || 0;

  for (const pr of peerResults ?? []) {
    if (pr?.peer?.includeTokenStats === false) continue;
    const peerKey = pr?.peer?.name || pr?.peer?.url;
    const src = pr?.online ? pr.snapshot?.tokenStats : peerCache?.[peerKey];
    if (!src) continue;
    totalAll += Number(src.all) || 0;
    if (localTokens.monthKey && src.monthKey === localTokens.monthKey) {
      totalMonth += Number(src.month) || 0;
    }
    if (localTokens.todayKey && src.todayKey === localTokens.todayKey) {
      totalToday += Number(src.today) || 0;
    }
  }
  const mergedTokens = { today: totalToday, month: totalMonth, all: totalAll };

  const onlineT3Snaps = [];
  if (localSnapshot?.t3Running) onlineT3Snaps.push(localSnapshot);
  for (const pr of peerResults ?? []) {
    if (pr?.online && pr.snapshot?.t3Running) {
      onlineT3Snaps.push(pr.snapshot);
    }
  }
  if (onlineT3Snaps.length === 0) return null;

  const rawActiveRuns = [];
  let totalSubagents = 0;
  let totalRunsToday = 0;
  let totalThreadsToday = 0;
  let peerHasActiveWork = false;

  for (const pr of peerResults ?? []) {
    if (pr?.online && pr.snapshot?.t3Running && (pr.snapshot.activeRuns?.length ?? 0) > 0) {
      peerHasActiveWork = true;
    }
  }

  for (const snap of onlineT3Snaps) {
    totalSubagents += Number(snap.subagentCount) || 0;
    totalRunsToday += Number(snap.runsToday) || 0;
    totalThreadsToday += Number(snap.threadsToday) || 0;
    for (const run of snap.activeRuns ?? []) {
      if (run.isRemoteSubagent && peerHasActiveWork) continue;
      rawActiveRuns.push({
        ...run,
        host: run.host || snap.host,
      });
    }
  }

  const primaryRuns = rawActiveRuns.filter((r) => !r.isBackground && !r.isSubagent);
  const aiRuns = rawActiveRuns.filter((r) => !r.isBackground);
  const backgroundRuns = rawActiveRuns.filter((r) => r.isBackground);
  const displayedRuns = aiRuns.length > 0 ? aiRuns : backgroundRuns;
  const extraBackgroundCount = aiRuns.length > 0 ? backgroundRuns.length : 0;

  const t3Version = localSnapshot?.t3Version || onlineT3Snaps[0]?.t3Version || "Nightly";
  const brandHeader = resolveBrandHeader(config, t3Version);
  const buttons = resolveButtons(config);

  if (displayedRuns.length === 0) {
    if (config?.showIdle === false) return null;

    let latestCompleted = null;
    for (const snap of onlineT3Snaps) {
      const candidate = snap.lastCompleted;
      if (!candidate) continue;
      if (!latestCompleted || (Number(candidate.completedAtMs) || 0) > (Number(latestCompleted.completedAtMs) || 0)) {
        latestCompleted = candidate;
      }
    }

    const completedMs = latestCompleted?.completedAtMs;
    if (
      Number.isFinite(completedMs) &&
      typeof config?.idleTimeoutMinutes === "number" &&
      config.idleTimeoutMinutes > 0 &&
      Date.now() - completedMs > config.idleTimeoutMinutes * 60_000
    ) {
      return null;
    }

    const idleStartMs = Number.isFinite(completedMs) ? completedMs : idleFallbackStartMs;
    const details = clampText(
      latestCompleted ? `Standby · Last: ${latestCompleted.modelName}` : "Standby · Ready",
    );
    const state = clampText(
      config?.showTokenStats !== false && mergedTokens.all > 0
        ? formatTokenStatsLine(mergedTokens)
        : `${totalRunsToday} runs · ${totalThreadsToday} threads today`,
    );
    const onlineHostsBadge = onlineT3Snaps.length > 1 ? ` · ${onlineT3Snaps.length} hosts online` : "";
    const largeText = clampText(
      `${brandHeader} · Standby${onlineHostsBadge} · ${totalRunsToday} runs today`,
    );

    const assets = {
      large_image: resolveLargeImage(config),
      ...(largeText ? { large_text: largeText } : {}),
    };
    if (latestCompleted) {
      assets.small_image = resolveSmallImage(latestCompleted.provider, latestCompleted.modelSlug, config);
      const smallText = clampText(`Idle · Last: ${latestCompleted.providerDisplayName}`);
      if (smallText) assets.small_text = smallText;
    }

    return {
      type: 0,
      ...(details ? { details } : {}),
      ...(state ? { state } : {}),
      timestamps: { start: Math.floor(idleStartMs / 1_000) },
      assets,
      ...(buttons ? { buttons } : {}),
      instance: false,
    };
  }

  idleFallbackStartMs = Date.now();

  const runPriority = (r) => {
    if (!r.isBackground && !r.isSubagent && r.runStatus !== "waiting") return 0;
    if (!r.isBackground && !r.isSubagent) return 1;
    if (r.isSubagent) return 2;
    return 3;
  };
  const sortedDisplayedRuns = [...displayedRuns].sort((a, b) => {
    const prioDiff = runPriority(a) - runPriority(b);
    if (prioDiff !== 0) return prioDiff;
    return (Number(b.startedAtMs) || 0) - (Number(a.startedAtMs) || 0);
  });

  const featured = sortedDisplayedRuns[0];
  const timerSource = primaryRuns.length > 0 ? primaryRuns : displayedRuns;
  const validStartTimes = timerSource.map((r) => Number(r.startedAtMs)).filter((n) => Number.isFinite(n) && n > 0);
  const sessionStartMs = validStartTimes.length > 0 ? Math.min(...validStartTimes) : featured.startedAtMs;

  const modelSummary = summarizeActiveModels(sortedDisplayedRuns, { providers: {} });
  const activeHosts = [...new Set(rawActiveRuns.map((r) => r.host).filter(Boolean))];
  const featuredEffort = normalizeEffortLabel(featured.effort);
  const actionLabel = config?.showAction !== false ? normalizeActionLabel(featured.action) : null;

  let details;
  if (config?.showAllActiveModels !== false && modelSummary.groups.length > 1 && modelSummary.modelsLine) {
    details = clampText(modelSummary.modelsLine);
  } else {
    const countSuffix = modelSummary.groups[0]?.count > 1 ? ` ×${modelSummary.groups[0].count}` : "";
    const detailParts = [`${featured.modelName}${countSuffix}`];
    if (featuredEffort) {
      detailParts.push(featuredEffort);
    }
    if (featured.fastMode) {
      detailParts.push("Fast");
    }
    if (featured.ultracode && !/ultracode/i.test(featuredEffort ?? "")) {
      detailParts.push("Ultracode");
    }
    if (featured.interactionMode === "plan") {
      detailParts.push("Plan");
    }
    if (actionLabel) {
      detailParts.push(actionLabel);
    }
    details = clampText(detailParts.join(" · "));
  }

  let parallelBadge = null;
  if (config?.showParallelCount !== false) {
    const extras = [];
    if (totalSubagents > 0) extras.push(`+${totalSubagents} sub`);
    if (extraBackgroundCount > 0) extras.push(`+${extraBackgroundCount} bg`);
    if (displayedRuns.length > 1 || extras.length > 0) {
      const baseLabel = aiRuns.length > 0 ? `${displayedRuns.length} active` : `${displayedRuns.length} background`;
      parallelBadge = extras.length > 0 ? `${baseLabel} (${extras.join(", ")})` : baseLabel;
    }
  }

  const stateParts = [];
  if (config?.showTokenStats !== false && mergedTokens.all > 0) {
    stateParts.push(formatTokenStatsLine(mergedTokens));
  } else {
    if (actionLabel) stateParts.push(actionLabel);
    if (parallelBadge) stateParts.push(parallelBadge);
    stateParts.push(`${totalRunsToday} runs today`);
  }
  const state = clampText(stateParts.join(" · "));

  const largeTextParts = [brandHeader];
  if (actionLabel) largeTextParts.push(actionLabel);
  if (parallelBadge) largeTextParts.push(parallelBadge);
  if (activeHosts.length > 1) {
    largeTextParts.push(`${activeHosts.length} hosts`);
  } else if (activeHosts.length === 1 && activeHosts[0] !== localSnapshot?.host) {
    largeTextParts.push(activeHosts[0]);
  } else if (!parallelBadge) {
    largeTextParts.push(`${totalRunsToday} runs today`);
  }
  const largeText = clampText(largeTextParts.join(" · "));

  const ctxBadge =
    config?.showContextUsage !== false && Number.isFinite(featured.contextPct)
      ? `${featured.contextPct}% context`
      : null;
  let smallText;
  if (modelSummary.providerNames.length > 1) {
    const smallParts = [`${modelSummary.providerNames.join(" + ")}`, `${modelSummary.groups.length} models`];
    if (ctxBadge) smallParts.push(ctxBadge);
    smallText = clampText(smallParts.join(" · "));
  } else {
    const pName =
      featured.providerDisplayName ?? PROVIDER_NAMES[featured.provider] ?? capitalize(featured.provider || "Agent");
    const smallParts = [
      `${pName}${featured.providerVersion ? ` v${featured.providerVersion}` : ""}`,
      `${featured.modelName}${featuredEffort ? ` (${featuredEffort})` : ""}`,
    ];
    if (ctxBadge) smallParts.push(ctxBadge);
    smallText = clampText(smallParts.join(" · "));
  }

  return {
    type: 0,
    ...(details ? { details } : {}),
    ...(state ? { state } : {}),
    ...(Number.isFinite(sessionStartMs)
      ? { timestamps: { start: Math.floor(sessionStartMs / 1_000) } }
      : {}),
    assets: {
      large_image: resolveLargeImage(config),
      ...(largeText ? { large_text: largeText } : {}),
      small_image: resolveSmallImage(featured.provider, featured.modelSlug, config),
      ...(smallText ? { small_text: smallText } : {}),
    },
    ...(buttons ? { buttons } : {}),
    instance: false,
  };
}

export function readActivity(config = loadConfig(), options = {}) {
  const localSnapshot = readLocalSnapshot(config, {
    ...options,
    forceT3Running: options.forceT3Running ?? true,
  });
  return buildActivityFromSnapshots(localSnapshot, [], {}, config);
}

export function isTailnetOrLoopback(remoteAddress) {
  if (typeof remoteAddress !== "string" || !remoteAddress) return false;
  let addr = remoteAddress.trim().toLowerCase();
  if (addr.startsWith("::ffff:")) addr = addr.slice(7);
  const zoneIdx = addr.indexOf("%");
  if (zoneIdx !== -1) addr = addr.slice(0, zoneIdx);

  if (addr === "::1" || addr === "127.0.0.1" || addr.startsWith("127.")) return true;
  if (addr.startsWith("fd7a:115c:a1e0:")) return true;

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (!ipv4) return false;
  const o1 = Number(ipv4[1]);
  const o2 = Number(ipv4[2]);
  const o3 = Number(ipv4[3]);
  const o4 = Number(ipv4[4]);
  if (o1 > 255 || o2 > 255 || o3 > 255 || o4 > 255) return false;
  return o1 === 100 && o2 >= 64 && o2 <= 127;
}

function tokensMatch(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}

let peerHttpServer = null;
let peerHttpBindKey = null;
let activePeerServerPort = null;
let latestLocalSnapshot = null;
let latestLocalConfig = null;

function stopPeerServer() {
  if (peerHttpServer) {
    try {
      peerHttpServer.close();
    } catch {}
    peerHttpServer = null;
  }
  peerHttpBindKey = null;
  activePeerServerPort = null;
}

function syncPeerServer(config) {
  const ps = config?.peerServer;
  const enabled = ps?.enabled === true && typeof ps?.token === "string" && ps.token.trim().length > 0;
  if (!enabled) {
    stopPeerServer();
    return;
  }
  const host = typeof ps.host === "string" && ps.host.trim() ? ps.host.trim() : "0.0.0.0";
  const port = Number.isInteger(ps.port) && ps.port > 0 && ps.port <= 65535 ? ps.port : 37731;
  const key = `${host}:${port}`;
  if (peerHttpServer && peerHttpBindKey === key) return;

  stopPeerServer();
  const server = createHttpServer((req, res) => {
    const curConfig = latestLocalConfig ?? loadConfig();
    const curPs = curConfig.peerServer ?? {};
    const urlPath = (req.url || "/").split("?")[0];
    if (req.method !== "GET" || urlPath !== "/status") {
      res.writeHead(404, { "content-type": "application/json", "cache-control": "no-store" });
      res.end('{"error":"not_found"}\n');
      return;
    }
    if (curPs.allowTailnetOnly !== false && !isTailnetOrLoopback(req.socket?.remoteAddress)) {
      res.writeHead(403, { "content-type": "application/json", "cache-control": "no-store" });
      res.end('{"error":"forbidden"}\n');
      return;
    }
    const auth = req.headers.authorization || "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!tokensMatch(bearer, String(curPs.token || "").trim())) {
      res.writeHead(401, { "content-type": "application/json", "cache-control": "no-store" });
      res.end('{"error":"unauthorized"}\n');
      return;
    }
    const stale =
      !latestLocalSnapshot ||
      !Number.isFinite(Date.parse(latestLocalSnapshot.updatedAt || "")) ||
      Date.now() - Date.parse(latestLocalSnapshot.updatedAt) > INTERVAL_MS;
    if (stale) {
      try {
        latestLocalSnapshot = readLocalSnapshot(curConfig);
      } catch {
        if (!latestLocalSnapshot) {
          res.writeHead(503, { "content-type": "application/json", "cache-control": "no-store" });
          res.end('{"error":"unavailable"}\n');
          return;
        }
      }
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(latestLocalSnapshot) + "\n");
  });

  server.on("error", () => {
    activePeerServerPort = null;
  });

  server.listen(port, host, () => {
    activePeerServerPort = port;
  });
  peerHttpServer = server;
  peerHttpBindKey = key;
}

let inMemoryPeerCache = null;
const peerLastOnline = new Map();

function loadPeerCache() {
  if (inMemoryPeerCache) return inMemoryPeerCache;
  const loaded = readJsonSafe(PEER_CACHE_PATH);
  inMemoryPeerCache = loaded && typeof loaded === "object" && !Array.isArray(loaded) ? loaded : {};
  return inMemoryPeerCache;
}

function savePeerCacheIfChanged(cache, dirty) {
  if (!dirty) return;
  try {
    writeFileSync(PEER_CACHE_PATH, JSON.stringify(cache, null, 2) + "\n");
  } catch {
    // Ignore disk cache write errors.
  }
}

async function fetchPeers(config) {
  const peers = Array.isArray(config?.peers) ? config.peers : [];
  if (peers.length === 0) return [];
  const now = Date.now();

  const results = await Promise.all(
    peers.map(async (peer) => {
      if (!peer || typeof peer.url !== "string" || !/^https?:\/\//i.test(peer.url.trim())) {
        return { peer, online: false, snapshot: null };
      }
      const key = peer.name || peer.url.trim();
      try {
        const headers = {};
        if (typeof peer.token === "string" && peer.token.trim()) {
          headers.Authorization = `Bearer ${peer.token.trim()}`;
        }
        const res = await fetch(peer.url.trim(), {
          headers,
          signal: AbortSignal.timeout(PEER_FETCH_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const snapshot = await res.json();
        if (!snapshot || snapshot.version !== 1) throw new Error("Invalid peer snapshot");
        peerLastOnline.set(key, { snapshot, at: now });
        return { peer, online: true, snapshot };
      } catch {
        const prev = peerLastOnline.get(key);
        if (prev && now - prev.at <= PEER_GRACE_MS) {
          return { peer, online: true, snapshot: prev.snapshot, stale: true };
        }
        return { peer, online: false, snapshot: null };
      }
    }),
  );

  const cache = loadPeerCache();
  let dirty = false;
  for (const r of results) {
    if (!r.online || !r.snapshot?.tokenStats) continue;
    const key = r.peer.name || r.peer.url;
    const ts = r.snapshot.tokenStats;
    const prev = cache[key];
    if (
      !prev ||
      prev.todayKey !== ts.todayKey ||
      prev.monthKey !== ts.monthKey ||
      prev.today !== ts.today ||
      prev.month !== ts.month ||
      prev.all !== ts.all
    ) {
      cache[key] = {
        todayKey: ts.todayKey,
        monthKey: ts.monthKey,
        today: ts.today,
        month: ts.month,
        all: ts.all,
        updatedAt: r.snapshot.updatedAt || new Date().toISOString(),
      };
      dirty = true;
    }
  }
  savePeerCacheIfChanged(cache, dirty);
  return results;
}

function frame(opcode, message) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(8);
  header.writeUInt32LE(opcode);
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

function discordIpcCandidates() {
  if (process.platform === "win32") {
    const pipes = [];
    for (let i = 0; i < 10; i += 1) {
      pipes.push(`\\\\.\\pipe\\discord-ipc-${i}`);
    }
    return pipes;
  }

  const baseDirs = [];
  const rawDirs = [
    process.env.XDG_RUNTIME_DIR,
    process.env.TMPDIR,
    tmpdir(),
    process.env.TMP,
    process.env.TEMP,
    "/tmp",
  ];
  for (const dir of rawDirs) {
    if (!dir) continue;
    const clean = dir.replace(/\/+$/, "");
    if (!baseDirs.includes(clean)) baseDirs.push(clean);
    const flatpakDir = join(clean, "app", "com.discordapp.Discord");
    if (!baseDirs.includes(flatpakDir)) baseDirs.push(flatpakDir);
    const snapDir = join(clean, "snap.discord");
    if (!baseDirs.includes(snapDir)) baseDirs.push(snapDir);
  }

  const paths = [];
  for (const dir of baseDirs) {
    for (let i = 0; i < 10; i += 1) {
      paths.push(join(dir, `discord-ipc-${i}`));
    }
  }
  return paths;
}

function openPipe(ipcPath, appId, onResponse, onClose) {
  return new Promise((resolvePromise, reject) => {
    const socket = createConnection(ipcPath);
    const timeout = setTimeout(() => socket.destroy(new Error("Discord IPC timed out")), 2_000);
    let ready = false;
    let buffer = Buffer.alloc(0);

    socket.on("connect", () => socket.write(frame(0, { v: 1, client_id: appId })));
    socket.on("error", (error) => {
      clearTimeout(timeout);
      if (!ready) {
        reject(error);
      } else {
        onClose(error);
        socket.destroy();
      }
    });
    socket.on("close", () => {
      clearTimeout(timeout);
      if (!ready) {
        reject(new Error("Discord IPC closed"));
      } else {
        onClose();
      }
    });
    socket.on("data", (chunk) => {
      try {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 8) {
          const opcode = buffer.readUInt32LE(0);
          const size = buffer.readUInt32LE(4);
          if (size > 1_048_576) throw new Error("Discord IPC frame too large");
          if (buffer.length < 8 + size) return;
          const message = JSON.parse(buffer.toString("utf8", 8, 8 + size));
          buffer = buffer.subarray(8 + size);
          if (opcode === 2) throw new Error(message.message ?? "Discord disconnected");
          if (opcode === 3) socket.write(frame(4, message));
          if (opcode !== 1) continue;

          if (!ready && message.evt === "READY") {
            ready = true;
            clearTimeout(timeout);
            resolvePromise(socket);
          } else if (message.cmd === "SET_ACTIVITY" || message.evt === "ERROR") {
            onResponse(message);
          }
        }
      } catch (error) {
        socket.destroy(error);
      }
    });
  });
}

async function connectDiscord(appId, onResponse, onClose) {
  for (const ipcPath of discordIpcCandidates()) {
    try {
      return await openPipe(ipcPath, appId, onResponse, onClose);
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ECONNREFUSED" && error.code !== "ENOTDIR") {
        throw error;
      }
    }
  }
  throw new Error("Discord desktop IPC unavailable");
}

let socket;
let connectedApp;
let sent;
let pending;
let lastStatus;

function status(state, extra = {}) {
  const normalized = typeof extra === "string" ? { details: extra } : extra;
  const payload = {
    state,
    ...normalized,
    ...(activePeerServerPort !== null ? { peerServerPort: activePeerServerPort } : {}),
    pid: process.pid,
  };
  const current = JSON.stringify(payload);
  if (current === lastStatus) return;
  writeFileSync(STATUS_PATH, JSON.stringify({ ...payload, updatedAt: new Date() }, null, 2) + "\n");
  lastStatus = current;
}

function resetSocketState(error) {
  socket = undefined;
  connectedApp = undefined;
  sent = undefined;
  pending = undefined;
  if (error) {
    status("waiting", { details: error.message });
  }
}

function activityResponse(message) {
  if (!pending || message.nonce !== pending.nonce) return;
  const { activity, reason, peersOnline } = pending;
  pending = undefined;
  if (message.evt === "ERROR") {
    status("discord-error", { details: message.data?.message ?? "SET_ACTIVITY rejected", peersOnline });
    return;
  }
  sent = JSON.stringify(activity);
  if (!activity) {
    status(reason === "disabled" ? "disabled" : "idle", {
      details: reason === "disabled" ? "Presence disabled" : "Discord activity cleared",
      peersOnline,
    });
    return;
  }
  status("displaying", {
    details: activity.details,
    activityState: activity.state,
    largeImageResolved: message.data?.assets?.large_image,
    smallImageResolved: message.data?.assets?.small_image,
    peersOnline,
  });
}

function updateActivity(activity, reason = "update", peersOnline = []) {
  if (socket?.destroyed || !socket) return;
  if (pending && Date.now() - pending.at > 15_000) {
    socket.destroy();
    return;
  }
  if (pending || JSON.stringify(activity) === sent) return;
  const nonce = randomUUID();
  pending = { nonce, activity, reason, peersOnline, at: Date.now() };
  socket.write(frame(1, { cmd: "SET_ACTIVITY", nonce, args: { pid: process.pid, activity } }));
}

let consecutiveErrors = 0;
let consecutiveNotRunning = 0;

async function tick() {
  try {
    const config = loadConfig();
    latestLocalConfig = config;
    syncPeerServer(config);

    if (config.enabled !== true) {
      consecutiveErrors = 0;
      consecutiveNotRunning = 0;
      updateActivity(null, "disabled", []);
      if (sent === "null" || !socket || socket.destroyed) status("disabled");
      return;
    }
    if (!/^\d{17,20}$/.test(config.applicationId)) throw new Error("Invalid Discord Application ID");
    if (connectedApp !== config.applicationId) {
      socket?.destroy();
    }

    let localRunning = isT3Running();
    if (localRunning) {
      consecutiveNotRunning = 0;
    } else {
      consecutiveNotRunning += 1;
      if (consecutiveNotRunning < 2 && latestLocalSnapshot?.t3Running) {
        localRunning = true;
      }
    }

    const localSnapshot = readLocalSnapshot(config, { forceT3Running: localRunning });
    latestLocalSnapshot = localSnapshot;

    const peerResults = await fetchPeers(config);
    const peersOnline = peerResults
      .filter((r) => r.online)
      .map((r) => r.snapshot?.host || r.peer?.name || r.peer?.url);
    const activity = buildActivityFromSnapshots(localSnapshot, peerResults, loadPeerCache(), config);

    if ((!socket || socket.destroyed) && activity) {
      sent = undefined;
      pending = undefined;
      socket = await connectDiscord(config.applicationId, activityResponse, resetSocketState);
      connectedApp = config.applicationId;
    }
    updateActivity(activity, "update", peersOnline);
    if ((!socket || socket.destroyed) && !activity) status("idle", { peersOnline });
    consecutiveErrors = 0;
  } catch (error) {
    consecutiveErrors += 1;
    const fatalConfigError = error?.message === "Invalid Discord Application ID";
    if (fatalConfigError || consecutiveErrors >= 3) {
      updateActivity(null);
    }
    if (fatalConfigError || consecutiveErrors >= 2) {
      status("waiting", { details: error.message, consecutiveErrors });
    }
  } finally {
    setTimeout(tick, INTERVAL_MS);
  }
}

function safeLockUsername() {
  let raw = process.env.USERNAME || process.env.USER || "";
  if (!raw) {
    try {
      raw = userInfo().username;
    } catch {
      raw = "default";
    }
  }
  return (raw || "default").replace(/[^a-zA-Z0-9._-]/g, "_");
}

function getLockEndpoint() {
  const safeUser = safeLockUsername();
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\t3-code-discord-presence-${safeUser}`;
  }
  return join(tmpdir(), `t3-code-discord-presence-${safeUser}.sock`);
}

function startDaemon() {
  const lockEndpoint = getLockEndpoint();
  const listen = (retried = false) => {
    const lock = createServer((client) => client.end());
    lock.on("error", (error) => {
      if (error.code !== "EADDRINUSE") throw error;
      if (process.platform === "win32" || retried) {
        process.exit(0);
      }
      const probe = createConnection(lockEndpoint);
      probe.once("connect", () => {
        probe.end();
        process.exit(0);
      });
      probe.once("error", (probeErr) => {
        if (probeErr.code === "ECONNREFUSED" || probeErr.code === "ENOENT") {
          try {
            unlinkSync(lockEndpoint);
          } catch {}
          listen(true);
        } else {
          process.exit(0);
        }
      });
    });
    lock.listen(lockEndpoint, tick);
  };
  listen(false);
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

async function runCliCheck(forceIdle) {
  const config = loadConfig();
  const localSnapshot = readLocalSnapshot(config, {
    forceIdle,
    forceT3Running: forceIdle ? true : isT3Running(),
  });
  const peerResults = forceIdle ? [] : await fetchPeers(config);
  const activity = buildActivityFromSnapshots(localSnapshot, peerResults, loadPeerCache(), config);
  console.log(JSON.stringify(activity, null, 2));
}

if (isMainEntry()) {
  process.on("uncaughtException", (error) => {
    try {
      status("crashed", { details: String(error?.stack || error).slice(0, 500) });
    } catch {}
    process.exit(1);
  });

  process.on("unhandledRejection", (reason) => {
    try {
      status("crashed", { details: String(reason?.stack || reason).slice(0, 500) });
    } catch {}
  });

  if (process.argv.includes("--check")) {
    await runCliCheck(false);
  } else if (process.argv.includes("--check-idle")) {
    await runCliCheck(true);
  } else {
    startDaemon();
  }
}
