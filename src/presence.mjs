#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createConnection, createServer } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const INTERVAL_MS = 5_000;
const CATALOG_TTL_MS = 60_000;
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

const CONFIG_PATH =
  process.env.T3_PRESENCE_CONFIG ||
  (existsSync(SIBLING_CONFIG)
    ? SIBLING_CONFIG
    : existsSync(PARENT_CONFIG)
      ? PARENT_CONFIG
      : SIBLING_CONFIG);

const STATUS_PATH =
  process.env.T3_PRESENCE_STATUS ||
  (existsSync(PARENT_CONFIG) && !existsSync(SIBLING_CONFIG) ? PARENT_STATUS : SIBLING_STATUS);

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
    { label: "🌌 T3 Code", url: "https://t3.codes" },
    { label: "⚡ GitHub", url: "https://github.com/pingdotgg/t3code" },
  ],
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
  const providerMeta = catalog.providers[providerId];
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
          if (opt.id === "thought_level" || opt.id === "reasoningEffort" || opt.id === "effort") {
            const val = String(opt.value ?? "").trim();
            if (val) {
              effort =
                modelMeta?.optionLabels?.[opt.id]?.[val] ??
                EFFORT_LABELS[val.toLowerCase()] ??
                capitalize(val);
            }
          } else if (opt.id === "fastMode" && opt.value === true) {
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

export function formatAction(latestItemRaw) {
  if (typeof latestItemRaw !== "string" || !latestItemRaw) return "⚙️ Working";
  let item;
  try {
    item = JSON.parse(latestItemRaw);
  } catch {
    return "⚙️ Working";
  }

  switch (item.type) {
    case "command_execution":
      return "💻 Running command";
    case "file_change":
      return "✏️ Editing code";
    case "file_search":
      return "🔍 Searching files";
    case "web_search":
      return "🌐 Web search";
    case "reasoning":
      return "🧠 Thinking";
    case "assistant_message":
      return "✍️ Writing response";
    case "subagent":
      return "🤖 Running subagents";
    case "todo_list":
      return "📋 Planning";
    case "compaction":
      return "🗜️ Compacting context";
    case "user_input_request":
    case "secret_request":
      return "💬 Awaiting input";
    case "dynamic_tool": {
      const tool = String(item.toolName ?? "").toLowerCase();
      if (/read|view|list_dir|cat/.test(tool)) return "📖 Reading files";
      if (/edit|write|patch|replace/.test(tool)) return "✏️ Editing code";
      if (/grep|find|search|glob/.test(tool)) return "🔍 Searching code";
      if (/web|fetch|browser|preview/.test(tool)) return "🌐 Browsing web";
      if (/bash|shell|exec|command|terminal/.test(tool)) return "💻 Running command";
      if (/subagent|delegate|agent|swarm|workflow/.test(tool)) return "🤖 Running subagents";
      return "🔧 Running tool";
    }
    default:
      return "⚙️ Working";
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

  return branchClean ? `📁 ${clean} (${branchClean})` : `📁 ${clean}`;
}

function shortTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function formatContext(ctxRaw) {
  if (typeof ctxRaw !== "string" || !ctxRaw) return null;
  try {
    const parsed = JSON.parse(ctxRaw);
    const used = Number(parsed?.usedTokens);
    const max = Number(parsed?.maxTokens);
    if (!Number.isFinite(used) || !Number.isFinite(max) || max <= 0) return null;
    const pct = Math.min(100, Math.max(0, Math.round((used / max) * 100)));
    return {
      pct,
      shortBadge: `📊 ${pct}%`,
      fullBadge: `📊 ${shortTokens(used)}/${shortTokens(max)} (${pct}%)`,
    };
  } catch {
    return null;
  }
}

function resolveButtons(config) {
  if (config.showButtons === false) return undefined;
  if (!Array.isArray(config.buttons)) return undefined;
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
  const todayKey = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const monthPrefix = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-`;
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

  return {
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
  return `🔥 Today ${formatCompactTokens(stats.today)} · 📆 Month ${formatCompactTokens(stats.month)} · ✨ All ${formatCompactTokens(stats.all)}`;
}

export function formatModelsLine(groups) {
  if (groups.length === 0) return "";
  const render = (slice, remaining) => {
    const parts = [];
    let prevProvider = null;
    for (const g of slice) {
      const prefix = g.provider !== prevProvider ? `${g.providerEmoji} ` : "";
      const suffix = g.count > 1 ? ` ×${g.count}` : "";
      parts.push(`${prefix}${g.modelName}${suffix}`);
      prevProvider = g.provider;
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
    if (typeof run.model !== "string" || !run.model.trim()) continue;
    const info = resolveModelInfo(run.provider, run.model, run.model_options, catalog);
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

function buildIdleActivity(latestCompleted, todayStats, tokenStats, catalog, config) {
  if (config.showIdle === false) return null;

  const completedMs = latestCompleted?.completed_at ? Date.parse(latestCompleted.completed_at) : NaN;
  if (
    Number.isFinite(completedMs) &&
    typeof config.idleTimeoutMinutes === "number" &&
    config.idleTimeoutMinutes > 0 &&
    Date.now() - completedMs > config.idleTimeoutMinutes * 60_000
  ) {
    return null;
  }

  const idleStartMs = Number.isFinite(completedMs) ? completedMs : idleFallbackStartMs;
  const lastInfo = latestCompleted?.model
    ? resolveModelInfo(latestCompleted.provider, latestCompleted.model, latestCompleted.model_options, catalog)
    : null;
  const projectLabel = latestCompleted
    ? formatProject(latestCompleted.project_title, latestCompleted.branch, config)
    : null;

  const details = clampText(
    lastInfo ? `🌙 Standby · Last: ${lastInfo.modelName}` : "🌙 Standby · Ready to build",
  );
  const runsToday = Number(todayStats?.runs_today ?? 0);
  const threadsToday = Number(todayStats?.threads_today ?? 0);
  const stateParts = [];
  if (projectLabel) stateParts.push(projectLabel);
  if (config.showTokenStats !== false && tokenStats?.all > 0) {
    stateParts.push(formatTokenStatsLine(tokenStats));
  } else {
    stateParts.push(`🔥 ${runsToday} runs · ${threadsToday} threads today`);
  }
  const state = clampText(stateParts.join(" · "));

  const largeText = clampText(`🌌 T3 Code ${catalog.t3Version} · Standby · 🔥 ${runsToday} runs today`);
  const assets = {
    large_image: resolveLargeImage(config),
    ...(largeText ? { large_text: largeText } : {}),
  };

  if (lastInfo) {
    assets.small_image = resolveSmallImage(latestCompleted.provider, latestCompleted.model, config);
    const smallText = clampText(`💤 Idle · Last: ${lastInfo.providerDisplayName}`);
    if (smallText) assets.small_text = smallText;
  }

  const buttons = resolveButtons(config);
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

export function readActivity(config = loadConfig(), options = {}) {
  const catalog = getCatalog();
  const db = new DatabaseSync(DATABASE_PATH, { readOnly: true, timeout: 2_000 });
  try {
    const activeRuns = options.forceIdle
      ? []
      : db
          .prepare(`
            SELECT
              run.run_id,
              run.thread_id,
              run.provider,
              COALESCE(
                NULLIF(json_extract(turn.payload_json, '$.model'), ''),
                json_extract(run.payload_json, '$.modelSelection.model')
              ) AS model,
              json_extract(run.payload_json, '$.modelSelection.options') AS model_options,
              json_extract(run.payload_json, '$.startedAt') AS started_at,
              run.requested_at,
              thread.title AS thread_title,
              thread.runtime_mode,
              thread.interaction_mode,
              json_extract(thread.payload_json, '$.branch') AS branch,
              proj.title AS project_title,
              json_extract(pt.payload_json, '$.contextUsage') AS context_usage
            FROM orchestration_v2_projection_runs run
            LEFT JOIN orchestration_v2_projection_threads thread ON thread.thread_id = run.thread_id
            LEFT JOIN projection_projects proj ON proj.project_id = thread.project_id
            LEFT JOIN orchestration_v2_projection_run_attempts attempt
              ON attempt.attempt_id = json_extract(run.payload_json, '$.activeAttemptId')
            LEFT JOIN orchestration_v2_projection_provider_turns turn
              ON turn.provider_turn_id = attempt.provider_turn_id AND turn.status = 'running'
            LEFT JOIN orchestration_v2_projection_provider_threads pt
              ON pt.provider_thread_id = attempt.provider_thread_id
            LEFT JOIN orchestration_v2_projection_provider_sessions session
              ON session.provider_session_id = pt.provider_session_id
            WHERE run.status = 'running'
              AND run.completed_at IS NULL
              AND (session.status IS NULL OR session.status != 'stopped')
            ORDER BY started_at DESC, run.requested_at DESC
          `)
          .all();

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayStats = db
      .prepare(`
        SELECT COUNT(*) AS runs_today, COUNT(DISTINCT thread_id) AS threads_today
        FROM orchestration_v2_projection_runs
        WHERE requested_at >= ?
      `)
      .get(todayStart.toISOString());

    const tokenStats = config.showTokenStats !== false ? getTokenUsageStats(db) : { today: 0, month: 0, all: 0 };

    if (activeRuns.length === 0) {
      const latestCompleted = db
        .prepare(`
          SELECT
            run.provider,
            json_extract(run.payload_json, '$.modelSelection.model') AS model,
            json_extract(run.payload_json, '$.modelSelection.options') AS model_options,
            run.completed_at,
            thread.title AS thread_title,
            json_extract(thread.payload_json, '$.branch') AS branch,
            proj.title AS project_title
          FROM orchestration_v2_projection_runs run
          LEFT JOIN orchestration_v2_projection_threads thread ON thread.thread_id = run.thread_id
          LEFT JOIN projection_projects proj ON proj.project_id = thread.project_id
          WHERE run.completed_at IS NOT NULL
          ORDER BY run.completed_at DESC
          LIMIT 1
        `)
        .get();
      return buildIdleActivity(latestCompleted, todayStats, tokenStats, catalog, config);
    }

    idleFallbackStartMs = Date.now();

    const active = activeRuns.find((r) => typeof r.model === "string" && r.model.trim()) ?? activeRuns[0];
    if (!active || typeof active.model !== "string" || !active.model.trim()) {
      return null;
    }

    const latestItemRow = db
      .prepare(`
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
      .get(active.thread_id, active.run_id);

    const subagentRow = db
      .prepare("SELECT COUNT(*) AS n FROM orchestration_v2_projection_subagents WHERE status = 'running'")
      .get();
    const subagentCount = Number(subagentRow?.n ?? 0);

    const info = resolveModelInfo(active.provider, active.model, active.model_options, catalog);
    const modelSummary = summarizeActiveModels(activeRuns, catalog);
    const ctx = config.showContextUsage ? formatContext(active.context_usage) : null;
    const projectLabel = formatProject(active.project_title, active.branch, config);
    const runsToday = Number(todayStats?.runs_today ?? 0);
    const actionLabel = config.showAction ? formatAction(latestItemRow?.latest_item) : null;

    let details;
    if (config.showAllActiveModels !== false && modelSummary.groups.length > 1 && modelSummary.modelsLine) {
      details = clampText(modelSummary.modelsLine);
    } else {
      const countSuffix = modelSummary.groups[0]?.count > 1 ? ` ×${modelSummary.groups[0].count}` : "";
      const detailParts = [`${info.providerEmoji} ${info.modelName}${countSuffix}`];
      if (info.effort) {
        detailParts.push(info.fastMode ? `${info.effort} ⚡Fast` : info.effort);
      } else if (info.fastMode) {
        detailParts.push("⚡Fast");
      }
      if (info.ultracode && !/ultracode/i.test(info.effort ?? "")) {
        detailParts.push("Ultracode");
      }
      if (active.interaction_mode === "plan") {
        detailParts.push("📐 Plan");
      }
      if (actionLabel) {
        detailParts.push(actionLabel);
      }
      details = clampText(detailParts.join(" · "));
    }

    const parallelBadge =
      config.showParallelCount && (activeRuns.length > 1 || subagentCount > 0)
        ? `🤖 ${activeRuns.length} active${subagentCount > 0 ? ` (+${subagentCount} sub)` : ""}`
        : null;

    const stateParts = [];
    if (projectLabel) {
      stateParts.push(projectLabel);
    }
    if (config.showTokenStats !== false && tokenStats.all > 0) {
      stateParts.push(formatTokenStatsLine(tokenStats));
    } else {
      if (actionLabel) stateParts.push(actionLabel);
      if (parallelBadge) stateParts.push(parallelBadge);
      stateParts.push(`🔥 ${runsToday} runs today`);
    }
    const state = clampText(stateParts.join(" · "));

    const largeTextParts = [`🌌 T3 Code ${catalog.t3Version}`];
    if (actionLabel) largeTextParts.push(actionLabel);
    if (parallelBadge) {
      largeTextParts.push(parallelBadge);
    } else {
      largeTextParts.push(`🔥 ${runsToday} runs today`);
    }
    const largeText = clampText(largeTextParts.join(" · "));

    let smallText;
    if (modelSummary.providerNames.length > 1) {
      const smallParts = [
        `✨ ${modelSummary.providerNames.join(" + ")}`,
        `${modelSummary.groups.length} models`,
      ];
      if (ctx) smallParts.push(`${ctx.shortBadge} ctx`);
      smallText = clampText(smallParts.join(" · "));
    } else {
      const smallParts = [
        `✨ ${info.providerDisplayName}${info.providerVersion ? ` v${info.providerVersion}` : ""}`,
        `${info.modelName}${info.effort ? ` [${info.effort}]` : ""}`,
      ];
      if (ctx) smallParts.push(`${ctx.shortBadge} ctx`);
      smallText = clampText(smallParts.join(" · "));
    }

    const startedMs = Date.parse(active.started_at || active.requested_at);
    const buttons = resolveButtons(config);

    return {
      type: 0,
      ...(details ? { details } : {}),
      ...(state ? { state } : {}),
      ...(Number.isFinite(startedMs) ? { timestamps: { start: Math.floor(startedMs / 1_000) } } : {}),
      assets: {
        large_image: resolveLargeImage(config),
        ...(largeText ? { large_text: largeText } : {}),
        small_image: resolveSmallImage(active.provider, active.model, config),
        ...(smallText ? { small_text: smallText } : {}),
      },
      ...(buttons ? { buttons } : {}),
      instance: false,
    };
  } finally {
    db.close();
  }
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
  const payload = { state, ...normalized, pid: process.pid };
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
  const { activity, reason } = pending;
  pending = undefined;
  if (message.evt === "ERROR") {
    status("discord-error", { details: message.data?.message ?? "SET_ACTIVITY rejected" });
    return;
  }
  sent = JSON.stringify(activity);
  if (!activity) {
    status(reason === "disabled" ? "disabled" : "idle", {
      details: reason === "disabled" ? "Presence disabled" : "Discord activity cleared",
    });
    return;
  }
  status("displaying", {
    details: activity.details,
    activityState: activity.state,
    largeImageResolved: message.data?.assets?.large_image,
    smallImageResolved: message.data?.assets?.small_image,
  });
}

function updateActivity(activity, reason = "update") {
  if (socket?.destroyed || !socket) return;
  if (pending && Date.now() - pending.at > 15_000) {
    socket.destroy();
    return;
  }
  if (pending || JSON.stringify(activity) === sent) return;
  const nonce = randomUUID();
  pending = { nonce, activity, reason, at: Date.now() };
  socket.write(frame(1, { cmd: "SET_ACTIVITY", nonce, args: { pid: process.pid, activity } }));
}

let consecutiveErrors = 0;
let consecutiveNotRunning = 0;

async function tick() {
  try {
    const config = loadConfig();
    if (config.enabled !== true) {
      consecutiveErrors = 0;
      consecutiveNotRunning = 0;
      updateActivity(null, "disabled");
      if (sent === "null" || !socket || socket.destroyed) status("disabled");
      return;
    }
    if (!/^\d{17,20}$/.test(config.applicationId)) throw new Error("Invalid Discord Application ID");
    if (connectedApp !== config.applicationId) {
      socket?.destroy();
    }

    let activity;
    if (isT3Running()) {
      consecutiveNotRunning = 0;
      activity = readActivity(config);
    } else {
      consecutiveNotRunning += 1;
      if (consecutiveNotRunning < 2) {
        consecutiveErrors = 0;
        return;
      }
      activity = null;
    }

    if ((!socket || socket.destroyed) && activity) {
      sent = undefined;
      pending = undefined;
      socket = await connectDiscord(config.applicationId, activityResponse, resetSocketState);
      connectedApp = config.applicationId;
    }
    updateActivity(activity);
    if ((!socket || socket.destroyed) && !activity) status("idle");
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
    console.log(JSON.stringify(readActivity(loadConfig()), null, 2));
  } else if (process.argv.includes("--check-idle")) {
    console.log(JSON.stringify(readActivity(loadConfig(), { forceIdle: true }), null, 2));
  } else {
    startDaemon();
  }
}
