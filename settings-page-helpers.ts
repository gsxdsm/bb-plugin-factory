// Pure helpers for SF-13 Factory settings screen: route parsing, plain-language quota labels,
// age/reset formatting, provider/chain display, and section summaries.
import { AGENT_KEYS, AGENT_LABELS, type AgentKey } from "./roster";
import type { QuotaPolicy, SettingsSection } from "./settings";
import type { SettingsCatalogProvider, SettingsMachineDto, SettingsPageRoleValue, SettingsRowDto, SettingsSnapshotDto } from "./settings-rpc";

const SETTINGS_SECTION_LIST: readonly SettingsSection[] = [
  "providers",
  "quota",
  "machines",
  "reviews",
  "planning",
  "upkeep",
  "trial",
  "keys",
  "migration",
];

export const MAIN_AGENT_ROLES: readonly AgentKey[] = [
  "lead",
  "plan",
  "explore",
  "build",
  "qa",
  "design",
  "review1",
  "review2",
  "security",
];

export const HELPER_ROLES: readonly AgentKey[] = ["designreview", "scenarios"];
export const TRIAL_ROLES: readonly AgentKey[] = ["shadow", "comparison"];

export const SETTINGS_NAV_ITEMS: ReadonlyArray<{
  slug: SettingsSection;
  label: string;
  group: "everyday" | "advanced";
}> = [
  { slug: "providers", label: "Providers and fallback", group: "everyday" },
  { slug: "quota", label: "Quota", group: "everyday" },
  { slug: "machines", label: "Machines and permissions", group: "everyday" },
  { slug: "reviews", label: "Reviews and merging", group: "everyday" },
  { slug: "planning", label: "Planning", group: "everyday" },
  { slug: "upkeep", label: "Upkeep", group: "everyday" },
  { slug: "trial", label: "Security reviewer trial", group: "advanced" },
  { slug: "keys", label: "Keys", group: "advanced" },
  { slug: "migration", label: "One-time migration", group: "advanced" },
];

export function isSettingsSection(value: string | undefined): value is SettingsSection {
  return value !== undefined && (SETTINGS_SECTION_LIST as readonly string[]).includes(value);
}

export type ParsedFactoryRoute =
  | { kind: "settings"; scope: { kind: "defaults" }; section: SettingsSection | null }
  | { kind: "settings"; scope: { kind: "project"; prefix: string }; section: SettingsSection | null }
  | { kind: "board"; prefix: string };

/**
 * Parse Factory panel subPath. Lowercase `settings` is checked BEFORE canonical uppercase
 * factory prefixes so `/factory/settings/...` never collides with a factory named `SETTINGS`.
 */
export function parseFactorySubPath(subPath: string): ParsedFactoryRoute {
  const parts = subPath.split("/").filter(Boolean);
  const first = parts[0] ?? "";
  if (first === "settings") {
    const rawSection = parts[1]?.toLowerCase();
    return {
      kind: "settings",
      scope: { kind: "defaults" },
      section: isSettingsSection(rawSection) ? rawSection : null,
    };
  }
  if (first !== "" && parts[1] === "settings") {
    const rawSection = parts[2]?.toLowerCase();
    return {
      kind: "settings",
      scope: { kind: "project", prefix: first.toUpperCase() },
      section: isSettingsSection(rawSection) ? rawSection : null,
    };
  }
  return { kind: "board", prefix: first.toUpperCase() };
}

export function buildSettingsSubPath(scope: { kind: "defaults" } | { kind: "project"; prefix: string }, section: SettingsSection | null): string {
  const base = scope.kind === "defaults" ? "settings" : `${scope.prefix}/settings`;
  return section === null ? base : `${base}/${section}`;
}

export type QuotaMode = "off" | "ordered" | "most_quota";
export type QuotaSpare = "exhausted" | "critical_ops" | "balanced" | "save_quota";

