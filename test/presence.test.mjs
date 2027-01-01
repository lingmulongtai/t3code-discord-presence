import assert from "node:assert/strict";
import test from "node:test";
import {
  buildActivityFromSnapshots,
  clampText,
  formatAction,
  formatCompactTokens,
  formatModelsLine,
  formatModelSlugFallback,
  formatProject,
  formatTokenStatsLine,
  isTailnetOrLoopback,
  resolveBrandHeader,
  resolveLargeImage,
  resolveSmallImage,
  summarizeActiveModels,
} from "../src/presence.mjs";

test("formatCompactTokens formats counts across K, M, B, and T tiers", () => {
  assert.equal(formatCompactTokens(0), "0");
  assert.equal(formatCompactTokens(-5), "0");
  assert.equal(formatCompactTokens(950), "950");
  assert.equal(formatCompactTokens(58_200), "58.2K");
  assert.equal(formatCompactTokens(420_000), "420K");
  assert.equal(formatCompactTokens(1_420_000), "1.42M");
  assert.equal(formatCompactTokens(182_000_000), "182M");
  assert.equal(formatCompactTokens(2_570_000_000), "2.57B");
  assert.equal(formatCompactTokens(36_400_000_000), "36.4B");
  assert.equal(formatCompactTokens(1_200_000_000_000), "1.20T");
});

test("formatTokenStatsLine includes explicit Tokens label and clean layout", () => {
  const line = formatTokenStatsLine({
    today: 231_000_000,
    month: 2_570_000_000,
    all: 36_400_000_000,
  });
  assert.equal(line, "Tokens: Today 231M · Month 2.57B · All 36.4B");
  assert.equal(/[\u3040-\u30ff\u4e00-\u9faf]/.test(line), false);
});

test("summarizeActiveModels and formatModelsLine group counts cleanly and truncate safely", () => {
  const catalog = {
    providers: {
      antigravity: {
        displayName: "Antigravity",
        models: new Map([
          ["gemini-pro-orchestrator-neon", { name: "Orchestrator (Neon)" }],
          ["gemini-4-neon", { name: "Gemini 4 Neon" }],
        ]),
      },
      codex: {
        displayName: "Codex",
        models: new Map([["gpt-6.2-sol", { name: "GPT-6.2-Sol" }]]),
      },
    },
  };

  const summary = summarizeActiveModels(
    [
      { provider: "antigravity", model: "gemini-pro-orchestrator-neon" },
      { provider: "antigravity", model: "gemini-4-neon" },
      { provider: "antigravity", model: "gemini-4-neon" },
      { provider: "codex", model: "gpt-6.2-sol" },
    ],
    catalog,
  );

  assert.deepEqual(summary.providerNames, ["Antigravity", "Codex"]);
  assert.equal(summary.groups.length, 3);
  assert.equal(summary.modelsLine, "Orchestrator (Neon) · Gemini 4 Neon ×2 · GPT-6.2-Sol");

  const longGroups = Array.from({ length: 8 }, (_, idx) => ({
    provider: idx % 2 === 0 ? "antigravity" : "codex",
    providerEmoji: idx % 2 === 0 ? "🌌" : "⚡",
    modelName: `Super Extended Reasoning Model ${idx + 1}`,
    count: idx + 1,
  }));
  const truncated = formatModelsLine(longGroups);
  assert.ok(truncated.length <= 128);
  assert.match(truncated, /\+\d+ more$/);
});

test("formatAction maps turn items, dynamic tools, completed tools, and run statuses cleanly", () => {
  assert.equal(formatAction(JSON.stringify({ type: "command_execution", status: "running" })), "Running command");
  assert.equal(formatAction(JSON.stringify({ type: "command_execution", status: "completed" })), "Thinking");
  assert.equal(formatAction(JSON.stringify({ type: "command_execution", status: "completed" }), "waiting"), "Waiting");
  assert.equal(formatAction(JSON.stringify({ type: "file_change" })), "Editing code");
  assert.equal(formatAction(JSON.stringify({ type: "reasoning" })), "Thinking");
  assert.equal(formatAction(JSON.stringify({ type: "assistant_message", status: "completed" })), "Writing response");
  assert.equal(formatAction(JSON.stringify({ type: "dynamic_tool", toolName: "Read" })), "Reading files");
  assert.equal(formatAction(JSON.stringify({ type: "dynamic_tool", toolName: "Edit" })), "Editing code");
  assert.equal(formatAction(JSON.stringify({ type: "dynamic_tool", toolName: "Grep" })), "Searching code");
  assert.equal(formatAction(JSON.stringify({ type: "dynamic_tool", toolName: "Bash" })), "Running command");
  assert.equal(formatAction(JSON.stringify({ type: "dynamic_tool", toolName: "Agent" })), "Running subagents");
  assert.equal(formatAction(JSON.stringify({ type: "unknown_future_item" })), "Working");
  assert.equal(formatAction(null), "Working");
  assert.equal(formatAction(null, "starting"), "Starting");
  assert.equal(formatAction(null, "waiting"), "Waiting");
});

