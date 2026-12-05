import assert from "node:assert/strict";
import test from "node:test";
import {
  clampText,
  formatAction,
  formatCompactTokens,
  formatModelsLine,
  formatModelSlugFallback,
  formatProject,
  formatTokenStatsLine,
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

test("formatTokenStatsLine formats Today / Month / All-Time line in English", () => {
  const line = formatTokenStatsLine({
    today: 231_000_000,
    month: 2_570_000_000,
    all: 36_400_000_000,
  });
  assert.equal(line, "🔥 Today 231M · 📆 Month 2.57B · ✨ All 36.4B");
  assert.equal(/[\u3040-\u30ff\u4e00-\u9faf]/.test(line), false);
});

test("summarizeActiveModels and formatModelsLine deduplicate provider emojis and truncate safely", () => {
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
  assert.equal(summary.modelsLine, "🌌 Orchestrator (Neon) · Gemini 4 Neon ×2 · ⚡ GPT-6.2-Sol");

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

test("formatAction maps turn items and dynamic tools to concise English labels", () => {
  assert.equal(formatAction(JSON.stringify({ type: "command_execution" })), "💻 Running command");
  assert.equal(formatAction(JSON.stringify({ type: "file_change" })), "✏️ Editing code");
  assert.equal(formatAction(JSON.stringify({ type: "reasoning" })), "🧠 Thinking");
  assert.equal(formatAction(JSON.stringify({ type: "assistant_message" })), "✍️ Writing response");
  assert.equal(formatAction(JSON.stringify({ type: "dynamic_tool", toolName: "Read" })), "📖 Reading files");
  assert.equal(formatAction(JSON.stringify({ type: "dynamic_tool", toolName: "Edit" })), "✏️ Editing code");
  assert.equal(formatAction(JSON.stringify({ type: "dynamic_tool", toolName: "Grep" })), "🔍 Searching code");
  assert.equal(formatAction(JSON.stringify({ type: "dynamic_tool", toolName: "Bash" })), "💻 Running command");
  assert.equal(formatAction(JSON.stringify({ type: "dynamic_tool", toolName: "Agent" })), "🤖 Running subagents");
  assert.equal(formatAction(JSON.stringify({ type: "unknown_future_item" })), "⚙️ Working");
  assert.equal(formatAction(null), "⚙️ Working");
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
    "📁 DemoRepo (feat/cool-feature)",
  );
  assert.equal(
    formatProject("DemoRepo", "main", {
      showProject: true,
      showBranch: false,
      hiddenProjectPatterns: [],
    }),
    "📁 DemoRepo",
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