export const QUOTA_SPARE_OPTIONS: ReadonlyArray<{
  value: QuotaSpare;
  label: string;
  sparePercent: number;
  paceLabel: string;
  explanation: string;
}> = [
  { value: "exhausted", label: "Nothing", sparePercent: 0, paceLabel: "No pace cap", explanation: "Skips a provider only at 100% used." },
  { value: "critical_ops", label: "5%", sparePercent: 5, paceLabel: "1.5×", explanation: "Also skips one used more than 1.5× faster than its 5-hour or weekly limits allow." },
  { value: "balanced", label: "20%", sparePercent: 20, paceLabel: "1.2×", explanation: "Also skips one used more than 1.2× faster than its 5-hour or weekly limits allow." },
  { value: "save_quota", label: "30%", sparePercent: 30, paceLabel: "1.05×", explanation: "Also skips one used more than 1.05× faster than its 5-hour or weekly limits allow." },
];

export function decomposeQuotaPolicy(policy: QuotaPolicy): { mode: QuotaMode; spare: QuotaSpare } {
  if (policy === "off") return { mode: "off", spare: "balanced" };
  if (policy === "most_quota") return { mode: "most_quota", spare: "balanced" };
  return { mode: "ordered", spare: policy };
}

export function describeQuotaPolicy(policy: QuotaPolicy): string {
  if (policy === "off") return "Always use the first choice";
  if (policy === "most_quota") return "Use the most quota left";
  const opt = QUOTA_SPARE_OPTIONS.find((item) => item.value === policy);
  if (!opt) return "Go in order";
  return opt.sparePercent === 0 ? "In order, keep nothing spare" : `In order, keep ${opt.sparePercent}% spare`;
}

export function quotaSparePercent(policy: QuotaPolicy): number | null {
  const opt = QUOTA_SPARE_OPTIONS.find((item) => item.value === policy);
  return opt ? opt.sparePercent : null;
}

export function unknownQuotaRuleText(policy: QuotaPolicy): string {
  return policy === "most_quota" ? "Comes last" : "Treated as having enough";
}

export function formatQuotaAge(ageMs: number | null | undefined): { text: string; stale: boolean } {
  if (ageMs === null || ageMs === undefined || !Number.isFinite(ageMs) || ageMs < 0) {
    return { text: "Age unknown", stale: true };
  }
  const secs = Math.floor(ageMs / 1000);
  if (secs < 10) return { text: "Checked just now", stale: false };
  if (secs < 60) return { text: `Checked ${secs}s ago`, stale: secs >= 30 };
  const mins = Math.floor(secs / 60);
  if (mins < 60) return { text: `Checked ${mins} min ago`, stale: mins >= 1 };
  const hours = Math.floor(mins / 60);
  if (hours < 24) return { text: `Checked ${hours}h ago`, stale: true };
  const days = Math.floor(hours / 24);
  return { text: `Checked ${days}d ago`, stale: true };
}

export function formatResetTime(resetsAtMs: number | null | undefined, nowMs = Date.now()): string | null {
  if (resetsAtMs === null || resetsAtMs === undefined || !Number.isFinite(resetsAtMs)) return null;
  const date = new Date(resetsAtMs);
  const diffMs = resetsAtMs - nowMs;
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  if (diffMs > 0 && diffMs < 20 * 3_600_000) return `resets ${hh}:${mm}`;
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return `resets ${dayNames[date.getDay()]} ${hh}:${mm}`;
}

export const PERMISSION_LABELS: Record<"auto" | "accept-edits" | "full", string> = {
  auto: "Ask first",
  "accept-edits": "Edit files freely",
  full: "Never ask",
};

export const PERMISSION_EXPLANATIONS: Record<"auto" | "accept-edits" | "full", string> = {
  auto: "Commands outside the sandbox wait for your approval.",
  "accept-edits": "Agents edit files freely, and still ask for risky shell commands.",
  full: "Agents run commands without asking for approval.",
};

export const SHADOW_MODE_LABELS: Record<"off" | "next" | "sensitive", string> = {
  off: "Off",
  next: "Next N pull requests",
  sensitive: "Sensitive pull requests only",
};

export const MERGE_POLICY_LABELS: Record<string, string> = {
  person: "You",
  green: "The Lead when all checks pass",
};

export const PROJECT_MODE_LABELS: Record<string, string> = {
  auto: "Detect",
  greenfield: "New project (Greenfield)",
  brownfield: "Existing code (Brownfield)",
};