test("formatProject respects showProject and privacy filters", () => {
  assert.equal(formatProject("DemoRepo", "main", { showProject: false, showBranch: true }), null);
  assert.equal(formatProject("No project", "main", { showProject: true, showBranch: true }), null);
  assert.equal(formatProject("scratch-2026-12-06", "main", { showProject: true, showBranch: true }), null);
  assert.equal(
    formatProject("OneDrive - Private Org", "main", {
      showProject: true,
      showBranch: true,
      hiddenProjectPatterns: ["OneDrive"],
    }),
    null,
  );
  assert.equal(
    formatProject("DemoRepo", "feat/cool-feature", {
      showProject: true,
      showBranch: true,
      hiddenProjectPatterns: ["OneDrive"],
    }),
    "DemoRepo (feat/cool-feature)",
  );
  assert.equal(
    formatProject("DemoRepo", "main", {
      showProject: true,
      showBranch: false,
      hiddenProjectPatterns: [],
    }),
    "DemoRepo",
  );
});

test("formatModelSlugFallback formats common provider slugs cleanly", () => {
  assert.equal(formatModelSlugFallback("gpt-6.2-sol"), "GPT-6.2 Sol");
  assert.equal(formatModelSlugFallback("claude-opus-5-5"), "Claude Opus 5.5");
  assert.equal(formatModelSlugFallback("gemini-4-neon"), "Gemini 4 Neon");
  assert.equal(formatModelSlugFallback(""), "Unknown Model");
});

test("clampText normalizes whitespace, drops <2 char values, and truncates with ellipsis", () => {
  assert.equal(clampText(""), undefined);
  assert.equal(clampText("x"), undefined);
  assert.equal(clampText("  hello   world  "), "hello world");
  const clipped = clampText("a".repeat(20), 10);
  assert.equal(clipped, "aaaaaaaaa…");
  assert.equal(clipped.length, 10);
});

test("resolveLargeImage and resolveSmallImage handle themes, overrides, and model fallbacks", () => {
  assert.match(resolveLargeImage({ iconTheme: "nightly" }), /nightly-web-icon-512x512\.png$/);
  assert.match(resolveLargeImage({ iconTheme: "black" }), /t3-black-web-icon-512x512\.png$/);
  assert.match(resolveLargeImage({ iconTheme: "blueprint" }), /blueprint-web-icon-512x512\.png$/);
  assert.equal(
    resolveLargeImage({ iconTheme: "nightly", largeImageUrl: "https://example.com/custom.png" }),
    "https://example.com/custom.png",
  );

  assert.match(resolveSmallImage("antigravity", "gemini-4-neon", {}), /antigravity-color\.png$/);
  assert.match(resolveSmallImage("codex", "gpt-6.2-sol", {}), /codex-color\.png$/);
  assert.match(resolveSmallImage("claudeAgent", "claude-opus-5-5", {}), /claude-color\.png$/);
  assert.match(resolveSmallImage("custom", "gpt-6.2-sol", {}), /openai\.png$/);
  assert.match(resolveSmallImage("custom", "claude-sonnet-5-5", {}), /claude-color\.png$/);
  assert.match(resolveSmallImage("custom", "gemini-4-argon", {}), /gemini-color\.png$/);
  assert.equal(
    resolveSmallImage("codex", "gpt-6.2-sol", { providerIcons: { codex: "https://example.com/codex.png" } }),
    "https://example.com/codex.png",
  );
});

test("isTailnetOrLoopback allows loopback and Tailscale CGNAT/IPv6 ranges only", () => {
  assert.equal(isTailnetOrLoopback("127.0.0.1"), true);
  assert.equal(isTailnetOrLoopback("::1"), true);
  assert.equal(isTailnetOrLoopback("::ffff:127.0.0.1"), true);
  assert.equal(isTailnetOrLoopback("100.65.77.80"), true);
  assert.equal(isTailnetOrLoopback("::ffff:100.68.125.9"), true);
  assert.equal(isTailnetOrLoopback("fd7a:115c:a1e0::1"), true);

  assert.equal(isTailnetOrLoopback("192.168.1.5"), false);
  assert.equal(isTailnetOrLoopback("8.8.8.8"), false);
  assert.equal(isTailnetOrLoopback("100.63.255.255"), false);
  assert.equal(isTailnetOrLoopback("100.128.0.1"), false);
  assert.equal(isTailnetOrLoopback(""), false);
});

