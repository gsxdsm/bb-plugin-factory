// Pure helpers for SF-13 Factory settings screen: route parsing, plain-language quota labels,
// age/reset formatting, provider/chain display, and section summaries.
import { AGENT_KEYS, AGENT_LABELS, type AgentKey } from "./roster";
import { OVERVIEW_VIEWS, type OverviewView } from "./overview";
import { MERGE_CHOICES, MERGE_POLICIES } from "./roles";
import {
  buildDraftApplyPayload,
  draftChoice,
  editRoleDraft,
  openRoleDraft,
  packRoleDraft,
  projectRoleDraft,
  roleRowFromExec,
  type DraftRow,
  type ProjectedRoleDraft,
  type ProjectedRow,
  type RawWireEntry,
  type RoleDraft,
  type RoleDraftEdit,
  type RoleRowValue,
} from "./role-ownership";
import type { QuotaPolicy, SettingsSection } from "./settings";

export {
  buildDraftApplyPayload,
  draftChoice,
  editRoleDraft,
  openRoleDraft,
  packRoleDraft,
  projectRoleDraft,
  roleRowFromExec,
  type DraftRow,
  type ProjectedRoleDraft,
  type ProjectedRow,
  type RawWireEntry,
  type RoleDraft,
  type RoleDraftEdit,
  type RoleRowValue,
};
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
  /** view is null for the page's own address, which opens the view used last. day is a past day in Today. */
  | { kind: "overview"; view: OverviewView | null; day: string | null }
  | { kind: "board"; prefix: string };

/**
 * Parse Factory panel subPath. Lowercase `overview` and `settings` are checked BEFORE canonical
 * uppercase factory prefixes so they never collide with a factory named `OVERVIEW` or `SETTINGS`.
 */