export function providerDisplayName(providerId: string, providers: ReadonlyArray<Pick<SettingsCatalogProvider, "id" | "name">>): string {
  const found = providers.find((p) => p.id === providerId);
  if (found && found.name.trim() !== "") return found.name;
  const fallbackNames: Record<string, string> = {
    "claude-code": "Claude Code",
    codex: "Codex",
    "acp-cursor": "Cursor",
    "acp-antigravity": "Antigravity",
    "acp-opencode": "OpenCode",
    "acp-omp": "OMP",
  };
  return fallbackNames[providerId] ?? providerId;
}

export function providerInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed[0]!.toUpperCase() : "?";
}

export type NormalizedDisplayEntry = {
  provider: string;
  model: string | null;
  reasoningLevel: string | null;
  quotaSource: string | null;
};

export function normalizeRoleEntries(role: SettingsPageRoleValue): NormalizedDisplayEntry[] {
  if (role.entries && role.entries.length > 0) {
    return role.entries.map((entry) =>
      typeof entry === "string"
        ? { provider: entry, model: null, reasoningLevel: null, quotaSource: null }
        : {
          provider: entry.provider,
          model: entry.model,
          reasoningLevel: entry.reasoningLevel ?? null,
          quotaSource: entry.quotaSource ?? null,
        },
    );
  }
  return [{ provider: role.providerId, model: role.model, reasoningLevel: role.reasoningLevel, quotaSource: null }];
}

export function formatChainSummary(
  role: SettingsPageRoleValue,
  providers: ReadonlyArray<Pick<SettingsCatalogProvider, "id" | "name">>,
  options?: { quotaPolicy?: QuotaPolicy },
): string {
  const entries = options?.quotaPolicy === "off"
    ? [{ provider: role.providerId, model: role.model, reasoningLevel: role.reasoningLevel, quotaSource: null }]
    : normalizeRoleEntries(role);
  const names = entries.map((e) => providerDisplayName(e.provider, providers));
  if (names.length === 1) return `${names[0]}, no fallback`;
  return names.join(", then ");
}

export function isSingleProviderChain(role: SettingsPageRoleValue, quotaPolicy: QuotaPolicy): boolean {
  if (quotaPolicy === "off") return true;
  const entries = normalizeRoleEntries(role);
  return new Set(entries.map((e) => e.provider)).size <= 1;
}

export function formatScalarValueForReset(key: string, value: unknown, machines: ReadonlyArray<SettingsMachineDto>): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  if (key === "quotaPolicy" && typeof value === "string") return describeQuotaPolicy(value as QuotaPolicy);
  if (key === "agentPermissions" && typeof value === "string") {
    return PERMISSION_LABELS[value as keyof typeof PERMISSION_LABELS] ?? value;
  }
  if (key === "shadowMode" && typeof value === "string") {
    return SHADOW_MODE_LABELS[value as keyof typeof SHADOW_MODE_LABELS] ?? value;
  }
  if (key === "mergePolicy" && typeof value === "string") {
    return MERGE_POLICY_LABELS[value] ?? value;
  }
  if (key === "projectMode" && typeof value === "string") {
    return PROJECT_MODE_LABELS[value] ?? value;
  }
  if (key === "machinePool" && Array.isArray(value)) {
    if (value.length === 0) return "the project's own machine";
    return value.map((id) => machines.find((m) => m.id === id)?.name ?? String(id)).join(", ");
  }
  if (typeof value === "number") return value.toLocaleString();
  return String(value ?? "");
}

export function getRow(snapshot: SettingsSnapshotDto | null, key: string): SettingsRowDto | undefined {
  return snapshot?.rows.find((row) => row.key === key);
}

export function countSectionOverrides(snapshot: SettingsSnapshotDto | null, section: SettingsSection): number {
  if (!snapshot || snapshot.scope.kind !== "project") return 0;
  return snapshot.rows.filter((row) => row.section === section && row.source === "project").length;
}