test("buildActivityFromSnapshots merges remote active runs, keeps earliest timer, and preserves tokens", () => {
  const baseConfig = {
    iconTheme: "nightly",
    showAllActiveModels: true,
    showTokenStats: true,
    showAction: true,
    showContextUsage: true,
    showParallelCount: true,
    showIdle: true,
    idleTimeoutMinutes: 30,
    showButtons: true,
    buttons: [{ label: "T3 Code", url: "https://t3.codes" }],
  };

  const localIdle = {
    version: 1,
    host: "PC",
    t3Running: true,
    t3Version: "v0.1.19 Nightly",
    activeRuns: [],
    subagentCount: 0,
    runsToday: 4,
    threadsToday: 2,
    lastCompleted: {
      provider: "codex",
      providerDisplayName: "Codex",
      modelSlug: "gpt-6.2-sol",
      modelName: "GPT-6.2-Sol",
      completedAtMs: Date.now() - 60_000,
    },
    tokenStats: { todayKey: "2026-12-06", monthKey: "2026-12", today: 100_000_000, month: 1_000_000_000, all: 10_000_000_000 },
  };

  const remoteActive = {
    version: 1,
    host: "Mac",
    t3Running: true,
    t3Version: "v0.1.19 Nightly",
    activeRuns: [
      {
        provider: "claudeAgent",
        providerDisplayName: "Claude",
        providerVersion: "2.1.358",
        providerEmoji: "✴️",
        modelSlug: "claude-opus-5-5",
        modelName: "Claude Opus 5.5",
        effort: "High",
        fastMode: false,
        ultracode: false,
        interactionMode: "default",
        startedAtMs: 1_796_494_000_000,
        action: "Editing code",
        contextPct: 22,
      },
    ],
    subagentCount: 1,
    runsToday: 3,
    threadsToday: 1,
    lastCompleted: null,
    tokenStats: { todayKey: "2026-12-06", monthKey: "2026-12", today: 50_000_000, month: 500_000_000, all: 2_000_000_000 },
  };

  // 1. Local idle + remote active => shows remote model, Mac, and summed tokens
  const onlyRemoteActive = buildActivityFromSnapshots(
    localIdle,
    [{ peer: { name: "Mac", includeTokenStats: true }, online: true, snapshot: remoteActive }],
    {},
    baseConfig,
  );
  assert.equal(onlyRemoteActive.details, "Claude Opus 5.5 · High · Editing code");
  assert.equal(onlyRemoteActive.state, "Tokens: Today 150M · Month 1.50B · All 12.0B");
  assert.equal(onlyRemoteActive.assets.large_text, "T3 Code v0.1.19 Nightly · Editing code · 1 active (+1 sub) · Mac");
  assert.equal(onlyRemoteActive.assets.small_text, "Claude v2.1.358 · Claude Opus 5.5 (High) · 22% context");

  // 2. Both local (newer small run) & remote (older long-running) active => earliest timer stays locked
  const localActive = {
    ...localIdle,
    activeRuns: [
      {
        provider: "antigravity",
        providerDisplayName: "Antigravity",
        providerVersion: "1.6.7",
        providerEmoji: "🌌",
        modelSlug: "gemini-4-neon",
        modelName: "Gemini 4 Neon",
        effort: "Extra High",
        fastMode: false,
        ultracode: false,
        interactionMode: "default",
        startedAtMs: 1_796_494_500_000,
        action: "Running command",
        contextPct: 18,
      },
    ],
  };
  const bothActive = buildActivityFromSnapshots(
    localActive,
    [{ peer: { name: "Mac", includeTokenStats: true }, online: true, snapshot: remoteActive }],
    {},
    baseConfig,
  );
  assert.equal(bothActive.details, "Gemini 4 Neon · Claude Opus 5.5");
  assert.equal(bothActive.state, "Tokens: Today 150M · Month 1.50B · All 12.0B");
  assert.equal(bothActive.timestamps.start, Math.floor(1_796_494_000_000 / 1_000));
  assert.match(bothActive.assets.large_text, /2 hosts/);

  // 3. Remote offline => excludes remote activeRuns, keeps cached all/month tokens, ignores stale todayKey
  const withOfflineCache = buildActivityFromSnapshots(
    localIdle,
    [{ peer: { name: "Mac", includeTokenStats: true }, online: false, snapshot: null }],
    {
      Mac: {
        todayKey: "2026-12-05",
        monthKey: "2026-12",
        today: 99_000_000,
        month: 500_000_000,
        all: 2_000_000_000,
      },
    },
    baseConfig,
  );
  assert.equal(withOfflineCache.details, "Standby · Last: GPT-6.2-Sol");
  assert.equal(withOfflineCache.state, "Tokens: Today 100M · Month 1.50B · All 12.0B");

  // 4. Both machines closed => returns null
  const bothClosed = buildActivityFromSnapshots(
    { ...localIdle, t3Running: false },
    [{ peer: { name: "Mac", includeTokenStats: true }, online: true, snapshot: { ...remoteActive, t3Running: false, activeRuns: [] } }],
    {},
    baseConfig,
  );
  assert.equal(bothClosed, null);
});

