import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import {
  buildDraftApplyPayload,
  buildRoleDraftFromRow,
  buildSettingsSubPath,
  decomposeQuotaPolicy,
  describeQuotaPolicy,
  editRoleDraft,
  parseFactorySubPath,
  safeReasoningForModel,
  terminalCommandForReset,
} from "./settings-page-helpers";
import type { SettingsNowDto, SettingsPresetPreviewDto, SettingsSnapshotDto } from "./settings-rpc";

function assertJsonValue(value: unknown, path = "$input"): void {
  if (value === null || typeof value === "boolean" || typeof value === "string") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`rpc input at ${path} is not a JSON value`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertJsonValue(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new Error(`rpc input at ${path} is not a JSON value`);
    }
    for (const key of Object.keys(value as Record<string, unknown>)) {
      assertJsonValue((value as Record<string, unknown>)[key], `${path}.${key}`);
    }
    return;
  }
  throw new Error(`rpc input at ${path} is not a JSON value`);
}

const rpcCallMock = vi.fn();
const rpcClient = {
  call: (name: string, payload?: unknown) => {
    if (payload !== undefined) assertJsonValue(payload, "$input");
    return rpcCallMock(name, payload);
  },
};
const realtimeListeners = new Map<string, Array<(payload?: unknown) => void>>();

vi.mock("@get-bb/plugin-sdk/app", () => ({
  Markdown: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  definePluginApp: (fn: unknown) => fn,
  experimental_ProviderIcon: () => null,
  experimental_ThreadStatusGlyph: () => null,
  experimental_useProviders: () => [],
  experimental_useSidebarThreads: () => [],
  useBbNavigate: () => ({ toPluginPanel: vi.fn(), toThread: vi.fn() }),
  useRpc: () => rpcClient,
  useRealtime: (event: string, cb: (payload?: unknown) => void) => {
    const list = realtimeListeners.get(event) ?? [];
    list.push(cb);
    realtimeListeners.set(event, list);
  },
}));

vi.mock("@/components/ui/icon", () => ({
  Icon: ({ name }: { name: string }) => <span data-testid={`icon-${name}`} aria-hidden="true" />,
}));

import { SettingsPage } from "./SettingsPage";
import { CreateFactory } from "./app";

const SECRET_SENTINEL = "sk-secret-do-not-render-99999";