export function sectionSummaryText(snapshot: SettingsSnapshotDto | null, section: SettingsSection): string {
  if (!snapshot) return "Loading…";
  const quotaRow = getRow(snapshot, "quotaPolicy");
  const quotaPolicy = (quotaRow?.effective as QuotaPolicy | undefined) ?? "off";
  switch (section) {
    case "providers": {
      const noFallback = MAIN_AGENT_ROLES.filter((role) => {
        const row = getRow(snapshot, role);
        const val = row?.effective as SettingsPageRoleValue | undefined;
        return val ? isSingleProviderChain(val, quotaPolicy) : false;
      }).length;
      return `${MAIN_AGENT_ROLES.length} roles, ${noFallback} without a fallback`;
    }
    case "quota":
      return describeQuotaPolicy(quotaPolicy);
    case "machines": {
      const pool = (getRow(snapshot, "machinePool")?.effective as string[] | undefined) ?? [];
      const perm = (getRow(snapshot, "agentPermissions")?.effective as "auto" | "accept-edits" | "full" | undefined) ?? "auto";
      const poolText = pool.length === 0
        ? "Project's own machine"
        : pool.map((id) => snapshot.machines.find((m) => m.id === id)?.name ?? id).join(" and ");
      const permText = perm === "auto" ? "asks first" : perm === "accept-edits" ? "edits freely" : "never asks";
      return `${poolText}, ${permText}`;
    }
    case "reviews": {
      const auto = getRow(snapshot, "prReviews")?.effective === true;
      const merge = getRow(snapshot, "mergePolicy")?.effective === "person" ? "you merge" : "Lead merges small green PRs";
      return `${auto ? "Automatic" : "Paused"}, ${merge}`;
    }
    case "planning": {
      const dr = getRow(snapshot, "designReviewEnabled")?.effective === true;
      const ho = getRow(snapshot, "holdoutsEnabled")?.effective === true;
      return `Design review ${dr ? "on" : "off"}, hidden checks ${ho ? "on" : "off"}`;
    }
    case "upkeep": {
      const nightly = getRow(snapshot, "nightlyChecks")?.effective === true;
      return `Nightly check ${nightly ? "on" : "off"}`;
    }
    case "trial": {
      const mode = (getRow(snapshot, "shadowMode")?.effective as "off" | "next" | "sensitive" | undefined) ?? "off";
      if (mode === "off") return "Off";
      const left = Number(getRow(snapshot, "shadowPrs")?.effective ?? 0);
      return mode === "next" ? `Next ${left} PR${left === 1 ? "" : "s"}` : "Sensitive PRs";
    }
    case "keys": {
      const apiSet = (getRow(snapshot, "rafterApiKey")?.effective as { set?: boolean } | undefined)?.set === true;
      const ghSet = (getRow(snapshot, "rafterGithubToken")?.effective as { set?: boolean } | undefined)?.set === true;
      if (apiSet && ghSet) return "Both keys saved";
      if (apiSet) return "Rafter key saved";
      if (ghSet) return "GitHub token saved";
      return "No keys set";
    }
    case "migration": {
      const hold = String(getRow(snapshot, "migrationHold")?.effective ?? "").trim();
      const rev = String(getRow(snapshot, "migrationReview")?.effective ?? "").trim();
      const stage = getRow(snapshot, "allowFactoryStage")?.effective === true;
      if (hold) return `Holding ${hold}`;
      if (rev) return "Review exception set";
      if (stage) return "Staging enabled";
      return "Nothing running";
    }
  }
}

export function roleDisplayLabel(role: AgentKey): string {
  return AGENT_LABELS[role] ?? role;
}

export function isAuxiliaryDirectRole(role: AgentKey): boolean {
  return role === "designreview" || role === "scenarios";
}

export function auxiliaryFallbackHint(role: AgentKey): string {
  if (role === "designreview") return "then the Planner's first choice";
  if (role === "scenarios") return "then QA's first choice";
  return "";
}

/**
 * Determine whether resetting a project override back to its default is a weakening transition
 * that requires the terminal-only command on the page.
 */