export function parseFactorySubPath(subPath: string): ParsedFactoryRoute {
  const parts = subPath.split("/").filter(Boolean);
  const first = parts[0] ?? "";
  if (first === "" || first === "overview") {
    const view = OVERVIEW_VIEWS.find((entry) => entry === parts[1]) ?? null;
    return { kind: "overview", view, day: view === "today" ? parts[2] ?? null : null };
  }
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

export function buildOverviewSubPath(view: OverviewView, day: string | null = null): string {
  return day === null ? `overview/${view}` : `overview/${view}/${day}`;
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

const RAW_STATUS_LABELS: ReadonlyArray<[RegExp, string]> = [
  [/\bnot_installed\b/g, "not installed"],
  [/\bunsupported_version\b/g, "outdated"],
  [/\bunauthenticated\b/g, "signed out"],
  [/\bexpired\b/g, "signed out"],
];

/** Replace internal provider IDs, quota policy codes, and status codes with plain labels for display. */
export function formatPlainMessage(
  text: string,
  providers: ReadonlyArray<Pick<SettingsCatalogProvider, "id" | "name">>,
): string {
  let out = text;
  // Longest provider IDs first so substrings never clobber longer IDs.
  const sortedProviders = [...providers].sort((a, b) => b.id.length - a.id.length);
  for (const p of sortedProviders) {
    if (!p.id || !p.name || p.id === p.name) continue;
    const escaped = p.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(^|[^a-zA-Z0-9_-])${escaped}(?=$|[^a-zA-Z0-9_-])`, "g"), `$1${p.name}`);
  }
  const policyCodes: QuotaPolicy[] = ["most_quota", "exhausted", "save_quota", "balanced", "critical_ops"];
  for (const code of policyCodes) {
    const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`\\b${escaped}\\b`, "g"), describeQuotaPolicy(code));
  }
  for (const [pattern, label] of RAW_STATUS_LABELS) {
    out = out.replace(pattern, label);
  }
  return out;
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

export type PermissionMode = "auto" | "accept-edits" | "full";

export function effectivePermissionModeForProvider(
  providerId: string,
  baseMode: PermissionMode,
): PermissionMode {
  // Cursor offers only accept-edits and full.
  return providerId === "acp-cursor" && baseMode === "auto" ? "accept-edits" : baseMode;
}

export type PermissionCompatibility =
  | { state: "ok"; requiredMode: PermissionMode }
  | { state: "unknown"; requiredMode: PermissionMode; message: string }
  | { state: "incompatible"; requiredMode: PermissionMode; supportedModes: PermissionMode[]; message: string; remedy: string };

/** One shared permission-mode compatibility rule for save validation, warnings, preview, and routing. */
export function checkProviderPermissionMode(
  providerId: string,
  baseMode: PermissionMode,
  supportedModes: readonly string[] | null | undefined,
  providerName?: string,
): PermissionCompatibility {
  const requiredMode = effectivePermissionModeForProvider(providerId, baseMode);
  const name = providerName ?? providerId;
  const modeLabel = PERMISSION_LABELS[requiredMode];
  if (!Array.isArray(supportedModes) || supportedModes.length === 0) {
    return {
      state: "unknown",
      requiredMode,
      message: `${name}: permission support unknown. Start may fail.`,
    };
  }
  const normalized = supportedModes.filter(
    (m): m is PermissionMode => m === "auto" || m === "accept-edits" || m === "full",
  );
  if (normalized.length === 0) {
    return {
      state: "unknown",
      requiredMode,
      message: `${name}: permission support unknown. Start may fail.`,
    };
  }
  if (normalized.includes(requiredMode)) {
    return { state: "ok", requiredMode };
  }
  const supportedLabels = normalized.map((m) => PERMISSION_LABELS[m]).join(", ");
  return {
    state: "incompatible",
    requiredMode,
    supportedModes: normalized,
    message: `${name} does not support "${modeLabel}" (supports: ${supportedLabels}).`,
    remedy: "Pick a different provider, or change permissions in Machines and permissions.",
  };
}

export const SHADOW_MODE_LABELS: Record<"off" | "next" | "sensitive", string> = {
  off: "Off",
  next: "Next N pull requests",
  sensitive: "Sensitive pull requests only",
};

export type MergePolicy = (typeof MERGE_POLICIES)[number];
export type MergeChoice = (typeof MERGE_CHOICES)[number];
export const MERGE_POLICY_LABELS: Record<MergePolicy, string> = {
  person: "You",
  "when-green": "The Lead when all checks pass",
};
export const MERGE_CHOICE_LABELS: Record<MergeChoice, string> = {
  person: "You",
  "when-green": "The Lead when all checks pass",
  "when-green-all": "The Lead merges every green PR",
};

export const PROJECT_MODE_LABELS: Record<string, string> = {
  auto: "Detect",
  greenfield: "New project (Greenfield)",
  brownfield: "Existing code (Brownfield)",
};

export type ProviderReadinessIssue = {
  kind: "signed_out" | "not_installed" | "unsupported_version" | "unavailable";
  shortLabel: string;
  quotaNote: string;
  warningDetail: string;
  remedy: (providerName: string) => string;
};

/** Single shared rule for whether a provider can start on a host across role lists, Quota, warnings, and Who would start now. */
export function describeProviderReadiness(
  prov: { available?: boolean; signedOut?: boolean; status?: string },
  hostName?: string | null,
): ProviderReadinessIssue | null {
  const status = prov.status ?? (prov.signedOut ? "unauthenticated" : prov.available === false ? "unavailable" : "ready");
  if (status === "ready" && prov.available !== false && prov.signedOut !== true) return null;
  const where = hostName ? ` on ${hostName}` : "";
  if (status === "unauthenticated" || status === "expired" || prov.signedOut === true) {
    return {
      kind: "signed_out",
      shortLabel: `signed out${where}`,
      quotaNote: `Signed out${where}.`,
      warningDetail: `is signed out${where}. It will be skipped until you sign in.`,
      remedy: (name) => `Sign in to ${name} or pick another provider.`,
    };
  }
  if (status === "not_installed") {
    return {
      kind: "not_installed",
      shortLabel: `not installed${where}`,
      quotaNote: `Not installed${where || " on this machine"}.`,
      warningDetail: `is not installed${where}. Install it or pick another provider.`,
      remedy: (name) => `Install ${name} or pick another provider.`,
    };
  }
  if (status === "unsupported_version") {
    return {
      kind: "unsupported_version",
      shortLabel: `outdated${where}`,
      quotaNote: `Outdated version${where}.`,
      warningDetail: `is outdated${where}. Update it or pick another provider.`,
      remedy: (name) => `Update ${name} or pick another provider.`,
    };
  }
  return {
    kind: "unavailable",
    shortLabel: status === "unavailable" ? `unavailable${where}` : `${status}${where}`,
    quotaNote: status === "unavailable" ? `Unavailable${where}.` : `Unavailable (${status})${where}.`,
    warningDetail: `is currently unavailable${where}.`,
    remedy: (name) => `Install or update ${name}, or pick another provider.`,
  };
}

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

export function normalizeChainList(
  entries: ReadonlyArray<string | { provider: string; model: string; reasoningLevel?: string; quotaSource?: string }>,
): NormalizedDisplayEntry[] {
  return entries.map((entry) =>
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

export function normalizeRoleEntries(role: SettingsPageRoleValue): NormalizedDisplayEntry[] {
  if (role.entries && role.entries.length > 0) {
    return normalizeChainList(role.entries);
  }
  return [{ provider: role.providerId, model: role.model, reasoningLevel: role.reasoningLevel, quotaSource: null }];
}

/**
 * Return the list actually used for display, "No fallback" checks, and the editor's starting rows.
 * Uses the server-supplied `effectiveChain` (including built-in lists) when quota rules are on.
 */
export function getEffectiveDisplayEntries(
  row: Pick<SettingsRowDto, "effective" | "effectiveChain">,
  quotaPolicy: QuotaPolicy,
): NormalizedDisplayEntry[] {
  const val = row.effective as SettingsPageRoleValue;
  if (quotaPolicy === "off") {
    return [{ provider: val.providerId, model: val.model, reasoningLevel: val.reasoningLevel, quotaSource: null }];
  }
  if (row.effectiveChain && row.effectiveChain.length > 0) {
    return normalizeChainList(row.effectiveChain);
  }
  return normalizeRoleEntries(val);
}

/**
 * Open an independent RoleDraft from a settings row using the shared `openRoleDraft` rule.
 */
export function buildRoleDraftFromRow(
  role: AgentKey,
  row: Pick<SettingsRowDto, "effective" | "effectiveChain">,
  quotaPolicy: QuotaPolicy,
): RoleDraft {
  const val = row.effective as SettingsPageRoleValue;
  return openRoleDraft({
    role: roleRowFromExec(role, { providerId: val.providerId, model: val.model, reasoningLevel: val.reasoningLevel }, val.shadowCustomModel ?? null),
    entries: val.entries ?? null,
    builtin: row.effectiveChain ?? [],
    off: quotaPolicy === "off",
    agentRole: role,
  });
}

export function formatChainSummary(
  role: SettingsPageRoleValue,
  providers: ReadonlyArray<Pick<SettingsCatalogProvider, "id" | "name">>,
  options?: {
    quotaPolicy?: QuotaPolicy;
    effectiveChain?: SettingsRowDto["effectiveChain"];
  },
): string {
  const entries = options?.quotaPolicy === "off"
    ? [{ provider: role.providerId, model: role.model, reasoningLevel: role.reasoningLevel, quotaSource: null }]
    : options?.effectiveChain && options.effectiveChain.length > 0
      ? normalizeChainList(options.effectiveChain)
      : normalizeRoleEntries(role);
  const names = entries.map((e) => providerDisplayName(e.provider, providers));
  if (names.length === 1) return `${names[0]}, no fallback`;
  return names.join(", then ");
}

export function isSingleProviderChain(
  role: SettingsPageRoleValue,
  quotaPolicy: QuotaPolicy,
  effectiveChain?: SettingsRowDto["effectiveChain"],
): boolean {
  if (quotaPolicy === "off") return true;
  const entries = effectiveChain && effectiveChain.length > 0
    ? normalizeChainList(effectiveChain)
    : normalizeRoleEntries(role);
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
    return MERGE_CHOICE_LABELS[value as MergeChoice] ?? value;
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
        return row && val ? isSingleProviderChain(val, quotaPolicy, row.effectiveChain) : false;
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
      const mc = snapshot.mergeChoice ?? (getRow(snapshot, "mergePolicy")?.effective as MergeChoice | undefined) ?? "person";
      const merge = mc === "person" ? "you merge" : mc === "when-green-all" ? "Lead merges every green PR" : "Lead merges small green PRs";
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

export type TerminalNotice = {
  reason: string;
  /** Working CLI command today, or null when no CLI command exists yet (arrives in PR 3). */
  command: string | null;
};

/**
 * Return working CLI guidance for a protected change made from the page.
 * Never prints unimplemented `bb factory settings ...` commands (PR 3).
 */
export function terminalHelpForSet(
  key: string,
  nextValue: unknown,
  scope: { kind: "defaults" } | { kind: "project"; prefix: string },
): TerminalNotice {
  const noCmdSuffix = "No terminal command exists for this setting yet (coming in the CLI update).";
  if (scope.kind === "defaults") {
    return {
      reason: `This change weakens a default guard or permission, so it cannot run from the page. ${noCmdSuffix} You can edit Defaults in bb\u2019s plugin settings where available.`,
      command: null,
    };
  }
  const p = scope.prefix;
  if (key === "mergePolicy") {
    return {
      reason: "Letting the Lead merge is set only from your own terminal.",
      command: `bb factory merge-policy ${p} ${String(nextValue)}`,
    };
  }
  if (key === "designFixChecksEnabled") {
    return {
      reason: "Shorter plan reviews from round 3 is changed only from your own terminal.",
      command: `bb factory design-fix-checks ${p} ${nextValue ? "on" : "off"}`,
    };
  }
  const guardAlias: Record<string, { label: string; alias: string }> = {
    evidenceContract: { label: "evidence contract", alias: "evidence-contract" },
    designReviewEnabled: { label: "design review", alias: "design-review" },
    holdoutsEnabled: { label: "hidden checks", alias: "holdouts" },
    riskSummaryEnabled: { label: "merge risk summary", alias: "risk-summary" },
    outcomesEnabled: { label: "outcome signals", alias: "outcomes" },
    visualProofEnabled: { label: "screenshots of UI changes", alias: "visual-proof" },
  };
  const info = guardAlias[key];
  if (info) {
    return {
      reason: `Turning ${info.label} off removes a check, so it is done from your own terminal.`,
      command: `bb factory ${info.alias} ${p} off`,
    };
  }
  return {
    reason: `This change weakens a guard or loosens permissions, so it requires your own terminal. ${noCmdSuffix}`,
    command: null,
  };
}

/**
 * Determine whether resetting a project override back to its default is a weakening transition
 * that requires the terminal on the page. Never prints non-existent `settings reset` commands
 * and never labels a pinning command as "use the default".
 */
export function terminalCommandForReset(
  row: SettingsRowDto,
  scope: { kind: "defaults" } | { kind: "project"; prefix: string },
): TerminalNotice | null {
  if (scope.kind !== "project" || row.source !== "project") return null;
  const prev = row.effective;
  const next = row.default;
  if (JSON.stringify(prev) === JSON.stringify(next)) return null;
  const noResetNote = "Going back to the default requires your own terminal, and there is no reset command yet (coming in the CLI update).";
  const permRank: Record<string, number> = { auto: 0, "accept-edits": 1, full: 2 };
  if (row.key === "agentPermissions" && (permRank[String(next)] ?? 0) > (permRank[String(prev)] ?? 0)) {
    return {
      reason: `Going back to default (${PERMISSION_LABELS[next as keyof typeof PERMISSION_LABELS] ?? String(next)}) loosens agent permissions. ${noResetNote}`,
      command: null,
    };
  }
  if (row.key === "designFixChecksEnabled") {
    return {
      reason: `Shorter plan reviews from round 3 is changed only from your own terminal. ${noResetNote} To pin the same value explicitly today, run:`,
      command: `bb factory design-fix-checks ${scope.prefix} ${next ? "on" : "off"}`,
    };
  }
  if (row.key === "mergePolicy" && prev === "person" && next !== "person") {
    return {
      reason: `Going back to default lets the Lead merge pull requests. ${noResetNote} To pin that value explicitly today, run:`,
      command: `bb factory merge-policy ${scope.prefix} ${String(next)}`,
    };
  }
  const guardMap: Record<string, { label: string; pinCmd?: string }> = {
    evidenceContract: { label: "evidence contract", pinCmd: `bb factory evidence-contract ${scope.prefix} off` },
    designReviewEnabled: { label: "design review", pinCmd: `bb factory design-review ${scope.prefix} off` },
    holdoutsEnabled: { label: "hidden checks", pinCmd: `bb factory holdouts ${scope.prefix} off` },
    riskSummaryEnabled: { label: "merge risk summary", pinCmd: `bb factory risk-summary ${scope.prefix} off` },
    outcomesEnabled: { label: "outcome signals", pinCmd: `bb factory outcomes ${scope.prefix} off` },
    visualProofEnabled: { label: "screenshots of UI changes", pinCmd: `bb factory visual-proof ${scope.prefix} off` },
    rafterScans: { label: "Rafter scans" },
    shadowBlocks: { label: "shadow reviewer blocking" },
  };
  if (row.key in guardMap && prev === true && next === false) {
    const info = guardMap[row.key]!;
    return {
      reason: info.pinCmd
        ? `Going back to default turns ${info.label} off. ${noResetNote} To pin it off explicitly today (keeps it overridden), run:`
        : `Going back to default turns ${info.label} off. ${noResetNote}`,
      command: info.pinCmd ?? null,
    };
  }
  if (row.key === "deepReviewLines" && typeof prev === "number" && typeof next === "number" && next > prev) {
    return {
      reason: `Going back to default raises the Reviewer 2 threshold from ${prev} to ${next}. ${noResetNote}`,
      command: null,
    };
  }
  const shadowRank: Record<string, number> = { off: 0, next: 1, sensitive: 2 };
  if (row.key === "shadowMode" && (shadowRank[String(next)] ?? 0) < (shadowRank[String(prev)] ?? 0)) {
    return {
      reason: `Going back to default reduces shadow security coverage (${SHADOW_MODE_LABELS[prev as keyof typeof SHADOW_MODE_LABELS] ?? String(prev)} → ${SHADOW_MODE_LABELS[next as keyof typeof SHADOW_MODE_LABELS] ?? String(next)}). ${noResetNote}`,
      command: null,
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