function makeSnapshot(overrides: Partial<SettingsSnapshotDto> = {}): SettingsSnapshotDto {
  const scope = overrides.scope ?? { kind: "defaults" as const };
  const isProject = scope.kind === "project";
  const baseRows: SettingsSnapshotDto["rows"] = [
    { key: "quotaPolicy", section: "quota", label: "When a provider runs low", explanation: "Controls fallback.", effective: "balanced", default: "balanced", source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP"] },
    { key: "machinePool", section: "machines", label: "Machines for new worktrees", explanation: "Machines allowed.", effective: isProject ? ["h1", "h2"] : ["h1"], default: ["h1"], source: isProject ? "project" : "default", allowedActions: isProject ? ["edit", "reset"] : ["edit"], warning: null, affectedProjects: ["DOCS"] },
    { key: "agentPermissions", section: "machines", label: "Agent permissions", explanation: "Controls approvals.", effective: "auto", default: "auto", source: "default", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "prReviews", section: "reviews", label: "Run pull request work automatically", explanation: "Starts reviewers.", effective: true, default: true, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "deepReviewLines", section: "reviews", label: "Add Reviewer 2 above N changed lines", explanation: "Threshold.", effective: 300, default: 300, source: "default", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "evidenceContract", section: "reviews", label: "Require QA and full review evidence", explanation: "QA must pass.", effective: true, default: false, source: isProject ? "project" : "default", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "visualProofEnabled", section: "reviews", label: "Screenshots of UI changes", explanation: "QA attaches shots.", effective: true, default: true, source: "default", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "rafterScans", section: "reviews", label: "Scan with Rafter", explanation: "Runs before Security.", effective: true, default: true, source: "default", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "mergePolicy", section: "reviews", label: "Who merges pull requests", explanation: "Who merges.", effective: "person", default: "person", source: "default", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "mergeCards", section: "reviews", label: "Merge card in the Lead's chat", explanation: "Shows merge card.", effective: true, default: true, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "riskSummaryEnabled", section: "reviews", label: "Merge risk summary", explanation: "Rates risk.", effective: true, default: true, source: "default", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "tracksEnabled", section: "planning", label: "Let the Lead pick a route per task", explanation: "Tracks.", effective: true, default: true, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "designReviewEnabled", section: "planning", label: "Review plans before building", explanation: "Design review.", effective: true, default: true, source: "default", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "designFixChecksEnabled", section: "planning", label: "Shorter plan reviews from round 3", explanation: "Fix checks.", effective: false, default: false, source: "default", allowedActions: ["terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "holdoutsEnabled", section: "planning", label: "Hidden checks for QA", explanation: "Holdouts.", effective: true, default: true, source: "default", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "projectMode", section: "planning", label: "Project type", explanation: "Greenfield vs Brownfield.", effective: "auto", default: "auto", source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "superviseAgents", section: "upkeep", label: "Retry a failed agent once", explanation: "Retry.", effective: false, default: false, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "nightlyChecks", section: "upkeep", label: "Nightly check", explanation: "Nightly.", effective: true, default: true, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "outcomesEnabled", section: "upkeep", label: "Watch merged work for 14 days", explanation: "Outcomes.", effective: true, default: true, source: "default", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "taskCleanupEnabled", section: "upkeep", label: "Clean up finished tasks", explanation: "Cleanup.", effective: true, default: true, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "leadCompactAtTokens", section: "upkeep", label: "Shorten the Lead's memory above N tokens", explanation: "Compact.", effective: 300000, default: 300000, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "shadowMode", section: "trial", label: "When it runs", explanation: "Shadow mode.", effective: "off", default: "off", source: "default", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "shadowPrs", section: "trial", label: "Pull requests left", explanation: "Remaining.", effective: 0, default: 0, source: "shared", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "shadowBlocks", section: "trial", label: "Its changes hold the pull request", explanation: "Hold.", effective: false, default: false, source: "default", allowedActions: ["tighten", "terminal"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "rafterApiKey", section: "keys", label: "Rafter key", explanation: "Shared key.", effective: { set: true }, default: { set: true }, source: "shared", allowedActions: ["link"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "rafterGithubToken", section: "keys", label: "GitHub token for Rafter", explanation: "Optional.", effective: { set: false }, default: { set: false }, source: "shared", allowedActions: ["link"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "migrationHold", section: "migration", label: "Pause one factory during migration", explanation: "Hold.", effective: "", default: "", source: "default", allowedActions: ["terminal"], warning: null, affectedProjects: [] },
    { key: "migrationReview", section: "migration", label: "Let reviewers finish one paused pull request", explanation: "Review.", effective: "", default: "", source: "default", allowedActions: ["terminal"], warning: null, affectedProjects: [] },
    { key: "allowFactoryStage", section: "migration", label: "Allow copying from the old plugin", explanation: "Stage.", effective: false, default: false, source: "default", allowedActions: ["terminal"], warning: null, affectedProjects: [] },
    { key: "lead", section: "providers", label: "Lead", explanation: "Lead role.", effective: { providerId: "claude-code", model: "opus", reasoningLevel: "high", entries: [{ provider: "claude-code", model: "opus", reasoningLevel: "high" }, "codex"] }, default: { providerId: "claude-code", model: "opus", reasoningLevel: "high", entries: [{ provider: "claude-code", model: "opus", reasoningLevel: "high" }, "codex"] }, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "plan", section: "providers", label: "Planner", explanation: "Planner role.", effective: { providerId: "claude-code", model: null, reasoningLevel: null, entries: ["claude-code", "codex"] }, default: { providerId: "claude-code", model: null, reasoningLevel: null, entries: ["claude-code", "codex"] }, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "explore", section: "providers", label: "Explorer", explanation: "Explorer role.", effective: { providerId: "acp-antigravity", model: null, reasoningLevel: null, entries: ["acp-antigravity"] }, default: { providerId: "acp-antigravity", model: null, reasoningLevel: null, entries: ["acp-antigravity"] }, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "build", section: "providers", label: "Builder", explanation: "Builder role.", effective: { providerId: "codex", model: null, reasoningLevel: null, entries: ["codex", "acp-antigravity"] }, default: { providerId: "codex", model: null, reasoningLevel: null, entries: ["codex", "acp-antigravity"] }, source: isProject ? "project" : "default", allowedActions: isProject ? ["edit", "reset"] : ["edit"], warning: null, affectedProjects: ["DOCS"] },
    { key: "qa", section: "providers", label: "QA", explanation: "QA role.", effective: { providerId: "codex", model: null, reasoningLevel: null, entries: ["codex"] }, default: { providerId: "codex", model: null, reasoningLevel: null, entries: ["codex"] }, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "design", section: "providers", label: "Designer", explanation: "Designer role.", effective: { providerId: "claude-code", model: null, reasoningLevel: null, entries: ["claude-code", "codex"] }, default: { providerId: "claude-code", model: null, reasoningLevel: null, entries: ["claude-code", "codex"] }, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "review1", section: "providers", label: "Reviewer 1", explanation: "Reviewer 1 role.", effective: { providerId: "claude-code", model: "sonnet", reasoningLevel: "high", entries: [{ provider: "claude-code", model: "sonnet", reasoningLevel: "high" }, "acp-cursor"] }, default: { providerId: "claude-code", model: "sonnet", reasoningLevel: "high", entries: [{ provider: "claude-code", model: "sonnet", reasoningLevel: "high" }, "acp-cursor"] }, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "review2", section: "providers", label: "Reviewer 2", explanation: "Reviewer 2 role.", effective: { providerId: "acp-antigravity", model: null, reasoningLevel: null, entries: ["acp-antigravity", "claude-code"] }, default: { providerId: "acp-antigravity", model: null, reasoningLevel: null, entries: ["acp-antigravity", "claude-code"] }, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "security", section: "providers", label: "Security", explanation: "Security role.", effective: { providerId: "claude-code", model: null, reasoningLevel: null, entries: ["claude-code"] }, default: { providerId: "claude-code", model: null, reasoningLevel: null, entries: ["claude-code"] }, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "designreview", section: "providers", label: "Design reviewer", explanation: "Design reviewer.", effective: { providerId: "codex", model: null, reasoningLevel: null, entries: null }, default: { providerId: "codex", model: null, reasoningLevel: null, entries: null }, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "scenarios", section: "providers", label: "Scenario writer", explanation: "Scenario writer.", effective: { providerId: "codex", model: null, reasoningLevel: null, entries: null }, default: { providerId: "codex", model: null, reasoningLevel: null, entries: null }, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "shadow", section: "trial", label: "Shadow security reviewer", explanation: "Shadow.", effective: { providerId: "acp-cursor", model: null, reasoningLevel: null, entries: null, shadowCustomModel: "custom-sec-v1" }, default: { providerId: "acp-cursor", model: null, reasoningLevel: null, entries: null, shadowCustomModel: "custom-sec-v1" }, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
    { key: "comparison", section: "trial", label: "Reviewer-trial comparison", explanation: "Comparison.", effective: { providerId: "claude-code", model: null, reasoningLevel: null, entries: null }, default: { providerId: "claude-code", model: null, reasoningLevel: null, entries: null }, source: "default", allowedActions: ["edit"], warning: null, affectedProjects: ["SHOP", "DOCS"] },
  ];

  return {
    scope,
    pluginId: "desvio-factory",
    revision: "rev_1",
    rows: baseRows,
    warnings: [],
    overlap: { overlaps: false, mode: "enabled", sharedProviders: [], detail: "", suggestion: "" },
    projectName: isProject ? (scope.prefix === "SHOP" ? "Storefront" : "Docs site") : null,
    projectHostId: isProject ? "h1" : null,
    hostId: "h1",
    catalog: {
      status: "ok",
      error: null,
      providers: [
        { id: "claude-code", name: "Claude Code", available: true, signedOut: false, status: "ready", modelsStatus: "ok", models: [{ id: "opus", model: "opus", isDefault: true, defaultReasoningEffort: "high", efforts: ["low", "medium", "high"] }, { id: "sonnet", model: "sonnet", isDefault: false, defaultReasoningEffort: "high", efforts: ["low", "medium", "high"] }], error: null },
        { id: "codex", name: "Codex", available: true, signedOut: false, status: "ready", modelsStatus: "ok", models: [{ id: "gpt-5", model: "gpt-5", isDefault: true, defaultReasoningEffort: "medium", efforts: [] }], error: null },
        { id: "acp-antigravity", name: "Antigravity", available: true, signedOut: false, status: "ready", modelsStatus: "ok", models: [{ id: "gemini-4", model: "gemini-4", isDefault: true, defaultReasoningEffort: "medium", efforts: ["low", "medium"] }], error: null },
        { id: "acp-cursor", name: "Cursor", available: false, signedOut: true, status: "unauthenticated", modelsStatus: "ok", models: [], error: null },
      ],
    },
    machines: [
      { id: "h1", name: "Workshop", status: "connected", connected: true, hasCheckout: true, isProjectHost: isProject },
      { id: "h2", name: "Build box", status: "connected", connected: true, hasCheckout: true, isProjectHost: false },
      { id: "h3", name: "Laptop", status: "disconnected", connected: false, hasCheckout: true, isProjectHost: false },
      { id: "h4", name: "Studio", status: "connected", connected: true, hasCheckout: false, isProjectHost: false },
    ],
    trialSummary: { scope: "shared", trialId: 0, runs: 2, comparedRuns: 1 },
    factories: [
      { prefix: "SHOP", name: "Storefront", archived: false, overrideCount: 3 },
      { prefix: "DOCS", name: "Docs site", archived: false, overrideCount: 0 },
    ],
    ...overrides,
  };
}

function makeNowData(): SettingsNowDto {
  return {
    prefix: "SHOP",
    name: "Storefront",
    quotaPolicy: "balanced",
    hostId: "h1",
    hosts: [{ id: "h1", name: "Workshop", status: "connected" }, { id: "h2", name: "Build box", status: "connected" }],
    observedAtMs: Date.parse("2027-01-01T12:00:00Z"),
    providers: [
      { providerId: "claude-code", providerName: "Claude Code", status: "ok", freshness: "fresh", observedAtMs: Date.parse("2027-01-01T11:58:00Z"), ageMs: 120_000, remainingPercent: 12, windows: [{ label: "Weekly limit", usedPercent: 88, remainingPercent: 12, resetsAtMs: Date.parse("2027-01-02T09:00:00Z"), durationHours: 168, scope: "global", modelScope: null }], reasons: ["ok"], sharedWithHosts: [], note: null },
      { providerId: "acp-opencode", providerName: "OpenCode", status: "unknown", freshness: "fresh", observedAtMs: Date.parse("2027-01-01T12:00:00Z"), ageMs: 5_000, remainingPercent: null, windows: [], reasons: ["empty_windows"], sharedWithHosts: [], note: "Treated as having enough." },
      { providerId: "acp-cursor", providerName: "Cursor", status: "signed_out", freshness: "fresh", observedAtMs: Date.parse("2027-01-01T12:00:00Z"), ageMs: 5_000, remainingPercent: null, windows: [], reasons: ["unauthenticated"], sharedWithHosts: [], note: "Signed out on Workshop." },
      { providerId: "codex", providerName: "Codex", status: "error", freshness: "unavailable", observedAtMs: null, ageMs: null, remainingPercent: null, windows: [], reasons: ["usage_failed"], sharedWithHosts: [], note: "Couldn't check Codex's quota." },
    ],
    roles: [
      { role: "build", label: "Builder", outcome: "start", providerId: "acp-antigravity", providerName: "Antigravity", model: "gemini-4", reasoningLevel: "medium", hostId: "h2", hostName: "Build box", quotaSource: null, reason: "First choice, 55% left.", remedy: null, ageMs: 10_000 },
      { role: "review1", label: "Reviewer 1", outcome: "cannot_start", providerId: null, providerName: null, model: null, reasoningLevel: null, hostId: null, hostName: null, quotaSource: null, reason: "Claude Code is below 20% spare and Cursor is signed out.", remedy: "Add a provider or wait for reset.", ageMs: null },
    ],
    error: null,
  };
}

function setCompactViewport(compact: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: compact && query.includes("max-width: 767px"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
}

describe("settings-page-helpers", () => {
  it("parses lowercase settings before canonical uppercase prefixes including SETTINGS", () => {
    expect(parseFactorySubPath("settings")).toEqual({ kind: "settings", scope: { kind: "defaults" }, section: null });
    expect(parseFactorySubPath("settings/quota")).toEqual({ kind: "settings", scope: { kind: "defaults" }, section: "quota" });
    expect(parseFactorySubPath("shop/settings/machines")).toEqual({ kind: "settings", scope: { kind: "project", prefix: "SHOP" }, section: "machines" });
    expect(parseFactorySubPath("SETTINGS")).toEqual({ kind: "board", prefix: "SETTINGS" });
    expect(parseFactorySubPath("SETTINGS/settings/keys")).toEqual({ kind: "settings", scope: { kind: "project", prefix: "SETTINGS" }, section: "keys" });
    expect(buildSettingsSubPath({ kind: "defaults" }, "quota")).toBe("settings/quota");
    expect(buildSettingsSubPath({ kind: "project", prefix: "SHOP" }, "reviews")).toBe("SHOP/settings/reviews");
  });

  it("maps quota policies cleanly and computes safe reasoning defaults", () => {
    expect(decomposeQuotaPolicy("off")).toEqual({ mode: "off", spare: "balanced" });
    expect(decomposeQuotaPolicy("critical_ops")).toEqual({ mode: "ordered", spare: "critical_ops" });
    expect(decomposeQuotaPolicy("most_quota")).toEqual({ mode: "most_quota", spare: "balanced" });
    expect(describeQuotaPolicy("save_quota")).toBe("In order, keep 30% spare");
    expect(safeReasoningForModel({ defaultReasoningEffort: "medium", efforts: [] }, "medium")).toBeNull();
    expect(safeReasoningForModel({ defaultReasoningEffort: "high", efforts: ["low", "high"] }, null)).toBe("high");
  });

  it("detects weakening resets back to defaults", () => {
    const row = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } }).rows.find((r) => r.key === "evidenceContract")!;
    const blocked = terminalCommandForReset(row, { kind: "project", prefix: "SHOP" });
    expect(blocked).not.toBeNull();
    expect(blocked!.command).toContain("bb factory evidence-contract SHOP off");
    expect(blocked!.reason).toMatch(/pin it off/i);
    expect(blocked!.reason).not.toMatch(/bb factory settings/i);
  });
});

describe("SettingsPage UI", () => {
  beforeEach(() => {
    rpcCallMock.mockReset();
    realtimeListeners.clear();
    setCompactViewport(false);
  });

  afterEach(() => {
    cleanup();
  });

  it("renders all 9 sections, temporary native banner, and no-fallback/signed-out markers", async () => {
    rpcCallMock.mockResolvedValue(makeSnapshot());
    render(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    expect(await screen.findByText(/bb’s plugin settings still edit these same defaults/)).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    for (const label of [
      "Providers and fallback",
      "Quota",
      "Machines and permissions",
      "Reviews and merging",
      "Planning",
      "Upkeep",
      "Security reviewer trial",
      "Keys",
      "One-time migration",
    ]) {
      expect(within(nav).getByRole("button", { name: new RegExp(label) })).toBeInTheDocument();
    }
    expect(screen.getByText(/No fallback\. If Antigravity runs out, Explorer can't start until it resets\./)).toBeInTheDocument();
    expect(screen.getByText(/signed out on Workshop/)).toBeInTheDocument();
  });

  it("allows Defaults editing with zero factories", async () => {
    const onNewFactory = vi.fn();
    rpcCallMock.mockResolvedValue(makeSnapshot({ factories: [] }));
    render(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="reviews"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={onNewFactory}
      />,
    );
    expect(await screen.findByText("No factories yet")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "New factory" }));
    expect(onNewFactory).toHaveBeenCalledOnce();
  });

  it("supports keyboard reordering with focus following the moved row and blocks empty/unknown saves", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    // Add an unknown provider on QA to verify unknown blocking.
    const qaRow = snap.rows.find((r) => r.key === "qa")!;
    qaRow.effective = { providerId: "ghost-ai", model: null, reasoningLevel: null, entries: ["ghost-ai", "codex"] };
    rpcCallMock.mockResolvedValue(snap);
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const builderCard = (await screen.findByText("Builder")).closest(".border-b") as HTMLElement;
    await user.click(within(builderCard).getByRole("button", { name: "Edit" }));
    const moveUp = await screen.findByRole("button", { name: "Move Antigravity up" });
    await user.click(moveUp);
    // Focus stays on the moved row (Down button, since Up is now disabled at index 0).
    await waitFor(() => {
      expect(document.activeElement).toHaveAttribute("aria-label", "Move Antigravity down");
    });
    // Remove both providers to test empty-list blocking.
    await user.click(screen.getByRole("button", { name: "Remove Antigravity" }));
    await user.click(screen.getByRole("button", { name: "Remove Codex" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Add at least one provider/);
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    // Open QA with unknown provider and verify save is blocked.
    const qaCard = screen.getByText("QA").closest(".border-b") as HTMLElement;
    await user.click(within(qaCard).getByRole("button", { name: "Edit" }));
    expect(await screen.findByText("bb has no provider with this name")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Remove ghost-ai before saving/);
  });

  it("stops Builder/Reviewer 1 overlap with Remove and Save anyway", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    rpcCallMock.mockImplementation(async (name: string, input: any) => {
      if (name === "settings_read") return snap;
      if (name === "settings_apply") {
        if (!input.confirm) {
          return {
            kind: "preview",
            impact: {
              affectedProjects: ["SHOP"],
              unchangedProjects: ["DOCS"],
              displacedChoices: [],
              warnings: [],
              overlaps: [{ scope: "SHOP", result: { overlaps: true, mode: "enabled", sharedProviders: ["codex"], detail: "Builder and Reviewer 1 share Codex.", suggestion: "Remove codex." } }],
              trialChange: null,
            },
            challenge: { token: "tok_123", reasons: ["the Builder also uses Codex"], suggestions: ["Remove Codex"] },
          };
        }
        return {
          kind: "ok",
          snapshot: snap,
          impact: { affectedProjects: ["SHOP"], unchangedProjects: ["DOCS"], displacedChoices: [], warnings: [], overlaps: [], trialChange: null },
        };
      }
      return snap;
    });
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const revCard = (await screen.findByText("Reviewer 1")).closest(".border-b") as HTMLElement;
    await user.click(within(revCard).getByRole("button", { name: "Edit" }));
    await user.click(await screen.findByRole("button", { name: "+ Add provider" }));
    await user.click(await screen.findByRole("button", { name: "Save" }));
    expect(await screen.findByRole("button", { name: "Save anyway" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Remove Codex" }).length).toBeGreaterThanOrEqual(2);
    await user.click(screen.getByRole("button", { name: "Save anyway" }));
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith("settings_apply", expect.objectContaining({ confirm: "tok_123" }));
    });
  });

  it("clears preset challenge on tick change and ignores superseded save results", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot();
    const presetPreview: SettingsPresetPreviewDto = {
      scope: { kind: "defaults" },
      revision: "rev_1",
      preset: "balanced",
      shadowOn: false,
      quotaPolicy: "balanced",
      providers: [{ id: "codex", available: true }, { id: "claude-code", available: true }],
      seats: [
        { key: "build", label: "Builder", reviewer: false, current: { providerId: "codex", model: null, reasoningLevel: null }, proposed: { providerId: "claude-code", model: null, reasoningLevel: null }, changed: true, ticked: true, why: ["Move Builder"] },
      ],
    };
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      if (name === "settings_preset_preview") return presetPreview;
      if (name === "settings_apply") {
        return {
          kind: "preview",
          impact: { affectedProjects: [], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null },
          challenge: { token: "tok_preset", reasons: ["Overlap on preset"], suggestions: [] },
        };
      }
      return snap;
    });

    render(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Choose" }));
    await user.click(await screen.findByRole("button", { name: "Balanced" }));
    await user.click(await screen.findByRole("button", { name: "Apply to 1 seat" }));
    expect(await screen.findByText("Overlap on preset")).toBeInTheDocument();

    // Ticking/unticking a seat clears the preset challenge.
    await user.click(screen.getByRole("checkbox", { name: "Apply to Builder" }));
    expect(screen.queryByText("Overlap on preset")).not.toBeInTheDocument();

    // Re-tick and trigger challenge again, then cancel — reopening must not retain old challenge.
    await user.click(screen.getByRole("checkbox", { name: "Apply to Builder" }));
    await user.click(screen.getByRole("button", { name: "Apply to 1 seat" }));
    expect(await screen.findByText("Overlap on preset")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Choose" }));
    expect(screen.queryByText("Overlap on preset")).not.toBeInTheDocument();
  });

  it("shows plain quota modes, Unknown, stale age, error isolation, and Who would start now", async () => {
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
      if (name === "settings_now") return makeNowData();
      throw new Error(`unexpected ${name}`);
    });
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="quota"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    expect(await screen.findByText("Always use the first choice")).toBeInTheDocument();
    expect(screen.getByText("Go in order")).toBeInTheDocument();
    expect(screen.getByText("Use the most quota left")).toBeInTheDocument();
    expect(await screen.findAllByText("Unknown")).toHaveLength(2);
    expect(screen.getByText(/Couldn't check Codex's quota/)).toBeInTheDocument();
    expect(screen.getByText(/Checked 2 min ago/)).toBeInTheDocument();
    expect(screen.getByText("Can't start")).toBeInTheDocument();
  });

  it("shows Keys status and link without ever exposing secret values, and disables edits when catalog fails", async () => {
    const downSnap = makeSnapshot({
      catalog: { status: "unavailable", error: "Couldn't read the provider list.", providers: [] },
    });
    rpcCallMock.mockResolvedValue(downSnap);
    const { rerender } = render(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="keys"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const replaceLink = await screen.findByRole("link", { name: "Replace" });
    expect(replaceLink).toHaveAttribute("href", "/settings/plugins/desvio-factory");
    expect(screen.getByRole("link", { name: "Add" })).toHaveAttribute("href", "/settings/plugins/desvio-factory");
    expect(document.body.textContent).not.toContain(SECRET_SENTINEL);

    rerender(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    expect(await screen.findByText(/Your saved lists are shown below and are still in use/)).toBeInTheDocument();
    const builderCard = screen.getByText("Builder").closest(".border-b") as HTMLElement;
    expect(within(builderCard).getByRole("button", { name: "Edit" })).toBeDisabled();
  });

  it("discloses clearing custom shadow model when replacing shadow provider", async () => {
    const user = userEvent.setup();
    rpcCallMock.mockResolvedValue(makeSnapshot());
    render(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="trial"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const shadowRow = (await screen.findByText("Trial reviewer model")).closest("div.flex") as HTMLElement;
    await user.click(within(shadowRow).getByRole("button", { name: "Edit" }));
    const providerSelect = await screen.findByLabelText(/Provider 1 for Shadow/);
    await user.selectOptions(providerSelect, "codex");
    expect(await screen.findByText(/will clear its custom model \(custom-sec-v1\)/)).toBeInTheDocument();
  });

  it("R5-2: moving another provider above shadow clears its custom model and saves cleanly", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot();
    const shadowRowDto = snap.rows.find((r) => r.key === "shadow")!;
    shadowRowDto.effective = {
      providerId: "claude-code",
      model: "opus",
      reasoningLevel: "high",
      entries: ["claude-code", "codex"],
      shadowCustomModel: "custom-sec-v1",
    };
    shadowRowDto.effectiveChain = ["claude-code", "codex"];
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      return {
        kind: "ok",
        snapshot: snap,
        impact: {
          affectedProjects: ["SHOP"],
          unchangedProjects: [],
          displacedChoices: ["claude-code/custom-sec-v1 (custom shadow model)"],
          warnings: [],
          overlaps: [],
          trialChange: null,
        },
      };
    });
    render(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="trial"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const shadowRow = (await screen.findByText("Trial reviewer model")).closest("div.flex") as HTMLElement;
    await user.click(within(shadowRow).getByRole("button", { name: "Edit" }));
    await user.click(await screen.findByRole("button", { name: "Move Codex up" }));
    expect(await screen.findByText(/Custom model: custom-sec-v1 \(will be cleared on Save\)/)).toBeInTheDocument();
    expect(await screen.findByText(/Replacing Claude Code will clear its custom model \(custom-sec-v1\)/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Overrides the ordinary model/)).toBeDisabled();
    // Moving back down restores the custom model and re-enables the field without losing it.
    await user.click(screen.getByRole("button", { name: "Move Codex down" }));
    expect(screen.queryByText(/will clear its custom model/)).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Overrides the ordinary model/)).not.toBeDisabled();
    expect(screen.getByPlaceholderText(/Overrides the ordinary model/)).toHaveValue("custom-sec-v1");
    // Move Codex up again and Save clears custom model cleanly.
    await user.click(screen.getByRole("button", { name: "Move Codex up" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith("settings_apply", expect.objectContaining({
        change: expect.objectContaining({
          kind: "set",
          key: "shadow",
          value: expect.objectContaining({
            providerId: "codex",
            shadowCustomModel: null,
          }),
        }),
      }));
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("R6: lower-row custom shadow model shows no clearing warning and keeps field enabled on open", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot();
    const shadowRowDto = snap.rows.find((r) => r.key === "shadow")!;
    shadowRowDto.effective = {
      providerId: "claude-code",
      model: "opus",
      reasoningLevel: "high",
      entries: ["codex", "claude-code"],
      shadowCustomModel: "custom-sec-v1",
    };
    shadowRowDto.effectiveChain = ["codex", "claude-code"];
    rpcCallMock.mockResolvedValue(snap);
    render(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="trial"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const shadowRow = (await screen.findByText("Trial reviewer model")).closest("div.flex") as HTMLElement;
    await user.click(within(shadowRow).getByRole("button", { name: "Edit" }));
    expect(await screen.findByPlaceholderText(/Overrides the ordinary model/)).toHaveValue("custom-sec-v1");
    expect(screen.getByPlaceholderText(/Overrides the ordinary model/)).not.toBeDisabled();
    expect(screen.queryByText(/will clear its custom model/)).not.toBeInTheDocument();
  });

  it("F1: marks not_installed and unsupported_version providers with remedies in role lists and editor", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    snap.catalog.providers = [
      { id: "codex", name: "Codex", available: true, signedOut: false, status: "not_installed", modelsStatus: "ok", models: [], error: null },
      { id: "claude-code", name: "Claude Code", available: true, signedOut: false, status: "unsupported_version", modelsStatus: "ok", models: [], error: null },
    ];
    const buildRow = snap.rows.find((r) => r.key === "build")!;
    buildRow.effective = { providerId: "codex", model: null, reasoningLevel: null, entries: ["codex", "claude-code"] };
    buildRow.effectiveChain = ["codex", "claude-code"];
    rpcCallMock.mockResolvedValue(snap);
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const card = (await screen.findByText("Builder")).closest(".border-b") as HTMLElement;
    expect(within(card).getByText(/not installed on/i)).toBeInTheDocument();
    expect(within(card).getByText(/outdated on/i)).toBeInTheDocument();
    expect(within(card).queryByText(/its default model/i)).not.toBeInTheDocument();
    expect(within(card).getByText(/Install Codex or pick another provider\./)).toBeInTheDocument();
    expect(within(card).getByText(/Update Claude Code or pick another provider\./)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Edit" }));
    expect((await screen.findAllByRole("option", { name: /Codex \(not installed\)/ })).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole("option", { name: /Claude Code \(outdated\)/ }).length).toBeGreaterThanOrEqual(1);
  });

  it("renders list-then-detail navigation on a 390px phone viewport", async () => {
    setCompactViewport(true);
    const onSelectSection = vi.fn();
    rpcCallMock.mockResolvedValue(makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } }));
    const { rerender } = render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section={null}
        onSelectScope={vi.fn()}
        onSelectSection={onSelectSection}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const quotaBtn = await screen.findByRole("button", { name: /Quota/ });
    await userEvent.click(quotaBtn);
    expect(onSelectSection).toHaveBeenCalledWith("quota");

    rerender(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="machines"
        onSelectScope={vi.fn()}
        onSelectSection={onSelectSection}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    expect(await screen.findByRole("button", { name: "Factory settings" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Studio" })).toBeDisabled();
  });

  it("protects guard weakening and loosening permissions with terminal commands", async () => {
    const user = userEvent.setup();
    rpcCallMock.mockResolvedValue(makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } }));
    const { rerender } = render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="reviews"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    expect(await screen.findByRole("switch", { name: "Require QA and full review evidence" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Why can’t this use the default here?" })).toBeInTheDocument();

    rerender(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="machines"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    await user.selectOptions(await screen.findByLabelText("Agent permissions"), "full");
    expect(await screen.findByText(/No terminal command exists for this setting yet/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("bb factory settings set");
  });

  it("R1-1 / R2-1: displays built-in effectiveChain and closes untouched Save without writing", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot();
    const buildRow = snap.rows.find((r) => r.key === "build")!;
    buildRow.effective = { providerId: "claude-code", model: null, reasoningLevel: null, entries: null };
    buildRow.effectiveChain = ["codex", "claude-code", "acp-cursor"];
    buildRow.chainSource = "builtin";
    buildRow.routesViaChain = true;
    rpcCallMock.mockResolvedValue(snap);
    render(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const builderCard = (await screen.findByText("Builder")).closest(".border-b") as HTMLElement;
    expect(within(builderCard).getByText("Codex")).toBeInTheDocument();
    expect(within(builderCard).getByText(/Built-in fallback list/)).toBeInTheDocument();
    expect(within(builderCard).queryByText(/No fallback/)).not.toBeInTheDocument();

    await user.click(within(builderCard).getByRole("button", { name: "Edit" }));
    await user.click(await screen.findByRole("button", { name: "Save" }));
    expect(rpcCallMock).not.toHaveBeenCalledWith("settings_apply", expect.anything());
  });

  it("R1-3 / R2-4 / R2-6: keeps opened revision across board-changed refresh and never leaves page Save anyway after Cancel", async () => {
    const user = userEvent.setup();
    const snap1 = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" }, revision: "rev_open" });
    const snap2 = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" }, revision: "rev_newer" });
    let readCount = 0;
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return ++readCount === 1 ? snap1 : snap2;
      if (name === "settings_apply") {
        return {
          kind: "preview",
          impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null },
          challenge: { token: "tok_dialog", reasons: ["Overlap challenge"], suggestions: [] },
        };
      }
      return snap2;
    });
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const revCard = (await screen.findByText("Reviewer 1")).closest(".border-b") as HTMLElement;
    await user.click(within(revCard).getByRole("button", { name: "Edit" }));
    // Trigger background board-changed reload.
    for (const cb of realtimeListeners.get("board-changed") ?? []) cb();
    await waitFor(() => expect(readCount).toBeGreaterThanOrEqual(2));

    await user.click(await screen.findByRole("button", { name: "Move Cursor up" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith("settings_apply", expect.objectContaining({ revision: "rev_open" }));
    });
    // Cancel dialog — page must NOT retain a Save anyway prompt.
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Save anyway" })).not.toBeInTheDocument();
  });

  it("R1-4: displays loadError banner even when previous snapshot values remain on screen", async () => {
    let calls = 0;
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") {
        calls += 1;
        if (calls === 1) return makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
        throw new Error("Network disconnected");
      }
      return makeSnapshot();
    });
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    expect(await screen.findByText("Builder")).toBeInTheDocument();
    for (const cb of realtimeListeners.get("board-changed") ?? []) cb();
    expect(await screen.findByRole("alert")).toHaveTextContent(/Network disconnected/);
  });

  it("R1-5 / R1-9: clears model with explicitList:true and clears quotaSource when provider changes", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    const designRow = snap.rows.find((r) => r.key === "design")!;
    designRow.effective = {
      providerId: "claude-code",
      model: "opus",
      reasoningLevel: "high",
      entries: [{ provider: "claude-code", model: "opus", reasoningLevel: "high", quotaSource: "codex" }],
    };
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      return { kind: "ok", snapshot: snap, impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
    });
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const card = (await screen.findByText("Designer")).closest(".border-b") as HTMLElement;
    await user.click(within(card).getByRole("button", { name: "Edit" }));
    expect(await screen.findByLabelText("Quota source for Claude Code")).toHaveValue("codex");
    await user.selectOptions(screen.getByLabelText("Model for Claude Code"), "");
    // Picking "Its default model" preserves quotaSource and refuses clearly until cleared explicitly.
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Row 1: Pick a model, or set Quota source/);
    await user.selectOptions(screen.getByLabelText("Quota source for Claude Code"), "");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith("settings_apply", expect.objectContaining({
        change: expect.objectContaining({
          kind: "set",
          key: "design",
          value: expect.objectContaining({ model: null, explicitList: true, entries: ["claude-code"] }),
        }),
      }));
    });

    // Reopen and switch provider -> quotaSource must clear.
    await user.click(within(card).getByRole("button", { name: "Edit" }));
    await user.selectOptions(await screen.findByLabelText("Provider 1 for Designer"), "codex");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith("settings_apply", expect.objectContaining({
        change: expect.objectContaining({
          key: "design",
          value: expect.objectContaining({ providerId: "codex", entries: ["codex"], explicitList: true }),
        }),
      }));
    });
  });

  it("R2-2 / S-2: shows when-green as Lead merging and allows tightening back to person", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    const mergeRow = snap.rows.find((r) => r.key === "mergePolicy")!;
    mergeRow.effective = "when-green";
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      return { kind: "ok", snapshot: snap, impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
    });
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="reviews"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const select = await screen.findByLabelText("Who merges");
    expect(select).toHaveValue("when-green");
    await user.selectOptions(select, "person");
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith("settings_apply", expect.objectContaining({
        change: { kind: "set", key: "mergePolicy", value: "person" },
      }));
    });
  });

  it("R1-8 / R2-3: section reset asks confirmation and reports partial failure honestly", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    const leadRow = snap.rows.find((r) => r.key === "lead")!;
    leadRow.source = "project";
    rpcCallMock.mockImplementation(async (name: string, input: any) => {
      if (name === "settings_read") return snap;
      if (name === "settings_apply" && input.change.key === "build") {
        return { kind: "invalid", errors: [{ field: "build", code: "refused", message: "Reset refused" }] };
      }
      return { kind: "ok", snapshot: snap, impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
    });
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Use the defaults for this section" }));
    await user.click(await screen.findByRole("button", { name: /Reset 2 settings/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Reset 1 setting.*Stopped at Builder.*1 setting was not reset/);
    expect(screen.queryByText(/All .* now use the defaults/)).not.toBeInTheDocument();
  });

  it("R2-9: announces out-of-range number instead of dropping silently", async () => {
    const user = userEvent.setup();
    rpcCallMock.mockResolvedValue(makeSnapshot());
    render(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="upkeep"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const input = await screen.findByLabelText("Shorten the Lead's memory above N tokens");
    await user.clear(input);
    await user.type(input, "5000000{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(/between 0 and 2,000,000/);
  });

  it("SF-35 / PR 12: renders when-green-all with terminal commands and allows switching back to person", async () => {
    const user = userEvent.setup();
    const allSnap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" }, mergeChoice: "when-green-all" });
    const mergeRow = allSnap.rows.find((r) => r.key === "mergePolicy")!;
    mergeRow.effective = "when-green";
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return allSnap;
      return {
        kind: "ok",
        snapshot: { ...allSnap, mergeChoice: "person", rows: allSnap.rows.map((r) => r.key === "mergePolicy" ? { ...r, effective: "person" } : r) },
        impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null },
      };
    });
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="reviews"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const select = await screen.findByLabelText("Who merges");
    expect(select).toHaveValue("when-green-all");
    expect(screen.getByText("Automatic, Lead merges every green PR")).toBeInTheDocument();
    expect(screen.getByText(/large, sensitive, rule and CI pull requests without asking/i)).toBeInTheDocument();
    await user.click(screen.getByText("Show the command to stop automatic merging"));
    expect(screen.getByText("bb factory merge-policy SHOP person")).toBeInTheDocument();
    await user.selectOptions(select, "person");
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith("settings_apply", expect.objectContaining({
        change: { kind: "set", key: "mergePolicy", value: "person" },
      }));
    });
  });

  it("SF-35 / PR 12: shows working when-green and when-green-all commands when policy is person", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" }, mergeChoice: "person" });
    rpcCallMock.mockResolvedValue(snap);
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="reviews"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    await user.click(await screen.findByText("Show the command to let the Lead merge small PRs"));
    expect(screen.getByText("bb factory merge-policy SHOP when-green")).toBeInTheDocument();
    await user.click(screen.getByText("Show the command to let the Lead merge every green PR"));
    expect(screen.getByText("bb factory merge-policy SHOP when-green-all")).toBeInTheDocument();
  });

  it("R1-1/R2-1 & R1-2/R2-2 round-trip matrix: shared role-ownership rule preserves model, reasoning, and saved list across policies", () => {
    const policies = ["off", "most_quota", "exhausted", "balanced", "save_quota", "critical_ops"] as const;
    const cases = [
      {
        name: "no saved list with pinned role model",
        effective: { providerId: "codex", model: "gpt-5-max", reasoningLevel: "high", entries: null },
        effectiveChain: (p: string) => (p === "off" ? ["codex"] : ["codex", "claude-code", "acp-cursor"]),
        expectedFirst: { provider: "codex", model: "gpt-5-max", reasoningLevel: "high" },
        expectedLen: (p: string) => (p === "off" ? 1 : 3),
        expectSeparate: false,
      },
      {
        name: "saved bare list with pinned role model",
        effective: { providerId: "codex", model: "gpt-5-max", reasoningLevel: "high", entries: ["codex", "claude-code"] },
        effectiveChain: () => ["codex", "claude-code"],
        expectedFirst: { provider: "codex", model: "gpt-5-max", reasoningLevel: "high" },
        expectedLen: () => 2,
        expectSeparate: false,
      },
      {
        name: "saved list with models (off shows separate active row when effort differs)",
        effective: { providerId: "claude-code", model: "opus", reasoningLevel: "high", entries: [{ provider: "claude-code", model: "opus", reasoningLevel: "high" }, "codex"] },
        effectiveChain: (p: string) => (p === "off" ? ["claude-code"] : [{ provider: "claude-code", model: "opus", reasoningLevel: "high" }, "codex"]),
        expectedFirst: { provider: "claude-code", model: "opus", reasoningLevel: "high" },
        expectedLen: () => 2,
        expectSeparate: false,
      },
      {
        name: "off same-provider different model shows separate active row",
        effective: { providerId: "codex", model: "gpt-5-max", reasoningLevel: "high", entries: [{ provider: "codex", model: "gpt-5" }, "claude-code"] },
        effectiveChain: (p: string) => (p === "off" ? ["codex"] : [{ provider: "codex", model: "gpt-5" }, "claude-code"]),
        expectedFirst: { provider: "codex", model: "gpt-5", reasoningLevel: null },
        expectedLen: () => 2,
        expectSeparate: true,
      },
      {
        name: "R2-A non-first bare matching provider inherits role model and level",
        effective: { providerId: "claude-code", model: "opus", reasoningLevel: "high", entries: null },
        effectiveChain: (p: string) => (p === "off" ? ["claude-code"] : ["codex", "claude-code", "acp-cursor"]),
        expectedFirst: { provider: "codex", model: null, reasoningLevel: null },
        expectedLen: (p: string) => (p === "off" ? 1 : 3),
        expectSeparate: false,
      },
      {
        name: "R2-B reasoning-only pin preserved with null model",
        effective: { providerId: "codex", model: null, reasoningLevel: "high", entries: null },
        effectiveChain: (p: string) => (p === "off" ? ["codex"] : ["codex", "claude-code", "acp-cursor"]),
        expectedFirst: { provider: "codex", model: null, reasoningLevel: "high" },
        expectedLen: (p: string) => (p === "off" ? 1 : 3),
        expectSeparate: false,
      },
    ];
    for (const policy of policies) {
      for (const c of cases) {
        const draft = buildRoleDraftFromRow(
          "build",
          { effective: c.effective, effectiveChain: c.effectiveChain(policy) },
          policy,
        );
        expect(draft.rows.length, `${policy} / ${c.name}`).toBe(c.expectedLen(policy));
        if (policy === "off" && c.expectSeparate) {
          expect(draft.active, `${policy} / ${c.name}`).not.toBeNull();
          expect(draft.active?.model).toBe("gpt-5-max");
        } else {
          expect(draft.active, `${policy} / ${c.name}`).toBeNull();
          if (c.name.startsWith("R2-A")) {
            if (policy !== "off") {
              expect(draft.rows[1]).toMatchObject({ provider: "claude-code", model: "opus", reasoningLevel: "high" });
            } else {
              expect(draft.rows[0]).toMatchObject({ provider: "claude-code", model: "opus", reasoningLevel: "high" });
            }
          } else {
            expect(draft.rows[0], `${policy} / ${c.name}`).toMatchObject(c.expectedFirst);
          }
        }
        // Tail remove leaves active role tuple untouched.
        if (draft.rows.length >= 2) {
          const packed = buildDraftApplyPayload(editRoleDraft(draft, ["remove", draft.rows.length - 1]), { role: "build" });
          expect(packed.ok).toBe(true);
          if (packed.ok) {
            expect(packed.payload.providerId).toBe(c.effective.providerId);
            expect(packed.payload.model).toBe(c.effective.model);
            expect(packed.payload.reasoningLevel).toBe(c.effective.reasoningLevel);
          }
        }
      }
    }
    // Deliberate clear on a bare saved list sends null model/level with unchanged bare entries.
    const bareDraft = buildRoleDraftFromRow(
      "build",
      { effective: { providerId: "codex", model: "gpt-5-max", reasoningLevel: "high", entries: ["codex", "claude-code"] }, effectiveChain: ["codex", "claude-code"] },
      "balanced",
    );
    const clearedPayload = buildDraftApplyPayload(editRoleDraft(bareDraft, ["default", 0]), { role: "build" });
    expect(clearedPayload.ok).toBe(true);
    if (clearedPayload.ok) {
      expect(clearedPayload.payload).toMatchObject({ providerId: "codex", model: null, reasoningLevel: null, entries: ["codex", "claude-code"], explicitList: true });
    }
  });

  it("R1-1/R2-1: removing fallback on a bare-list role keeps its pinned model and reasoning level", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot();
    const buildRow = snap.rows.find((r) => r.key === "build")!;
    buildRow.effective = { providerId: "codex", model: "gpt-5-max", reasoningLevel: "high", entries: null };
    buildRow.effectiveChain = ["codex", "claude-code", "acp-cursor"];
    buildRow.chainSource = "builtin";
    snap.catalog.providers = [
      { id: "codex", name: "Codex", available: true, signedOut: false, status: "ready", modelsStatus: "ok", models: [{ id: "gpt-5-max", model: "gpt-5-max", isDefault: false, defaultReasoningEffort: "high", efforts: ["medium", "high"] }], error: null },
      { id: "claude-code", name: "Claude Code", available: true, signedOut: false, status: "ready", modelsStatus: "ok", models: [], error: null },
      { id: "acp-cursor", name: "Cursor", available: true, signedOut: false, status: "ready", modelsStatus: "ok", models: [], error: null },
    ];
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      return { kind: "ok", snapshot: snap, impact: { affectedProjects: [], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
    });
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="providers" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const buildCard = (await screen.findByText("Builder")).closest(".border-b") as HTMLElement;
    await user.click(within(buildCard).getByRole("button", { name: "Edit" }));
    await user.click(await screen.findByRole("button", { name: "Remove Cursor" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith("settings_apply", expect.objectContaining({
        change: {
          kind: "set",
          key: "build",
          value: expect.objectContaining({
            providerId: "codex",
            model: "gpt-5-max",
            reasoningLevel: "high",
            entries: ["codex", "claude-code"],
            explicitList: true,
          }),
        },
      }));
    });
  });

  it("R1-2/R2-2: under quotaPolicy off, changing only the model keeps the saved fallback list and marks it inactive", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot();
    const quotaRow = snap.rows.find((r) => r.key === "quotaPolicy")!;
    quotaRow.effective = "off";
    const leadRow = snap.rows.find((r) => r.key === "lead")!;
    leadRow.effective = {
      providerId: "claude-code",
      model: "opus",
      reasoningLevel: "high",
      entries: [{ provider: "claude-code", model: "opus", reasoningLevel: "high" }, "codex"],
    };
    leadRow.effectiveChain = ["claude-code"];
    snap.catalog.providers = [
      {
        id: "claude-code", name: "Claude Code", available: true, signedOut: false, status: "ready", modelsStatus: "ok", error: null,
        models: [
          { id: "opus", model: "opus", isDefault: true, defaultReasoningEffort: "high", efforts: ["high"] },
          { id: "sonnet", model: "sonnet", isDefault: false, defaultReasoningEffort: "medium", efforts: ["medium", "high"] },
        ],
      },
      { id: "codex", name: "Codex", available: true, signedOut: false, status: "ready", modelsStatus: "ok", models: [], error: null },
    ];
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      return { kind: "ok", snapshot: snap, impact: { affectedProjects: [], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
    });
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="providers" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const leadCard = (await screen.findByText("Lead")).closest(".border-b") as HTMLElement;
    await user.click(within(leadCard).getByRole("button", { name: "Edit" }));
    expect(await screen.findByText("Inactive while fallback is off")).toBeInTheDocument();
    const modelSelect = screen.getByLabelText("Model for Claude Code");
    await user.selectOptions(modelSelect, "sonnet");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith("settings_apply", expect.objectContaining({
        change: {
          kind: "set",
          key: "lead",
          value: expect.objectContaining({
            providerId: "claude-code",
            model: "sonnet",
            entries: [expect.objectContaining({ provider: "claude-code", model: "sonnet" }), "codex"],
            explicitList: true,
          }),
        },
      }));
    });
  });

  it("QA F4, F5, F6, F7, F9 & small fixes: preset lists, challenge focus, switch/reset focus, unverified reasoning menu, plain messages, 40px target, latest-value label", async () => {
    const user = userEvent.setup();

    // F7: Preset preview shows provider display names and List before -> after
    const snapF7 = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    snapF7.catalog.providers = [
      { id: "acp-alpha", name: "Alpha Agent", available: true, signedOut: false, status: "ready", modelsStatus: "ok", models: [{ id: "alpha-m1", model: "alpha-m1", isDefault: true, defaultReasoningEffort: "low", efforts: ["low", "high"] }], error: null },
      { id: "acp-beta", name: "Beta Agent", available: true, signedOut: false, status: "ready", modelsStatus: "ok", models: [], error: null },
      { id: "acp-gamma", name: "Gamma Agent", available: true, signedOut: false, status: "ready", modelsStatus: "ok", models: [], error: null },
    ];
    const planRow = snapF7.rows.find((r) => r.key === "plan")!;
    planRow.warning = "Agent choice acp-alpha is inactive while quota policy is save_quota; list starts with acp-beta. acp-gamma is not_installed.";
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snapF7;
      if (name === "settings_preset_preview") {
        return {
          scope: { kind: "project", prefix: "SHOP" },
          revision: snapF7.revision,
          preset: "max-depth",
          shadowOn: false,
          quotaPolicy: "save_quota",
          providers: [{ id: "acp-alpha", available: true }],
          seats: [{
            key: "plan",
            label: "Planner",
            reviewer: false,
            current: { providerId: "acp-alpha", model: "alpha-m1", reasoningLevel: "low" },
            proposed: { providerId: "acp-alpha", model: "alpha-m1", reasoningLevel: "high" },
            changed: true,
            ticked: true,
            why: ["Uses acp-alpha"],
            listBefore: ["acp-beta", "acp-gamma"],
            listAfter: [{ provider: "acp-alpha", model: "alpha-m1", reasoningLevel: "high" }, "acp-beta", "acp-gamma"],
          }],
        };
      }
      return { kind: "ok", snapshot: snapF7, impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
    });
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    const { unmount } = render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );

    // F6: plain labels in row.warning
    const planCard = (await screen.findByText("Planner")).closest(".border-b") as HTMLElement;
    expect(within(planCard).getByText(/Alpha Agent is inactive/)).toBeInTheDocument();
    expect(within(planCard).queryByText(/acp-alpha|acp-beta|save_quota|not_installed/)).not.toBeInTheDocument();
    expect(within(planCard).getByText(/not installed/i)).toBeInTheDocument();

    // Small: "Change in Quota" meets 40px touch target
    expect(screen.getByRole("button", { name: "Change in Quota" }).className).toContain("min-h-10");

    // F7: open preset dialog and verify List before -> after with display names
    await user.click(screen.getByRole("button", { name: "Choose" }));
    await user.click(await screen.findByRole("button", { name: /Maximum depth/i }));
    expect(await screen.findByText(/List: Beta Agent, then Gamma Agent → Alpha Agent \(alpha-m1, high\), then Beta Agent, then Gamma Agent/)).toBeInTheDocument();
    expect(screen.queryByText(/acp-alpha/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    unmount();

    // F4: "Use default" raising overlap scrolls and focuses the challenge box
    const snapF4 = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    const bRow = snapF4.rows.find((r) => r.key === "build")!;
    bRow.source = "project";
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snapF4;
      return {
        kind: "preview",
        impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null },
        challenge: { token: "tok", reasons: ["Builder and Reviewer 1 provider lists overlap on codex."], suggestions: ["Pick another provider."], impactHash: "h" },
      };
    });
    const rF4 = render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const buildCard = (await screen.findByText("Builder")).closest(".border-b") as HTMLElement;
    await user.click(within(buildCard).getByRole("button", { name: /Use default:/ }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/overlap on Codex/i);
    await waitFor(() => {
      expect(scrollSpy).toHaveBeenCalled();
      expect(document.activeElement).toBe(alert);
    });
    rF4.unmount();

    // F5: model with efforts:[] shows only Default reasoning and existing saved "(unverified)" level
    const snapF5 = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    snapF5.catalog.providers = [
      { id: "acp-alpha", name: "Alpha Agent", available: true, signedOut: false, status: "ready", modelsStatus: "ok", models: [{ id: "alpha-m2", model: "alpha-m2", isDefault: true, defaultReasoningEffort: "", efforts: [] }], error: null },
    ];
    const bF5 = snapF5.rows.find((r) => r.key === "build")!;
    bF5.effective = { providerId: "acp-alpha", model: "alpha-m2", reasoningLevel: "high", entries: [{ provider: "acp-alpha", model: "alpha-m2", reasoningLevel: "high" }] };
    bF5.effectiveChain = [{ provider: "acp-alpha", model: "alpha-m2", reasoningLevel: "high" }];
    rpcCallMock.mockResolvedValue(snapF5);
    const rF5 = render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const buildCard5 = (await screen.findByText("Builder")).closest(".border-b") as HTMLElement;
    await user.click(within(buildCard5).getByRole("button", { name: "Edit" }));
    const levelSelect = await screen.findByLabelText("Reasoning level for Alpha Agent");
    const opts = within(levelSelect).getAllByRole("option").map((o) => o.textContent);
    expect(opts).toEqual(["Default reasoning", "high (unverified)"]);
    rF5.unmount();

    // F9 + plain save error: flipping a switch keeps focus on the switch when save succeeds
    const snapF9 = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snapF9;
      return { kind: "ok", snapshot: snapF9, impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
    });
    const rF9 = render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="reviews"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const sw = await screen.findByRole("switch", { name: "Run pull request work automatically" });
    sw.focus();
    await user.keyboard(" ");
    await waitFor(() => {
      expect(document.activeElement).toBe(sw);
    });
    // Small: Failed to fetch translates to plain message
    rpcCallMock.mockRejectedValueOnce(new Error("Failed to fetch"));
    await user.keyboard(" ");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn’t reach the server/i);
    rF9.unmount();
  });

  it("F3: shows pre-save separate-trial guidance with current shared count", async () => {
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    snap.trialSummary = { scope: "shared", trialId: 0, runs: 1, comparedRuns: 0 };
    const mRow = snap.rows.find((r) => r.key === "shadowMode")!;
    mRow.effective = "next";
    const pRow = snap.rows.find((r) => r.key === "shadowPrs")!;
    pRow.effective = 3;
    pRow.source = "shared";
    rpcCallMock.mockResolvedValue(snap);
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="trial"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    expect(await screen.findByRole("note")).toHaveTextContent(
      /This project shares 3 reviews\. To start a separate trial, first set Pull requests left for this project to 3 or more\. That adds project reviews and leaves the shared 3 available\. Or wait for the shared count to reach zero\./,
    );
  });

  it("R2-5, R1 design notes & Security-1: Show the new default updates revision and list, Quota source is min-h-10, Custom model ID has maxLength=200", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ revision: "rev_old" });
    const latest = makeSnapshot({ revision: "rev_new" });
    const latestPlan = latest.rows.find((r) => r.key === "plan")!;
    latestPlan.effective = { providerId: "claude-code", model: null, reasoningLevel: null, entries: null };
    latestPlan.effectiveChain = ["claude-code", "codex"];
    let applyCount = 0;
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      if (name === "settings_apply") {
        applyCount += 1;
        if (applyCount === 1) return { kind: "conflict", latest };
        return { kind: "ok", snapshot: latest, impact: { affectedProjects: [], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
      }
      return snap;
    });
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="providers" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const planCard = (await screen.findByText("Planner")).closest(".border-b") as HTMLElement;
    await user.click(within(planCard).getByRole("button", { name: "Edit" }));
    await user.click(await screen.findByRole("button", { name: "Move Codex up" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(await screen.findByRole("button", { name: "Show the new default" }));
    await user.click(screen.getByRole("button", { name: "Move Codex up" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      const calls = rpcCallMock.mock.calls.filter(([n]) => n === "settings_apply");
      expect(calls[0]![1].revision).toBe("rev_old");
      expect(calls[1]![1].revision).toBe("rev_new");
    });

    // Security-1 maxLength & Quota source min-h-10
    cleanup();
    const trialSnap = makeSnapshot();
    const shRow = trialSnap.rows.find((r) => r.key === "shadow")!;
    shRow.effective = { providerId: "claude-code", model: "opus", reasoningLevel: "high", entries: [{ provider: "claude-code", model: "opus", reasoningLevel: "high" }], shadowCustomModel: "" };
    rpcCallMock.mockResolvedValue(trialSnap);
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="trial" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const shadowRow = (await screen.findByText("Trial reviewer model")).closest("div.flex") as HTMLElement;
    await user.click(within(shadowRow).getByRole("button", { name: "Edit" }));
    const customInput = await screen.findByPlaceholderText(/Overrides the ordinary model/);
    expect(customInput).toHaveAttribute("maxlength", "200");
    const quotaSelect = screen.getByLabelText("Quota source for Claude Code");
    expect(quotaSelect.className).toContain("min-h-10");
  });

  it("R8-3 literal UI: off with Claude/opus/high/custom-sec-v1 and [Codex, Claude] allows clearing ID and editing Runs now; on clears lower ID", async () => {
    const user = userEvent.setup();
    const makeShadowSnap = (policy: "off" | "balanced") => {
      const s = makeSnapshot({ scope: { kind: "defaults" } });
      const qp = s.rows.find((r) => r.key === "quotaPolicy")!;
      qp.effective = policy;
      qp.default = policy;
      const sh = s.rows.find((r) => r.key === "shadow")!;
      sh.effective = {
        providerId: "claude-code",
        model: "opus",
        reasoningLevel: "high",
        entries: ["codex", "claude-code"],
        shadowCustomModel: "custom-sec-v1",
      };
      sh.default = sh.effective;
      sh.effectiveChain = ["codex", "claude-code"];
      return s;
    };

    const runCase = async (policy: "off" | "balanced", action: (u: ReturnType<typeof userEvent.setup>) => Promise<void>) => {
      cleanup();
      const s = makeShadowSnap(policy);
      const applies: unknown[] = [];
      rpcCallMock.mockImplementation(async (name: string, payload: unknown) => {
        if (name === "settings_read") return s;
        if (name === "settings_apply") {
          applies.push(payload);
          return { kind: "ok", snapshot: s, impact: { affectedProjects: [], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
        }
        return s;
      });
      render(
        <SettingsPage scope={{ kind: "defaults" }} section="trial" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
      );
      const shadowRow = (await screen.findByText("Trial reviewer model")).closest("div.flex") as HTMLElement;
      await user.click(within(shadowRow).getByRole("button", { name: "Edit" }));
      await action(user);
      await user.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(applies.length).toBe(1));
      return applies[0] as { change: { value: Record<string, unknown> } };
    };

    // Case A1 (off): clearing Custom model ID saves null immediately (never refills custom-sec-v1)
    const a1 = await runCase("off", async (u) => {
      const input = await screen.findByPlaceholderText(/Overrides the ordinary model/);
      expect(input).toHaveValue("custom-sec-v1");
      await u.clear(input);
      expect(input).toHaveValue("");
    });
    expect(a1.change.value.shadowCustomModel).toBeNull();
    expect(a1.change.value.entries).toEqual(["codex", "claude-code"]);

    // Case A2 (off): changing Runs now provider succeeds and retains Claude/opus/high as object
    const a2 = await runCase("off", async (u) => {
      const activeProv = await screen.findByLabelText("Active provider for Shadow security");
      await u.selectOptions(activeProv, "codex");
    });
    expect(a2.change.value.providerId).toBe("codex");
    expect(a2.change.value.shadowCustomModel).toBeNull();
    expect(a2.change.value.entries).toEqual(["codex", { provider: "claude-code", model: "opus", reasoningLevel: "high" }]);

    // Case A3 (off): changing Runs now model keeps custom ID and bare ref follows
    const a3 = await runCase("off", async (u) => {
      const activeModel = await screen.findByLabelText("Model for Claude Code (active)");
      await u.selectOptions(activeModel, "sonnet");
    });
    expect(a3.change.value.providerId).toBe("claude-code");
    expect(a3.change.value.model).toBe("sonnet");
    expect(a3.change.value.shadowCustomModel).toBe("custom-sec-v1");
    expect(a3.change.value.entries).toEqual(["codex", "claude-code"]);

    // Case A4 (off): changing Runs now reasoning level keeps custom ID and bare ref follows
    const a4 = await runCase("off", async (u) => {
      const activeLevel = await screen.findByLabelText("Reasoning level for Claude Code (active)");
      await u.selectOptions(activeLevel, "low");
    });
    expect(a4.change.value.reasoningLevel).toBe("low");
    expect(a4.change.value.shadowCustomModel).toBe("custom-sec-v1");
    expect(a4.change.value.entries).toEqual(["codex", "claude-code"]);

    // Case B (on): clearing lower Custom model ID saves null (never returns old ID)
    const b1 = await runCase("balanced", async (u) => {
      const input = await screen.findByPlaceholderText(/Overrides the ordinary model/);
      expect(input).toHaveValue("custom-sec-v1");
      await u.clear(input);
      expect(input).toHaveValue("");
    });
    expect(b1.change.value.shadowCustomModel).toBeNull();
    expect(b1.change.value.entries).toEqual(["codex", "claude-code"]);
  });

  it("QA F8 UI: marks unsupported permission modes on role cards, editor dropdowns, impact notice, and snapshot warnings, and shows unknown support", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    snap.catalog.providers = [
      { id: "acp-gamma", name: "Gamma Agent", available: true, signedOut: false, status: "ready", permissionModes: ["accept-edits", "full"], modelsStatus: "ok", models: [], error: null },
      { id: "codex", name: "Codex", available: true, signedOut: false, status: "ready", permissionModes: ["auto", "accept-edits", "full"], modelsStatus: "ok", models: [], error: null },
      { id: "acp-unknown", name: "Mystery Agent", available: true, signedOut: false, status: "ready", permissionModes: null, modelsStatus: "ok", models: [], error: null },
    ];
    const buildRow = snap.rows.find((r) => r.key === "build")!;
    buildRow.effective = { providerId: "acp-gamma", model: null, reasoningLevel: null, entries: ["acp-gamma", "codex"] };
    buildRow.effectiveChain = ["acp-gamma", "codex"];
    const qaRow = snap.rows.find((r) => r.key === "qa")!;
    qaRow.effective = { providerId: "acp-unknown", model: null, reasoningLevel: null, entries: ["acp-unknown"] };
    qaRow.effectiveChain = ["acp-unknown"];
    snap.warnings = ['Builder: Gamma Agent does not support "Ask first" (supports: Accept edits, Full access).'];
    rpcCallMock.mockResolvedValue(snap);
    render(
      <SettingsPage scope={{ kind: "project", prefix: "SHOP" }} section="providers" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    // Snapshot warning banner rendered on screen.
    expect(await screen.findByRole("note")).toHaveTextContent(/Gamma Agent does not support "Ask first"/);
    // Role card marks incompatible provider chip and shows remedy.
    const buildCard = screen.getByText("Builder").closest(".border-b") as HTMLElement;
    expect(within(buildCard).getByText(/no .Ask first./i)).toBeInTheDocument();
    expect(within(buildCard).getByText(/Pick a different provider, or change permissions in Machines and permissions\./)).toBeInTheDocument();
    // Role card shows unknown permission support explicitly.
    const qaCard = screen.getByText("QA").closest(".border-b") as HTMLElement;
    expect(within(qaCard).getByText(/Mystery Agent: permission support unknown\. Start may fail\./)).toBeInTheDocument();
    // Editor dropdown marks unsupported provider and shows note under the select.
    await user.click(within(buildCard).getByRole("button", { name: "Edit" }));
    const prov1 = await screen.findByLabelText("Provider 1 for Builder");
    expect(within(prov1).getByRole("option", { name: /Gamma Agent.*no "Ask first"/ })).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).getByText(/Gamma Agent does not support "Ask first"/)).toBeInTheDocument();

    // Tightening notice includes impact.warnings immediately after save.
    cleanup();
    const tightSnap = makeSnapshot({ scope: { kind: "defaults" } });
    const permRow = tightSnap.rows.find((r) => r.key === "agentPermissions")!;
    permRow.effective = "full";
    const afterTight = makeSnapshot({ scope: { kind: "defaults" } });
    afterTight.rows.find((r) => r.key === "agentPermissions")!.effective = "auto";
    afterTight.warnings = ['Defaults · Builder: Gamma Agent does not support "Ask first" (supports: Accept edits, Full access).'];
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return tightSnap;
      return {
        kind: "ok",
        snapshot: afterTight,
        impact: {
          affectedProjects: ["SHOP"],
          unchangedProjects: [],
          displacedChoices: [],
          warnings: ['Defaults · Builder: Gamma Agent does not support "Ask first" (supports: Accept edits, Full access).'],
          overlaps: [],
          trialChange: null,
        },
      };
    });
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="machines" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const permSelect = await screen.findByLabelText("Agent permissions");
    await user.selectOptions(permSelect, "auto");
    expect(await screen.findByRole("status")).toHaveTextContent(/Gamma Agent does not support "Ask first"/);
  });

  it("QA F3 UI: typing inherited 3 on Pull requests left pins 3 for the project without changing shared 3, while tabbing without typing saves nothing", async () => {
    const user = userEvent.setup();
    let snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    snap.trialSummary = { scope: "shared", trialId: 0, runs: 1, comparedRuns: 0 };
    snap.rows.find((r) => r.key === "shadowMode")!.effective = "next";
    const prsRow = snap.rows.find((r) => r.key === "shadowPrs")!;
    prsRow.effective = 3;
    prsRow.default = 3;
    prsRow.source = "shared";
    const applies: Array<{ change: Record<string, unknown> }> = [];
    rpcCallMock.mockImplementation(async (name: string, payload: { change: Record<string, unknown> }) => {
      if (name === "settings_read") return snap;
      if (name === "settings_apply") {
        applies.push(payload);
        if (payload.change.key === "shadowPrs" && payload.change.value === 3) {
          const next = structuredClone(snap);
          next.trialSummary = { scope: "private", trialId: 1, runs: 0, comparedRuns: 0 };
          const r = next.rows.find((x) => x.key === "shadowPrs")!;
          r.effective = 3;
          r.source = "project";
          snap = next;
          return { kind: "ok", snapshot: next, impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: "SHOP switches from the shared trial to its own private trial with 3 pull request(s) left." } };
        }
        if (payload.change.key === "shadowBlocks" && payload.change.value === true) {
          const next = structuredClone(snap);
          const b = next.rows.find((x) => x.key === "shadowBlocks")!;
          b.effective = true;
          b.source = "project";
          snap = next;
          return { kind: "ok", snapshot: next, impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
        }
      }
      return snap;
    });

    render(
      <SettingsPage scope={{ kind: "project", prefix: "SHOP" }} section="trial" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const input = await screen.findByLabelText("Pull requests left");
    expect(input).toHaveValue(3);
    // Focus and leave without typing -> saves nothing.
    await user.click(input);
    await user.tab();
    expect(applies).toHaveLength(0);
    // Type 3 over existing 3 and press Enter -> explicitly pins 3 for SHOP!
    await user.click(input);
    await user.clear(input);
    await user.type(input, "3{Enter}");
    await waitFor(() => expect(applies).toHaveLength(1));
    expect(applies[0]!.change).toEqual({ kind: "set", key: "shadowPrs", value: 3 });
    expect(await screen.findByText(/uses its own private trial/i)).toBeInTheDocument();
    const prsRowEl = input.closest("[data-setting-row='shadowPrs']") as HTMLElement;
    expect(within(prsRowEl).getByText("Set for Storefront")).toBeInTheDocument();
    // Now enabling shadowBlocks succeeds cleanly.
    const sw = screen.getByRole("switch", { name: "Its changes hold the pull request" });
    await user.click(sw);
    await waitFor(() => expect(applies).toHaveLength(2));
    expect(applies[1]!.change).toEqual({ kind: "set", key: "shadowBlocks", value: true });
  });

  it("F9: keeps focus on machine checkbox, quota radio after arrow key, and origin control after Save anyway", async () => {
    const user = userEvent.setup();

    // (a) Machine checkbox keeps focus on the exact toggled checkbox after save settles.
    let mSnap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    rpcCallMock.mockImplementation(async (name: string, payload: { change?: { value?: string[] } }) => {
      if (name === "settings_read") return mSnap;
      const next = structuredClone(mSnap);
      const row = next.rows.find((r) => r.key === "machinePool")!;
      row.effective = payload.change?.value ?? [];
      row.source = "project";
      mSnap = next;
      return { kind: "ok", snapshot: next, impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
    });
    render(
      <SettingsPage scope={{ kind: "project", prefix: "SHOP" }} section="machines" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const buildBoxCb = await screen.findByRole("checkbox", { name: "Build box" });
    buildBoxCb.focus();
    await user.keyboard(" ");
    await waitFor(() => expect(document.activeElement).toBe(buildBoxCb));
    cleanup();

    // (b) Quota radio arrow key keeps focus on the newly selected quota choice after save settles.
    let qSnap = makeSnapshot({ scope: { kind: "defaults" } });
    qSnap.rows.find((r) => r.key === "quotaPolicy")!.effective = "off";
    rpcCallMock.mockImplementation(async (name: string, payload: { change?: { value?: string } }) => {
      if (name === "settings_read") return qSnap;
      if (name === "settings_quota") return { hostId: "h1", hostName: "Workshop", observedAtMs: Date.now(), checking: false, providers: [], error: null };
      const next = structuredClone(qSnap);
      next.rows.find((r) => r.key === "quotaPolicy")!.effective = payload.change?.value ?? "off";
      qSnap = next;
      return { kind: "ok", snapshot: next, impact: { affectedProjects: [], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
    });
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="quota" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const offRadio = await screen.findByRole("radio", { name: /Always use the first choice/i });
    const orderedRadio = screen.getByRole("radio", { name: /Go in order/i });
    offRadio.focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(orderedRadio).toBeChecked());
    await waitFor(() => expect(document.activeElement).toBe(orderedRadio));
    cleanup();

    // (c) "Save anyway" on confirmation restores focus to the control that opened it (or nearest surviving control in that row).
    let cSnap = makeSnapshot({ scope: { kind: "defaults" } });
    cSnap.rows.find((r) => r.key === "quotaPolicy")!.effective = "off";
    let callNum = 0;
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return cSnap;
      if (name === "settings_quota") return { hostId: "h1", hostName: "Workshop", observedAtMs: Date.now(), checking: false, providers: [], error: null };
      callNum += 1;
      if (callNum === 1) {
        return {
          kind: "preview",
          impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null },
          challenge: { token: "tok-q", reasons: ["Builder and Reviewer 1 share Codex."], suggestions: ["Pick another provider."], impactHash: "h" },
        };
      }
      const next = structuredClone(cSnap);
      next.rows.find((r) => r.key === "quotaPolicy")!.effective = "balanced";
      cSnap = next;
      return { kind: "ok", snapshot: next, impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
    });
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="quota" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const offR = await screen.findByRole("radio", { name: /Always use the first choice/i });
    const ordR = screen.getByRole("radio", { name: /Go in order/i });
    offR.focus();
    await user.click(ordR);
    const saveAnyway = await screen.findByRole("button", { name: "Save anyway" });
    await user.click(saveAnyway);
    await waitFor(() => expect(ordR).toBeChecked());
    await waitFor(() => expect(document.activeElement).toBe(ordR));
  });

  it("R9-1 UI: editing reasoning level on a lower row following Runs now keeps the followed model (sonnet, never opus)", async () => {
    const user = userEvent.setup();
    const s = makeSnapshot({ scope: { kind: "defaults" } });
    s.rows.find((r) => r.key === "quotaPolicy")!.effective = "off";
    s.rows.find((r) => r.key === "quotaPolicy")!.default = "off";
    const sh = s.rows.find((r) => r.key === "shadow")!;
    sh.effective = {
      providerId: "claude-code",
      model: "opus",
      reasoningLevel: "high",
      entries: ["codex", "claude-code"],
      shadowCustomModel: "custom-sec-v1",
    };
    sh.default = sh.effective;
    sh.effectiveChain = ["codex", "claude-code"];
    const applies: Array<{ change: { value: Record<string, unknown> } }> = [];
    rpcCallMock.mockImplementation(async (name: string, payload: { change: { value: Record<string, unknown> } }) => {
      if (name === "settings_read") return s;
      if (name === "settings_apply") {
        applies.push(payload);
        return { kind: "ok", snapshot: s, impact: { affectedProjects: [], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
      }
      return s;
    });
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="trial" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const shadowRow = (await screen.findByText("Trial reviewer model")).closest("div.flex") as HTMLElement;
    await user.click(within(shadowRow).getByRole("button", { name: "Edit" }));
    const activeModel = await screen.findByLabelText("Model for Claude Code (active)");
    await user.selectOptions(activeModel, "sonnet");
    const lowerModel = screen.getByLabelText("Model for Claude Code");
    expect(lowerModel).toHaveValue("sonnet");
    const lowerLevel = screen.getByLabelText("Reasoning level for Claude Code");
    await user.selectOptions(lowerLevel, "low");
    // Model must remain sonnet — never revert to opus!
    expect(lowerModel).toHaveValue("sonnet");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(applies).toHaveLength(1));
    expect(applies[0]!.change.value.model).toBe("sonnet");
    expect(applies[0]!.change.value.shadowCustomModel).toBe("custom-sec-v1");
    expect(applies[0]!.change.value.entries).toEqual(["codex", { provider: "claude-code", model: "sonnet", reasoningLevel: "low" }]);
  });

  it("QA R11: add+pick provider and remove-only+add+pick omit undefined keys (pass strict RPC JSON check) on defaults and project, and unexpected RPC errors show once plainly", async () => {
    const user = userEvent.setup();

    for (const scope of [{ kind: "defaults" as const }, { kind: "project" as const, prefix: "SHOP" }]) {
      // 1. Add a row and pick a different provider
      cleanup();
      const s = makeSnapshot({ scope });
      const applies: Array<{ change: { value: { draftRows: Array<Record<string, unknown>>; entries: unknown } } }> = [];
      rpcCallMock.mockImplementation(async (name: string, payload: { change: { value: { draftRows: Array<Record<string, unknown>>; entries: unknown } } }) => {
        if (name === "settings_read") return s;
        if (name === "settings_apply") {
          applies.push(payload);
          return { kind: "ok", snapshot: s, impact: { affectedProjects: [], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
        }
        return s;
      });
      render(
        <SettingsPage scope={scope} section="providers" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
      );
      const qaCard = (await screen.findByText("QA")).closest(".border-b") as HTMLElement;
      await user.click(within(qaCard).getByRole("button", { name: "Edit" }));
      await user.click(await screen.findByRole("button", { name: "+ Add provider" }));
      const row2 = screen.getByLabelText("Provider 2 for QA");
      await user.selectOptions(row2, "acp-antigravity");
      await user.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(applies).toHaveLength(1));
      expect("originIndex" in applies[0]!.change.value.draftRows[1]!).toBe(false);
      expect(applies[0]!.change.value.entries).toEqual(["codex", "acp-antigravity"]);

      // 2. Remove the only row, add one, and pick a provider
      cleanup();
      applies.length = 0;
      const s2 = makeSnapshot({ scope });
      s2.rows.find((r) => r.key === "shadow")!.effective = { providerId: "ghost-ai", model: null, reasoningLevel: null, entries: ["ghost-ai"] };
      s2.rows.find((r) => r.key === "shadow")!.effectiveChain = ["ghost-ai"];
      rpcCallMock.mockImplementation(async (name: string, payload: { change: { value: { draftRows: Array<Record<string, unknown>>; entries: unknown } } }) => {
        if (name === "settings_read") return s2;
        if (name === "settings_apply") {
          applies.push(payload);
          return { kind: "ok", snapshot: s2, impact: { affectedProjects: [], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
        }
        return s2;
      });
      render(
        <SettingsPage scope={scope} section="trial" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
      );
      const shadowRow = (await screen.findByText("Trial reviewer model")).closest("div.flex") as HTMLElement;
      await user.click(within(shadowRow).getByRole("button", { name: "Edit" }));
      await user.click(await screen.findByRole("button", { name: "Remove ghost-ai" }));
      await user.click(screen.getByRole("button", { name: "+ Add provider" }));
      const row1 = screen.getByLabelText("Provider 1 for Shadow security");
      await user.selectOptions(row1, "acp-antigravity");
      await user.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(applies).toHaveLength(1));
      expect("originIndex" in applies[0]!.change.value.draftRows[0]!).toBe(false);
      expect(applies[0]!.change.value.entries).toEqual(["acp-antigravity"]);
    }

    // 3. Unexpected RPC JSON error shows ONE plain message inside the dialog, NOT duplicated on the page
    cleanup();
    const s3 = makeSnapshot({ scope: { kind: "defaults" } });
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return s3;
      if (name === "settings_apply") throw new Error("rpc input at $input.change.value.draftRows[1].originIndex is not a JSON value");
      return s3;
    });
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="providers" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const qaCard3 = (await screen.findByText("QA")).closest(".border-b") as HTMLElement;
    await user.click(within(qaCard3).getByRole("button", { name: "Edit" }));
    await user.click(await screen.findByRole("button", { name: "+ Add provider" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    const alerts = await screen.findAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent(/The change wasn’t saved because of a problem sending it to the server/i);
    expect(alerts[0]).not.toHaveTextContent(/originIndex|\$input|rpc input/i);
  });

  it("SF-56: All projects shows Quota left with machine picker while only Who would start now needs a project", async () => {
    const snap = makeSnapshot({ scope: { kind: "defaults" } });
    rpcCallMock.mockImplementation(async (name: string, payload?: { hostId?: string }) => {
      if (name === "settings_read") return snap;
      if (name === "settings_quota") {
        const hid = payload?.hostId ?? "h1";
        return {
          hostId: hid,
          hostName: hid === "h2" ? "Build box" : "Workshop",
          observedAtMs: Date.parse("2027-01-01T12:00:00Z"),
          checking: false,
          providers: [
            {
              providerId: "claude-code",
              providerName: "Claude Code",
              status: "ok",
              freshness: "fresh",
              observedAtMs: Date.parse("2027-01-01T12:00:00Z"),
              ageMs: 2_000,
              remainingPercent: hid === "h2" ? 40 : 80,
              windows: [{ label: "Weekly limit", usedPercent: hid === "h2" ? 60 : 20, remainingPercent: hid === "h2" ? 40 : 80, resetsAtMs: null, durationHours: 168, scope: "global", modelScope: null }],
              reasons: ["ok"],
              sharedWithHosts: [],
              note: null,
              canRetry: false,
            },
          ],
          error: null,
        };
      }
      throw new Error(`unexpected ${name}`);
    });
    render(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="quota"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    expect(await screen.findByText("80% left")).toBeInTheDocument();
    expect(screen.getByLabelText("Quota machine")).toHaveValue("h1");
    expect(screen.getByText(/Pick a project to see who would start now/i)).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Quota machine"), "h2");
    expect(await screen.findByText("40% left")).toBeInTheDocument();
  });

  it("SF-56: slow machine keeps fast machine and Who would start now unblocked, keeps last good reading with age, and shows Check again only where retrying helps", async () => {
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    let resolveSlowQuota!: (value: unknown) => void;
    const slowQuotaPromise = new Promise((resolve) => { resolveSlowQuota = resolve; });

    rpcCallMock.mockImplementation(async (name: string, payload?: { hostId?: string; startReads?: boolean }) => {
      if (name === "settings_read") return snap;
      if (name === "settings_now") {
        return {
          ...makeNowData(),
          hostId: "h1",
          checkingHostIds: payload?.startReads === false ? [] : ["h2"],
          providers: [
            {
              providerId: "claude-code",
              providerName: "Claude Code",
              status: "ok",
              freshness: "stale",
              observedAtMs: Date.parse("2027-01-01T11:58:00Z"),
              ageMs: 120_000,
              remainingPercent: 72,
              windows: [{ label: "Weekly limit", usedPercent: 28, remainingPercent: 72, resetsAtMs: null, durationHours: 168, scope: "global", modelScope: null }],
              reasons: ["ok", "usage_timeout"],
              sharedWithHosts: [],
              note: "Refresh was too slow. Showing last reading (2m ago), not current.",
              checking: false,
              reused: true,
              canRetry: true,
              liveReason: "usage_timeout",
            },
            {
              providerId: "acp-grok",
              providerName: "Grok",
              status: "unsupported",
              freshness: "fresh",
              observedAtMs: Date.parse("2027-01-01T12:00:00Z"),
              ageMs: 1_000,
              remainingPercent: null,
              windows: [],
              reasons: ["unsupported_usage"],
              sharedWithHosts: [],
              note: "Grok doesn't report quota here.",
              checking: false,
              reused: false,
              canRetry: false,
            },
            {
              providerId: "acp-cursor",
              providerName: "Cursor",
              status: "signed_out",
              freshness: "fresh",
              observedAtMs: Date.parse("2027-01-01T12:00:00Z"),
              ageMs: 1_000,
              remainingPercent: null,
              windows: [],
              reasons: ["unauthenticated"],
              sharedWithHosts: [],
              note: "Signed out on Workshop.",
              checking: false,
              reused: false,
              canRetry: false,
            },
          ],
        };
      }
      if (name === "settings_quota" && payload?.hostId === "h2") {
        return slowQuotaPromise;
      }
      throw new Error(`unexpected ${name}`);
    });

    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="quota"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );

    // Fast machine's readings and Who would start now appear immediately while h2 is still pending.
    expect(await screen.findByText("72% left")).toBeInTheDocument();
    expect(screen.getByText("Not current")).toBeInTheDocument();
    expect(screen.getByText(/Refresh was too slow/i)).toBeInTheDocument();
    expect(screen.getByText("Who would start now in Storefront")).toBeInTheDocument();

    // Grok (unsupported) and Cursor (signed out) must NOT have Check again buttons inside their rows; Claude (reused after timeout) DOES.
    const grokRow = screen.getByText("Grok").closest(".p-4") as HTMLElement;
    const cursorRow = screen.getByText("Cursor").closest(".p-4") as HTMLElement;
    const claudeRow = screen.getByText("Claude Code").closest(".p-4") as HTMLElement;
    expect(within(grokRow).queryByRole("button", { name: "Check again" })).toBeNull();
    expect(within(cursorRow).queryByRole("button", { name: "Check again" })).toBeNull();
    expect(within(claudeRow).getByRole("button", { name: "Check again" })).toBeInTheDocument();

    // Resolve slow machine and ensure it never crashed or blocked.
    resolveSlowQuota({
      hostId: "h2",
      hostName: "Build box",
      observedAtMs: Date.parse("2027-01-01T12:00:14Z"),
      checking: false,
      providers: [],
      error: null,
    });
    await waitFor(() => expect(screen.getByText("72% left")).toBeInTheDocument());
  });

  it("SF-56: hides Check again completely when every provider is unsupported or signed out", async () => {
    const snap = makeSnapshot({ scope: { kind: "defaults" } });
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      if (name === "settings_quota") {
        return {
          hostId: "h1",
          hostName: "Workshop",
          observedAtMs: Date.parse("2027-01-01T12:00:00Z"),
          checking: false,
          providers: [
            {
              providerId: "acp-grok",
              providerName: "Grok",
              status: "unsupported",
              freshness: "fresh",
              observedAtMs: Date.parse("2027-01-01T12:00:00Z"),
              ageMs: 1_000,
              remainingPercent: null,
              windows: [],
              reasons: ["unsupported_usage"],
              sharedWithHosts: [],
              note: "Grok doesn't report quota here.",
              canRetry: false,
            },
            {
              providerId: "acp-cursor",
              providerName: "Cursor",
              status: "signed_out",
              freshness: "fresh",
              observedAtMs: Date.parse("2027-01-01T12:00:00Z"),
              ageMs: 1_000,
              remainingPercent: null,
              windows: [],
              reasons: ["unauthenticated"],
              sharedWithHosts: [],
              note: "Signed out on Workshop.",
              canRetry: false,
            },
          ],
          error: null,
        };
      }
      throw new Error(`unexpected ${name}`);
    });
    render(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="quota"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    expect(await screen.findByText(/Grok doesn't report quota here/i)).toBeInTheDocument();
    expect(screen.getByText(/Signed out on Workshop/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it("SF-56 R2: shows newer settings_now over older hostQuota, recomputes age over time, marks Not current while checking, and never sticks Checking…", async () => {
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    const t0 = Date.parse("2027-01-02T12:00:00Z");
    let nowObservedAt = t0;
    let nowRemaining = 80;
    let resolveHostB!: (v: unknown) => void;
    let resolveLoadNowB!: (v: unknown) => void;
    let settingsNowCalls = 0;

    rpcCallMock.mockImplementation(async (name: string, payload?: { hostId?: string; startReads?: boolean }) => {
      if (name === "settings_read") return snap;
      if (name === "settings_quota" && payload?.hostId === "h1") {
        return {
          hostId: "h1",
          hostName: "Workshop",
          observedAtMs: t0,
          checking: false,
          providers: [
            {
              providerId: "claude-code",
              providerName: "Claude Code",
              status: "ok",
              freshness: "fresh",
              observedAtMs: t0,
              ageMs: 1_000,
              remainingPercent: 80,
              windows: [{ label: "Weekly limit", usedPercent: 20, remainingPercent: 80, resetsAtMs: null, durationHours: 168, scope: "global", modelScope: null }],
              reasons: ["ok"],
              sharedWithHosts: [],
              note: null,
              canRetry: false,
            },
          ],
          error: null,
        };
      }
      if (name === "settings_quota" && payload?.hostId === "h2") {
        return new Promise((resolve) => { resolveHostB = resolve; });
      }
      if (name === "settings_now") {
        settingsNowCalls += 1;
        if (payload?.hostId === "h2" && payload?.startReads !== false) {
          return new Promise((resolve) => { resolveLoadNowB = resolve; });
        }
        return {
          ...makeNowData(),
          hostId: payload?.hostId ?? "h1",
          observedAtMs: nowObservedAt,
          checkingHostIds: payload?.startReads === false ? [] : (settingsNowCalls === 1 ? ["h1", "h2"] : []),
          providers: [
            {
              providerId: "claude-code",
              providerName: "Claude Code",
              status: "ok",
              freshness: "fresh",
              observedAtMs: nowObservedAt,
              ageMs: 1_000,
              remainingPercent: nowRemaining,
              windows: [{ label: "Weekly limit", usedPercent: 100 - nowRemaining, remainingPercent: nowRemaining, resetsAtMs: null, durationHours: 168, scope: "global", modelScope: null }],
              reasons: ["ok"],
              sharedWithHosts: [],
              note: null,
              canRetry: false,
            },
          ],
        };
      }
      throw new Error(`unexpected ${name}`);
    });

    const { rerender } = render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="quota"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    expect(await screen.findByText("80% left")).toBeInTheDocument();

    // Reviewer 2 #4 / Reviewer 1 #3: switch section and return when server has a newer 5% reading -> MUST show 5%, never stale 80%.
    rerender(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="providers"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    nowObservedAt = t0 + 60_000;
    nowRemaining = 5;
    rerender(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="quota"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    expect(await screen.findByText("5% left")).toBeInTheDocument();
    expect(screen.queryByText("80% left")).toBeNull();

    // Reviewer 2 #5 / Reviewer 1 #4: switch to h2 while h2's quota check is pending; h2 finishes while loadNow is in flight.
    // "Checking…" MUST clear once all requests finish!
    await userEvent.selectOptions(screen.getByLabelText("Quota machine"), "h2");
    resolveHostB({
      hostId: "h2",
      hostName: "Build box",
      observedAtMs: t0 + 61_000,
      checking: false,
      providers: [
        {
          providerId: "claude-code",
          providerName: "Claude Code",
          status: "ok",
          freshness: "fresh",
          observedAtMs: t0 + 61_000,
          ageMs: 1_000,
          remainingPercent: 45,
          windows: [{ label: "Weekly limit", usedPercent: 55, remainingPercent: 45, resetsAtMs: null, durationHours: 168, scope: "global", modelScope: null }],
          reasons: ["ok"],
          sharedWithHosts: [],
          note: null,
          canRetry: false,
        },
      ],
      error: null,
    });
    await waitFor(() => expect(screen.getByText("45% left")).toBeInTheDocument());
    resolveLoadNowB({
      ...makeNowData(),
      hostId: "h2",
      observedAtMs: t0 + 61_000,
      checkingHostIds: [],
      providers: [
        {
          providerId: "claude-code",
          providerName: "Claude Code",
          status: "ok",
          freshness: "fresh",
          observedAtMs: t0 + 61_000,
          ageMs: 1_000,
          remainingPercent: 45,
          windows: [{ label: "Weekly limit", usedPercent: 55, remainingPercent: 45, resetsAtMs: null, durationHours: 168, scope: "global", modelScope: null }],
          reasons: ["ok"],
          sharedWithHosts: [],
          note: null,
          canRetry: false,
        },
      ],
    });
    await waitFor(() => {
      const btn = screen.getByRole("button", { name: "Check again" });
      expect(btn).not.toBeDisabled();
    });
  });

  it("SF-56 R2: unknown row says what happened and states the rule once (no duplication)", async () => {
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      if (name === "settings_now") {
        return {
          ...makeNowData(),
          checkingHostIds: [],
          providers: [
            {
              providerId: "acp-opencode",
              providerName: "OpenCode",
              status: "unknown",
              freshness: "fresh",
              observedAtMs: Date.parse("2027-01-01T12:00:00Z"),
              ageMs: 1_000,
              remainingPercent: null,
              windows: [],
              reasons: ["missing_provider"],
              sharedWithHosts: [],
              note: "OpenCode doesn't report its quota right now.",
              canRetry: false,
            },
          ],
        };
      }
      throw new Error(`unexpected ${name}`);
    });
    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="quota"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );
    const line = await screen.findByText(/OpenCode doesn't report its quota right now/i);
    const matches = (line.textContent ?? "").match(/Treated as having enough/g) ?? [];
    expect(matches).toHaveLength(1);
  });

  it("SF-56 R2: marks kept reading Not current with updated age after time passes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const base = Date.parse("2027-01-02T12:00:00Z");
      vi.setSystemTime(base);
      const snap = makeSnapshot({ scope: { kind: "defaults" } });
      rpcCallMock.mockImplementation(async (name: string) => {
        if (name === "settings_read") return snap;
        if (name === "settings_quota") {
          return {
            hostId: "h1",
            hostName: "Workshop",
            observedAtMs: base,
            checking: false,
            providers: [
              {
                providerId: "claude-code",
                providerName: "Claude Code",
                status: "ok",
                freshness: "fresh",
                observedAtMs: base,
                ageMs: 1_000,
                remainingPercent: 80,
                windows: [{ label: "Weekly limit", usedPercent: 20, remainingPercent: 80, resetsAtMs: null, durationHours: 168, scope: "global", modelScope: null }],
                reasons: ["ok"],
                sharedWithHosts: [],
                note: null,
                canRetry: false,
              },
            ],
            error: null,
          };
        }
        throw new Error(`unexpected ${name}`);
      });
      render(
        <SettingsPage
          scope={{ kind: "defaults" }}
          section="quota"
          onSelectScope={vi.fn()}
          onSelectSection={vi.fn()}
          onBackToBoard={vi.fn()}
          onNewFactory={vi.fn()}
        />,
      );
      expect(await screen.findByText("Checked just now")).toBeInTheDocument();
      expect(screen.queryByText("Not current")).toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(45_000);
      });
      // The 10s clock tick fires at 40s, updating age past the 30s fresh boundary.
      expect(await screen.findByText(/Checked 4\ds ago/)).toBeInTheDocument();
      expect(screen.getByText("Not current")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("SF-50: Risk reviewer is editable under Main agents", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "defaults" } });
    snap.rows.push({
      key: "risk",
      section: "providers",
      label: "Risk reviewer",
      explanation: "Rates merge risk.",
      effective: { providerId: "codex", model: null, reasoningLevel: null, entries: ["codex"] },
      default: { providerId: "codex", model: null, reasoningLevel: null, entries: ["codex"] },
      source: "default",
      allowedActions: ["edit"],
      warning: null,
      affectedProjects: ["SHOP"],
    });
    rpcCallMock.mockResolvedValue(snap);
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="providers" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const riskCard = (await screen.findByText("Risk reviewer")).closest(".border-b") as HTMLElement;
    await user.click(within(riskCard).getByRole("button", { name: "Edit" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("Risk reviewer default");
  });

  it("SF-50: Default reasoning stays selected and recognized model alias displays its catalog id", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "defaults" } });
    snap.catalog.providers = [
      {
        id: "claude-code",
        name: "Claude Code",
        available: true,
        signedOut: false,
        status: "ready",
        modelsStatus: "ok",
        models: [{ id: "catalog-opus", model: "opus", isDefault: true, defaultReasoningEffort: "high", efforts: ["low", "high"] }],
        error: null,
      },
    ];
    const lead = snap.rows.find((r) => r.key === "lead")!;
    lead.effective = { providerId: "claude-code", model: "opus", reasoningLevel: "high", entries: [{ provider: "claude-code", model: "opus", reasoningLevel: "high" }] };
    lead.effectiveChain = [{ provider: "claude-code", model: "opus", reasoningLevel: "high" }];
    const applies: Array<{ change: { value: { model: string | null; reasoningLevel: string | null } } }> = [];
    rpcCallMock.mockImplementation(async (name: string, payload: { change: { value: { model: string | null; reasoningLevel: string | null } } }) => {
      if (name === "settings_read") return snap;
      if (name === "settings_apply") {
        applies.push(payload);
        return { kind: "ok", snapshot: snap, impact: { affectedProjects: [], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
      }
      return snap;
    });
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="providers" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const leadCard = (await screen.findByText("Lead")).closest(".border-b") as HTMLElement;
    await user.click(within(leadCard).getByRole("button", { name: "Edit" }));
    const modelSelect = await screen.findByLabelText("Model for Claude Code") as HTMLSelectElement;
    expect(modelSelect.value).toBe("catalog-opus");
    const levelSelect = screen.getByLabelText("Reasoning level for Claude Code") as HTMLSelectElement;
    expect(within(levelSelect).getByRole("option", { name: "Default reasoning (high)" })).toBeInTheDocument();
    await user.selectOptions(levelSelect, "");
    expect(levelSelect.value).toBe("");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(applies).toHaveLength(1));
    expect(applies[0]!.change.value.model).toBe("opus");
    expect(applies[0]!.change.value.reasoningLevel).toBeNull();
  });

  it("SF-50: failed quota check reports Unknown and failure once, and advances age while open", async () => {
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    const nowData = makeNowData();
    nowData.providers = [
      {
        providerId: "claude-code",
        providerName: "Claude Code",
        status: "error",
        freshness: "fresh",
        observedAtMs: Date.now() - 1000,
        ageMs: 1000,
        remainingPercent: null,
        windows: [],
        reasons: ["usage_error"],
        sharedWithHosts: [],
        note: "Treated as having enough.",
      },
    ];
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      if (name === "settings_now") return nowData;
      return snap;
    });
    render(
      <SettingsPage scope={{ kind: "project", prefix: "SHOP" }} section="quota" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const errText = await screen.findByText(/Couldn’t check Claude Code’s quota\./);
    expect(errText).toHaveTextContent("Unknown");
    expect(errText.textContent?.match(/Treated as having enough/g)).toHaveLength(1);
    expect(screen.getByText("Checked just now")).toBeInTheDocument();
  });

  it("SF-50: quota reading age ticks forward while the page stays open", async () => {
    vi.useFakeTimers();
    try {
      const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
      const nowData = makeNowData();
      nowData.providers = [
        {
          providerId: "codex",
          providerName: "Codex",
          status: "ok",
          freshness: "fresh",
          observedAtMs: Date.now() - 1000,
          ageMs: 1000,
          remainingPercent: 80,
          windows: [{ label: "5-hour limit", usedPercent: 20, remainingPercent: 80, resetsAtMs: null, durationHours: 5, scope: "global", modelScope: null }],
          reasons: [],
          sharedWithHosts: [],
          note: null,
        },
      ];
      rpcCallMock.mockImplementation(async (name: string) => {
        if (name === "settings_read") return snap;
        if (name === "settings_now") return nowData;
        return snap;
      });
      render(
        <SettingsPage scope={{ kind: "project", prefix: "SHOP" }} section="quota" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
      );
      await vi.waitFor(() => {
        expect(screen.getByText("Checked just now")).toBeInTheDocument();
      });
      await act(async () => {});
      await act(async () => {
        vi.advanceTimersByTime(65_000);
      });
      expect(screen.getByText("Checked 1 min ago")).toBeInTheDocument();
      expect(screen.getByText("May have changed")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("SF-56 QA: rejected settings_quota clears Checking…, replaces still checking, enables Check again, and retries once on online", async () => {
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    let failFirst = true;
    let quotaCalls = 0;
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      if (name === "settings_now") {
        return {
          ...makeNowData(),
          hostId: "h1",
          checkingHostIds: failFirst ? ["h1"] : [],
          providers: [
            {
              providerId: "claude-code",
              providerName: "Claude Code",
              status: failFirst ? "unknown" : "ok",
              freshness: failFirst ? "unavailable" : "fresh",
              observedAtMs: failFirst ? null : Date.parse("2027-01-02T12:00:00Z"),
              ageMs: failFirst ? null : 1_000,
              remainingPercent: failFirst ? null : 64,
              windows: failFirst
                ? []
                : [{ label: "Weekly limit", usedPercent: 36, remainingPercent: 64, resetsAtMs: null, durationHours: 168, scope: "global", modelScope: null }],
              reasons: failFirst ? ["missing_usage"] : ["ok"],
              sharedWithHosts: [],
              note: failFirst ? "Checking quota…" : null,
              checking: failFirst,
              canRetry: !failFirst,
            },
          ],
          roles: [
            {
              role: "build",
              label: "Builder",
              outcome: "start",
              providerId: "claude-code",
              providerName: "Claude Code",
              model: "opus",
              reasoningLevel: "high",
              hostId: "h1",
              hostName: "Workshop",
              quotaSource: null,
              reason: failFirst
                ? "First choice; unknown quota (still checking; a real start waits up to 5 s, then treats quota as unknown)."
                : "First choice; 64% left.",
              remedy: null,
              ageMs: null,
            },
          ],
        };
      }
      if (name === "settings_quota") {
        quotaCalls += 1;
        if (failFirst) {
          throw new Error("Failed to fetch");
        }
        return {
          hostId: "h1",
          hostName: "Workshop",
          observedAtMs: Date.parse("2027-01-02T12:00:00Z"),
          checking: false,
          providers: [
            {
              providerId: "claude-code",
              providerName: "Claude Code",
              status: "ok",
              freshness: "fresh",
              observedAtMs: Date.parse("2027-01-02T12:00:00Z"),
              ageMs: 1_000,
              remainingPercent: 64,
              windows: [{ label: "Weekly limit", usedPercent: 36, remainingPercent: 64, resetsAtMs: null, durationHours: 168, scope: "global", modelScope: null }],
              reasons: ["ok"],
              sharedWithHosts: [],
              note: null,
              canRetry: false,
            },
          ],
          error: null,
        };
      }
      throw new Error(`unexpected ${name}`);
    });

    render(
      <SettingsPage
        scope={{ kind: "project", prefix: "SHOP" }}
        section="quota"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );

    // After rejection: no stuck "Checking quota…", no "still checking", Check again is enabled!
    await waitFor(() => {
      expect(screen.queryByText("Checking quota…")).toBeNull();
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/Couldn’t reach the server/i);
    expect(screen.queryByText(/still checking/i)).toBeNull();
    expect(screen.getByText(/quota check failed/i)).toBeInTheDocument();
    const retryButtons = screen.getAllByRole("button", { name: "Check again" });
    expect(retryButtons[0]).not.toBeDisabled();

    // Check again recovers cleanly.
    failFirst = false;
    await userEvent.click(retryButtons[0]!);
    expect(await screen.findByText("64% left")).toBeInTheDocument();
    expect(quotaCalls).toBe(2);

    // Online event triggers one automatic retry only when in error state.
    failFirst = true;
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Couldn’t reach the server/i));
    failFirst = false;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByText("64% left")).toBeInTheDocument();
  });

  it("SF-56 QA: never-settling settings_quota clears at client deadline (18 s) and Check again works", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const snap = makeSnapshot({ scope: { kind: "defaults" } });
      let hang = true;
      rpcCallMock.mockImplementation(async (name: string) => {
        if (name === "settings_read") return snap;
        if (name === "settings_quota") {
          if (hang) return new Promise(() => {}); // never settles
          return {
            hostId: "h1",
            hostName: "Workshop",
            observedAtMs: Date.now(),
            checking: false,
            providers: [
              {
                providerId: "claude-code",
                providerName: "Claude Code",
                status: "ok",
                freshness: "fresh",
                observedAtMs: Date.now(),
                ageMs: 1_000,
                remainingPercent: 77,
                windows: [{ label: "Weekly limit", usedPercent: 23, remainingPercent: 77, resetsAtMs: null, durationHours: 168, scope: "global", modelScope: null }],
                reasons: ["ok"],
                sharedWithHosts: [],
                note: null,
                canRetry: false,
              },
            ],
            error: null,
          };
        }
        throw new Error(`unexpected ${name}`);
      });

      render(
        <SettingsPage
          scope={{ kind: "defaults" }}
          section="quota"
          onSelectScope={vi.fn()}
          onSelectSection={vi.fn()}
          onBackToBoard={vi.fn()}
          onNewFactory={vi.fn()}
        />,
      );

      expect(await screen.findByText("Checking quota readings…")).toBeInTheDocument();
      await act(async () => {
        vi.advanceTimersByTime(18_000);
      });
      await waitFor(() => {
        expect(screen.getByRole("alert")).toHaveTextContent(/took too long to answer/i);
      });
      const btn = screen.getByRole("button", { name: "Check again" });
      expect(btn).not.toBeDisabled();

      hang = false;
      btn.click();
      expect(await screen.findByText("77% left")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("SF-56 QA: one machine failing does not affect the other machine answering, and Check again works on the failed machine", async () => {
    const snap = makeSnapshot({ scope: { kind: "defaults" } });
    let h1Fails = true;
    rpcCallMock.mockImplementation(async (name: string, payload?: { hostId?: string }) => {
      if (name === "settings_read") return snap;
      if (name === "settings_quota") {
        if (payload?.hostId === "h1" && h1Fails) throw new Error("Failed to fetch");
        return {
          hostId: payload?.hostId ?? "h1",
          hostName: payload?.hostId === "h2" ? "Build box" : "Workshop",
          observedAtMs: Date.now(),
          checking: false,
          providers: [
            {
              providerId: "claude-code",
              providerName: "Claude Code",
              status: "ok",
              freshness: "fresh",
              observedAtMs: Date.now(),
              ageMs: 1_000,
              remainingPercent: payload?.hostId === "h2" ? 88 : 55,
              windows: [{ label: "Weekly limit", usedPercent: payload?.hostId === "h2" ? 12 : 45, remainingPercent: payload?.hostId === "h2" ? 88 : 55, resetsAtMs: null, durationHours: 168, scope: "global", modelScope: null }],
              reasons: ["ok"],
              sharedWithHosts: [],
              note: null,
              canRetry: false,
            },
          ],
          error: null,
        };
      }
      throw new Error(`unexpected ${name}`);
    });

    render(
      <SettingsPage
        scope={{ kind: "defaults" }}
        section="quota"
        onSelectScope={vi.fn()}
        onSelectSection={vi.fn()}
        onBackToBoard={vi.fn()}
        onNewFactory={vi.fn()}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn’t reach the server/i);
    expect(screen.getByRole("button", { name: "Check again" })).not.toBeDisabled();

    // Switching to h2 works cleanly with no error banner.
    await userEvent.selectOptions(screen.getByLabelText("Quota machine"), "h2");
    expect(await screen.findByText("88% left")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();

    // Switching back to h1 and clicking Check again recovers h1.
    await userEvent.selectOptions(screen.getByLabelText("Quota machine"), "h1");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn’t reach the server/i);
    h1Fails = false;
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("55% left")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("SF-50: NumberSettingRow keeps draft on error and updates revision on conflict", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "defaults" }, revision: "rev-1" });
    const latestSnap = makeSnapshot({ scope: { kind: "defaults" }, revision: "rev-2" });
    latestSnap.rows.find((r) => r.key === "leadCompactAtTokens")!.effective = 400000;
    const sentRevisions: string[] = [];
    let mode: "error" | "conflict" | "ok" = "error";
    rpcCallMock.mockImplementation(async (name: string, payload: { revision: string }) => {
      if (name === "settings_read") return snap;
      if (name === "settings_apply") {
        sentRevisions.push(payload.revision);
        if (mode === "error") throw new Error("boom");
        if (mode === "conflict") return { kind: "conflict", latest: latestSnap };
        return { kind: "ok", snapshot: latestSnap, impact: { affectedProjects: [], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
      }
      return snap;
    });
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="upkeep" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const input = await screen.findByLabelText("Shorten the Lead's memory above N tokens") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "250000");
    await user.tab();
    await waitFor(() => expect(sentRevisions).toEqual(["rev-1"]));
    expect(input.value).toBe("250000");

    mode = "conflict";
    await user.click(input);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sentRevisions).toEqual(["rev-1", "rev-1"]));
    expect(input.value).toBe("250000");

    mode = "ok";
    await user.click(input);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sentRevisions).toEqual(["rev-1", "rev-1", "rev-2"]));
  });

  it("SF-50: role editor disables draft fields while save is pending and allows replacing unknown active provider", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "defaults" } });
    snap.rows.find((r) => r.key === "quotaPolicy")!.effective = "off";
    const qa = snap.rows.find((r) => r.key === "qa")!;
    qa.effective = { providerId: "ghost-ai", model: null, reasoningLevel: null, entries: ["codex"] };
    qa.effectiveChain = ["codex"];
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => { releaseSave = resolve; });
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      if (name === "settings_apply") {
        await saveGate;
        return { kind: "ok", snapshot: snap, impact: { affectedProjects: [], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
      }
      return snap;
    });
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="providers" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const qaCard = (await screen.findByText("QA")).closest(".border-b") as HTMLElement;
    await user.click(within(qaCard).getByRole("button", { name: "Edit" }));
    const activeSelect = await screen.findByLabelText("Active provider for QA") as HTMLSelectElement;
    expect(activeSelect.value).toBe("ghost-ai");
    expect(screen.getByText("bb has no provider with this name")).toBeInTheDocument();
    await user.selectOptions(activeSelect, "codex");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(activeSelect).toBeDisabled());
    expect(screen.getByLabelText("Provider 1 for QA")).toBeDisabled();
    releaseSave();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("SF-50: section reset uses revision from its own save and never reads an external revision", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" }, revision: "rev-1" });
    snap.rows.find((r) => r.key === "build")!.source = "project";
    snap.rows.find((r) => r.key === "qa")!.source = "project";
    const afterFirst = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" }, revision: "rev-after-1" });
    const external = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" }, revision: "rev-external" });
    const applyRevs: string[] = [];
    let readCount = 0;
    rpcCallMock.mockImplementation(async (name: string, payload: { revision: string }) => {
      if (name === "settings_read") {
        readCount += 1;
        return readCount === 1 ? snap : external;
      }
      if (name === "settings_apply") {
        applyRevs.push(payload.revision);
        if (applyRevs.length === 1) {
          return { kind: "ok", snapshot: afterFirst, impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
        }
        return { kind: "conflict", latest: external };
      }
      return snap;
    });
    render(
      <SettingsPage scope={{ kind: "project", prefix: "SHOP" }} section="providers" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    await user.click(await screen.findByRole("button", { name: "Use the defaults for this section" }));
    await user.click(await screen.findByRole("button", { name: "Reset 2 settings" }));
    await waitFor(() => expect(applyRevs).toEqual(["rev-1", "rev-after-1"]));
    expect(readCount).toBe(1);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Reset 1 setting\. Stopped at/i);
  });

  it("SF-50: scope tablist supports roving tabIndex and arrow/Home/End navigation across scope-keyed remounts", async () => {
    const user = userEvent.setup();
    const snapDefaults = makeSnapshot({ scope: { kind: "defaults" } });
    const snapShop = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" } });
    const snapDocs = makeSnapshot({ scope: { kind: "project", prefix: "DOCS" } });
    rpcCallMock.mockImplementation(async (_name: string, payload?: { scope?: { kind: string; prefix?: string } }) => {
      if (payload?.scope?.kind === "project") {
        return payload.scope.prefix === "SHOP" ? snapShop : snapDocs;
      }
      return snapDefaults;
    });
    function KeyedWrapper() {
      const [scope, setScope] = React.useState<{ kind: "defaults" } | { kind: "project"; prefix: string }>({ kind: "defaults" });
      const key = scope.kind === "defaults" ? "defaults" : `project:${scope.prefix}`;
      return (
        <SettingsPage
          key={key}
          scope={scope}
          section="providers"
          onSelectScope={setScope}
          onSelectSection={vi.fn()}
          onBackToBoard={vi.fn()}
          onNewFactory={vi.fn()}
        />
      );
    }
    render(<KeyedWrapper />);
    await screen.findByRole("tab", { name: /Storefront/i });
    const tabs = screen.getAllByRole("tab");
    expect(tabs[0]).toHaveAttribute("tabindex", "0");
    expect(tabs[1]).toHaveAttribute("tabindex", "-1");
    tabs[0]!.focus();
    await user.keyboard("{ArrowRight}");
    const shopTab = await screen.findByRole("tab", { name: /Storefront/i });
    await waitFor(() => expect(shopTab).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(shopTab).toHaveFocus());
    await user.keyboard("{ArrowRight}");
    const docsTab = await screen.findByRole("tab", { name: /Docs site/i });
    await waitFor(() => expect(docsTab).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(docsTab).toHaveFocus());
    await user.keyboard("{Home}");
    const defaultsTab = await screen.findByRole("tab", { name: /Defaults/i });
    await waitFor(() => expect(defaultsTab).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(defaultsTab).toHaveFocus());
  });

  it("SF-50 round 1: NumberSettingRow clears failed draft on reset and on project switch", async () => {
    const user = userEvent.setup();
    const snapA = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" }, revision: "rev-a1" });
    const rowA = snapA.rows.find((r) => r.key === "leadCompactAtTokens")!;
    rowA.effective = 300000;
    rowA.default = 300000;
    rowA.source = "project";
    rowA.allowedActions = ["edit", "reset"];
    const snapAReset = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" }, revision: "rev-a2" });
    const rowAReset = snapAReset.rows.find((r) => r.key === "leadCompactAtTokens")!;
    rowAReset.effective = 300000;
    rowAReset.default = 300000;
    rowAReset.source = "default";

    const snapB = makeSnapshot({ scope: { kind: "project", prefix: "DOCS" }, revision: "rev-b1" });
    const rowB = snapB.rows.find((r) => r.key === "leadCompactAtTokens")!;
    rowB.effective = 400000;
    rowB.default = 300000;
    rowB.source = "project";

    rpcCallMock.mockImplementation(async (name: string, payload?: { scope?: { kind: string; prefix?: string }; change?: { kind: string } }) => {
      if (name === "settings_read") return payload?.scope?.prefix === "DOCS" ? snapB : snapA;
      if (name === "settings_apply") {
        if (payload?.change?.kind === "reset") {
          return { kind: "ok", snapshot: snapAReset, impact: { affectedProjects: ["SHOP"], unchangedProjects: [], displacedChoices: [], warnings: [], overlaps: [], trialChange: null } };
        }
        throw new Error("save failed");
      }
      return snapA;
    });

    const view = render(
      <SettingsPage scope={{ kind: "project", prefix: "SHOP" }} section="upkeep" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const input = await screen.findByLabelText("Shorten the Lead's memory above N tokens") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "250000");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/save failed/i));
    expect(input.value).toBe("250000");

    // Resetting clears the failed draft and follows the default value.
    const upkeepRow = input.closest("[data-setting-row='leadCompactAtTokens']") as HTMLElement;
    await user.click(within(upkeepRow).getByRole("button", { name: /Use default/i }));
    await waitFor(() => expect(input.value).toBe("300000"));

    // Failed draft on project A must not carry over when switching to project B.
    view.unmount();
    rpcCallMock.mockImplementation(async (name: string, payload?: { scope?: { kind: string; prefix?: string } }) => {
      if (name === "settings_read") return payload?.scope?.prefix === "DOCS" ? snapB : snapA;
      if (name === "settings_apply") throw new Error("save failed");
      return snapA;
    });
    const view2 = render(
      <SettingsPage scope={{ kind: "project", prefix: "SHOP" }} section="upkeep" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const inputA = await screen.findByLabelText("Shorten the Lead's memory above N tokens") as HTMLInputElement;
    await user.clear(inputA);
    await user.type(inputA, "250000");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/save failed/i));
    expect(inputA.value).toBe("250000");

    view2.rerender(
      <SettingsPage scope={{ kind: "project", prefix: "DOCS" }} section="upkeep" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const inputB = await screen.findByLabelText("Shorten the Lead's memory above N tokens") as HTMLInputElement;
    await waitFor(() => expect(inputB.value).toBe("400000"));
  });

  it("SF-50 round 2: NumberSettingRow keeps typed number on conflict with external reset and on board-changed reload", async () => {
    const user = userEvent.setup();
    const snapProject = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" }, revision: "rev-p1" });
    const rowP = snapProject.rows.find((r) => r.key === "leadCompactAtTokens")!;
    rowP.effective = 300000;
    rowP.default = 300000;
    rowP.source = "project";
    rowP.allowedActions = ["edit", "reset"];

    const snapExternalReset = makeSnapshot({ scope: { kind: "project", prefix: "SHOP" }, revision: "rev-p2" });
    const rowR = snapExternalReset.rows.find((r) => r.key === "leadCompactAtTokens")!;
    rowR.effective = 300000;
    rowR.default = 300000;
    rowR.source = "default";

    let readCount = 0;
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") {
        readCount += 1;
        return readCount === 1 ? snapProject : snapExternalReset;
      }
      if (name === "settings_apply") {
        return { kind: "conflict", latest: snapExternalReset };
      }
      return snapProject;
    });

    const view = render(
      <SettingsPage scope={{ kind: "project", prefix: "SHOP" }} section="upkeep" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const input = await screen.findByLabelText("Shorten the Lead's memory above N tokens") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "250000");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Your draft was kept/i));
    expect(input.value).toBe("250000");

    // board-changed reload while typing with external reset keeps the typed number too.
    view.unmount();
    readCount = 0;
    realtimeListeners.clear();
    render(
      <SettingsPage scope={{ kind: "project", prefix: "SHOP" }} section="upkeep" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const input2 = await screen.findByLabelText("Shorten the Lead's memory above N tokens") as HTMLInputElement;
    await user.clear(input2);
    await user.type(input2, "250000");
    const listeners = realtimeListeners.get("board-changed") ?? [];
    for (const cb of listeners) cb();
    await waitFor(() => expect(readCount).toBeGreaterThanOrEqual(2));
    expect(input2.value).toBe("250000");
  });

  it("SF-50 round 1: Shadow editor discloses when a typed custom model is cleared by moving rows", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "defaults" } });
    const shadowRow = snap.rows.find((r) => r.key === "shadow")!;
    shadowRow.effective = { providerId: "claude-code", model: null, reasoningLevel: null, entries: ["claude-code", "codex"], shadowCustomModel: null };
    shadowRow.effectiveChain = ["claude-code", "codex"];
    rpcCallMock.mockResolvedValue(snap);
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="trial" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const shadowCard = (await screen.findByText("Trial reviewer model")).closest("div.flex") as HTMLElement;
    await user.click(within(shadowCard).getByRole("button", { name: "Edit" }));
    const customInput = await screen.findByPlaceholderText(/Overrides the ordinary model/i) as HTMLInputElement;
    await user.type(customInput, "claude-custom-id");
    expect(customInput.value).toBe("claude-custom-id");
    await user.click(screen.getByRole("button", { name: "Move Codex up" }));
    expect(customInput.value).toBe("");
    expect(await screen.findByText(/Cleared custom model \(claude-custom-id\)/i)).toBeInTheDocument();
    // Moving the original provider back clears the stale disclosure.
    await user.click(screen.getByRole("button", { name: "Move Claude Code up" }));
    expect(screen.queryByText(/Cleared custom model \(claude-custom-id\)/i)).not.toBeInTheDocument();
  });

  it("SF-50: conflict where quota mode changed hides Save mine in RoleEditDialog", async () => {
    const user = userEvent.setup();
    const snap = makeSnapshot({ scope: { kind: "defaults" }, revision: "rev-1" });
    snap.rows.find((r) => r.key === "quotaPolicy")!.effective = "off";
    const latest = makeSnapshot({ scope: { kind: "defaults" }, revision: "rev-2" });
    latest.rows.find((r) => r.key === "quotaPolicy")!.effective = "balanced";
    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "settings_read") return snap;
      if (name === "settings_apply") return { kind: "conflict", latest };
      return snap;
    });
    render(
      <SettingsPage scope={{ kind: "defaults" }} section="providers" onSelectScope={vi.fn()} onSelectSection={vi.fn()} onBackToBoard={vi.fn()} onNewFactory={vi.fn()} />,
    );
    const leadCard = (await screen.findByText("Lead")).closest(".border-b") as HTMLElement;
    await user.click(within(leadCard).getByRole("button", { name: "Edit" }));
    await user.click(await screen.findByRole("button", { name: "+ Add provider" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Quota fallback changed while you were editing/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Save mine/i })).not.toBeInTheDocument();
  });

  it("SF-50 #10: CreateFactory displays inherited default projectMode while untouched and omits it on submit until changed", async () => {
    const origResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      const user = userEvent.setup();
      const defaultSnap = makeSnapshot({ scope: { kind: "defaults" }, revision: "rev-defaults-1" });
      defaultSnap.rows.find((r) => r.key === "projectMode")!.effective = "brownfield";
      const createdPayloads: Array<Record<string, unknown>> = [];
      const onCreated = vi.fn();

      rpcCallMock.mockImplementation(async (name: string, payload?: Record<string, unknown>) => {
        if (name === "settings_read") return defaultSnap;
        if (name === "projects_list") return { projects: [{ id: "proj_1", name: "Demo App" }] };
        if (name === "project_inspect") {
          return {
            projectPath: "/demo",
            detectedMode: "greenfield",
            commitCount: 0,
            files: { agentsMd: null, constitution: null, specs: null, roadmap: null },
          };
        }
        if (name === "factory_create") {
          createdPayloads.push(payload ?? {});
          return { prefix: String(payload?.prefix ?? "DEMO") };
        }
        throw new Error(`unexpected ${name}`);
      });

      const first = render(<CreateFactory onCreated={onCreated} onCancel={null} />);
      const projectSelect = await screen.findByLabelText("Project");
      await user.selectOptions(projectSelect, "proj_1");
      const modeSelect = await screen.findByLabelText("How should the Factory treat this project?") as HTMLSelectElement;
      await waitFor(() => expect(modeSelect.value).toBe("brownfield"));

      // Untouched submit omits projectMode and revision so creation inherits the default.
      await user.click(screen.getByRole("button", { name: "Create factory" }));
      await waitFor(() => expect(createdPayloads).toHaveLength(1));
      expect("projectMode" in createdPayloads[0]!).toBe(false);
      expect("revision" in createdPayloads[0]!).toBe(false);
      expect(onCreated).toHaveBeenCalledWith("DEMO");
      first.unmount();

      // Changing the select explicitly sends both projectMode and revision.
      render(<CreateFactory onCreated={onCreated} onCancel={null} />);
      await user.selectOptions(await screen.findByLabelText("Project"), "proj_1");
      const modeSelect2 = await screen.findByLabelText("How should the Factory treat this project?") as HTMLSelectElement;
      await waitFor(() => expect(modeSelect2.value).toBe("brownfield"));
      await user.selectOptions(modeSelect2, "greenfield");
      expect(modeSelect2.value).toBe("greenfield");
      await user.click(screen.getByRole("button", { name: "Create factory" }));
      await waitFor(() => expect(createdPayloads).toHaveLength(2));
      expect(createdPayloads[1]!.projectMode).toBe("greenfield");
      expect(createdPayloads[1]!.revision).toBe("rev-defaults-1");
    } finally {
      globalThis.ResizeObserver = origResizeObserver;
    }
  });
});