export function terminalCommandForReset(
  row: SettingsRowDto,
  scope: { kind: "defaults" } | { kind: "project"; prefix: string },
): { reason: string; command: string } | null {
  if (scope.kind !== "project" || row.source !== "project") return null;
  const target = `--factory ${scope.prefix}`;
  const prev = row.effective;
  const next = row.default;
  if (JSON.stringify(prev) === JSON.stringify(next)) return null;
  const permRank: Record<string, number> = { auto: 0, "accept-edits": 1, full: 2 };
  if (row.key === "agentPermissions" && (permRank[String(next)] ?? 0) > (permRank[String(prev)] ?? 0)) {
    return {
      reason: `Going back to default (${PERMISSION_LABELS[next as keyof typeof PERMISSION_LABELS] ?? String(next)}) loosens agent permissions.`,
      command: `bb factory settings reset ${row.key} ${target}`,
    };
  }
  if (row.key === "designFixChecksEnabled") {
    return {
      reason: "Shorter plan reviews from round 3 is changed only from your own terminal.",
      command: `bb factory design-fix-checks ${scope.prefix} ${next ? "on" : "off"}`,
    };
  }
  if (row.key === "mergePolicy" && prev === "person" && next !== "person") {
    return {
      reason: "Going back to default lets the Lead merge pull requests.",
      command: `bb factory merge-policy ${scope.prefix} ${String(next)}`,
    };
  }
  const guardMap: Record<string, { label: string; cmd?: string }> = {
    evidenceContract: { label: "evidence contract", cmd: `bb factory evidence-contract ${scope.prefix} off` },
    designReviewEnabled: { label: "design review", cmd: `bb factory design-review ${scope.prefix} off` },
    holdoutsEnabled: { label: "hidden checks", cmd: `bb factory holdouts ${scope.prefix} off` },
    riskSummaryEnabled: { label: "merge risk summary", cmd: `bb factory risk-summary ${scope.prefix} off` },
    outcomesEnabled: { label: "outcome signals", cmd: `bb factory outcomes ${scope.prefix} off` },
    visualProofEnabled: { label: "screenshots of UI changes", cmd: `bb factory visual-proof ${scope.prefix} off` },
    rafterScans: { label: "Rafter scans" },
    shadowBlocks: { label: "shadow reviewer blocking" },
  };
  if (row.key in guardMap && prev === true && next === false) {
    const info = guardMap[row.key]!;
    return {
      reason: `Going back to default turns ${info.label} off.`,
      command: info.cmd ?? `bb factory settings reset ${row.key} ${target}`,
    };
  }
  if (row.key === "deepReviewLines" && typeof prev === "number" && typeof next === "number" && next > prev) {
    return {
      reason: `Going back to default raises the Reviewer 2 threshold from ${prev} to ${next}.`,
      command: `bb factory settings reset deepReviewLines ${target}`,
    };
  }
  const shadowRank: Record<string, number> = { off: 0, next: 1, sensitive: 2 };
  if (row.key === "shadowMode" && (shadowRank[String(next)] ?? 0) < (shadowRank[String(prev)] ?? 0)) {
    return {
      reason: `Going back to default reduces shadow security coverage (${SHADOW_MODE_LABELS[prev as keyof typeof SHADOW_MODE_LABELS] ?? String(prev)} → ${SHADOW_MODE_LABELS[next as keyof typeof SHADOW_MODE_LABELS] ?? String(next)}).`,
      command: `bb factory settings reset shadowMode ${target}`,
    };
  }
  return null;
}

export function roleIsKnownInCatalog(providerId: string, providers: ReadonlyArray<SettingsCatalogProvider>): SettingsCatalogProvider | undefined {
  return providers.find((p) => p.id === providerId);
}

/** Check safe reasoning level default for a model that may have zero supported reasoning levels. */
export function safeReasoningForModel(
  model: { defaultReasoningEffort?: string | null; efforts?: readonly string[] } | undefined,
  preferred?: string | null,
): string | null {
  if (!model) return preferred ?? null;
  const efforts = model.efforts ?? [];
  if (efforts.length === 0) return null;
  if (preferred && efforts.includes(preferred)) return preferred;
  if (model.defaultReasoningEffort && efforts.includes(model.defaultReasoningEffort)) {
    return model.defaultReasoningEffort;
  }
  return efforts[0] ?? null;
}

export function allRoleKeys(): readonly AgentKey[] {
  return AGENT_KEYS;
}