test("background subagents and awaited tasks stay active instead of flipping to idle", () => {
  const cfg = {
    brandName: "trine",
    showAllActiveModels: true,
    showTokenStats: true,
    showAction: true,
    showParallelCount: true,
    showIdle: true,
  };

  const baseSnap = {
    version: 1,
    host: "Mac",
    t3Running: true,
    t3Version: "v0.1.19 Nightly",
    subagentCount: 0,
    runsToday: 12,
    threadsToday: 4,
    lastCompleted: {
      provider: "antigravity",
      providerDisplayName: "Antigravity",
      modelSlug: "gemini-4-neon",
      modelName: "Gemini Neon",
      completedAtMs: Date.now() - 5_000,
    },
    tokenStats: { todayKey: "2027-01-02", monthKey: "2027-01", today: 100_000_000, month: 500_000_000, all: 2_000_000_000 },
  };

  // 1. Primary run active alongside a background command task => primary is featured, bg shown in tooltip without inflating count
  const withPrimaryAndBg = buildActivityFromSnapshots(
    {
      ...baseSnap,
      activeRuns: [
        {
          provider: "antigravity",
          providerDisplayName: "Antigravity",
          modelSlug: "gemini-4-neon",
          modelName: "Gemini Neon",
          effort: "Extra High",
          startedAtMs: 1_798_846_900_000,
          action: "Editing code",
          contextPct: 14,
        },
        {
          provider: "antigravity",
          providerDisplayName: "Antigravity",
          modelSlug: "gemini-4-neon",
          modelName: "Gemini Neon",
          isBackground: true,
          runStatus: "background",
          startedAtMs: 1_798_846_000_000,
          action: "Background task",
        },
      ],
    },
    [],
    {},
    cfg,
  );
  assert.equal(withPrimaryAndBg.details, "Gemini Neon · Extra High · Editing code");
  assert.equal(withPrimaryAndBg.assets.large_text, "trine · Editing code · 1 active (+1 bg)");
  assert.equal(withPrimaryAndBg.timestamps.start, Math.floor(1_798_846_900_000 / 1_000));

  // 2. Small primary thread finishes, leaving only background task => stays active (not Standby)
  const bgOnly = buildActivityFromSnapshots(
    {
      ...baseSnap,
      activeRuns: [
        {
          provider: "antigravity",
          providerDisplayName: "Antigravity",
          modelSlug: "gemini-4-neon",
          modelName: "Gemini Neon",
          isBackground: true,
          runStatus: "background",
          startedAtMs: 1_798_846_000_000,
          action: "Background task",
        },
      ],
    },
    [],
    {},
    cfg,
  );
  assert.equal(bgOnly.details, "Gemini Neon · Background task");
  assert.equal(bgOnly.assets.large_text, "trine · Background task · 12 runs today");

  // 3. Parent turn finished while 2 native subagents still run => stays active showing subagent models
  const nativeSubsOnly = buildActivityFromSnapshots(
    {
      ...baseSnap,
      activeRuns: [
        {
          provider: "antigravity",
          providerDisplayName: "Antigravity",
          modelSlug: "gemini-4-carbon",
          modelName: "Gemini Carbon",
          isSubagent: true,
          startedAtMs: 1_798_846_200_000,
          action: "Running subagents",
        },
        {
          provider: "antigravity",
          providerDisplayName: "Antigravity",
          modelSlug: "gemini-4-carbon",
          modelName: "Gemini Carbon",
          isSubagent: true,
          startedAtMs: 1_798_846_500_000,
          action: "Running subagents",
        },
      ],
    },
    [],
    {},
    cfg,
  );
  assert.equal(nativeSubsOnly.details, "Gemini Carbon ×2 · Running subagents");
  assert.equal(nativeSubsOnly.timestamps.start, Math.floor(1_798_846_200_000 / 1_000));

  // 4. Remote subagent deduplicated when online peer already reports active runs
  const dedupedRemoteSub = buildActivityFromSnapshots(
    {
      ...baseSnap,
      activeRuns: [
        {
          provider: "antigravity",
          providerDisplayName: "Antigravity",
          modelSlug: "gemini-4-neon",
          modelName: "Gemini Neon",
          isSubagent: true,
          isRemoteSubagent: true,
          startedAtMs: 1_798_846_200_000,
          action: "Running subagents",
        },
      ],
    },
    [
      {
        peer: { name: "PC", includeTokenStats: false },
        online: true,
        snapshot: {
          version: 1,
          host: "PC",
          t3Running: true,
          t3Version: "v0.1.19 Nightly",
          activeRuns: [
            {
              provider: "antigravity",
              providerDisplayName: "Antigravity",
              modelSlug: "gemini-4-neon",
              modelName: "Gemini Neon",
              startedAtMs: 1_798_846_250_000,
              action: "Editing code",
            },
          ],
          subagentCount: 0,
          runsToday: 1,
          threadsToday: 1,
          tokenStats: { todayKey: "2027-01-02", monthKey: "2027-01", today: 0, month: 0, all: 0 },
        },
      },
    ],
    {},
    cfg,
  );
  assert.equal(dedupedRemoteSub.details, "Gemini Neon · Editing code");
});

test("resolveBrandHeader and buildActivityFromSnapshots support custom branding in large_text", () => {
  assert.equal(resolveBrandHeader({}, "v0.1.19 Nightly"), "T3 Code v0.1.19 Nightly");
  assert.equal(resolveBrandHeader({ showVersion: false }, "v0.1.19 Nightly"), "T3 Code");
  assert.equal(resolveBrandHeader({ brandName: "MyApp" }, "v0.1.19 Nightly"), "MyApp");
  assert.equal(
    resolveBrandHeader({ brandName: "MyApp", showVersion: true }, "v0.1.19 Nightly"),
    "MyApp v0.1.19 Nightly",
  );
  assert.equal(resolveBrandHeader({ brandName: "   " }, "v0.1.19 Nightly"), "T3 Code v0.1.19 Nightly");

  const customConfig = {
    brandName: "MyApp",
    largeImageUrl: "https://example.com/myapp.png",
    showAllActiveModels: true,
    showTokenStats: true,
    showAction: true,
    showContextUsage: true,
    showParallelCount: true,
    showIdle: true,
    idleTimeoutMinutes: 30,
    showButtons: true,
    buttons: [{ label: "MyApp", url: "https://example.com" }],
  };

  const idleSnapshot = {
    version: 1,
    host: "Mac",
    t3Running: true,
    t3Version: "v0.1.19 Nightly",
    activeRuns: [],
    subagentCount: 0,
    runsToday: 5,
    threadsToday: 2,
    lastCompleted: null,
    tokenStats: { todayKey: "2027-01-02", monthKey: "2027-01", today: 1_000_000, month: 5_000_000, all: 10_000_000 },
  };
  const idleActivity = buildActivityFromSnapshots(idleSnapshot, [], {}, customConfig);
  assert.equal(idleActivity.assets.large_image, "https://example.com/myapp.png");
  assert.equal(idleActivity.assets.large_text, "MyApp · Standby · 5 runs today");

  const activeSnapshot = {
    ...idleSnapshot,
    activeRuns: [
      {
        provider: "antigravity",
        providerDisplayName: "Antigravity",
        providerVersion: "1.6.7",
        providerEmoji: "🌌",
        modelSlug: "gemini-4-neon",
        modelName: "Gemini Neon",
        effort: "High",
        fastMode: false,
        ultracode: false,
        interactionMode: "default",
        startedAtMs: 1_796_494_100_000,
        action: "Editing code",
        contextPct: 12,
      },
    ],
  };
  const activeActivity = buildActivityFromSnapshots(activeSnapshot, [], {}, customConfig);
  assert.equal(activeActivity.assets.large_image, "https://example.com/myapp.png");
  assert.equal(activeActivity.assets.large_text, "MyApp · Editing code · 5 runs today");
});
