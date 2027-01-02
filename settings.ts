import { createHash } from "node:crypto";
import { z } from "zod";
import { MERGE_POLICIES, PROJECT_MODES } from "./roles";
import { AGENT_KEYS, AGENT_LABELS, type AgentKey, type Exec } from "./roster";
import { reconcileExplicitRoleEdit } from "./role-ownership";
import { chainEntrySchema, dedupeChainEntries, defaultChain, normalizeChainEntry, parseProviderChains, validateChainEntries, type ChainEntry } from "./routing";

export const QUOTA_POLICIES = ["off", "most_quota", "exhausted", "balanced", "save_quota", "critical_ops"] as const;
export type QuotaPolicy = (typeof QUOTA_POLICIES)[number];

export const PERMISSION_MODES = ["auto", "accept-edits", "full"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
const PERMISSION_RANK: Record<PermissionMode, number> = { auto: 0, "accept-edits": 1, full: 2 };

export const SHADOW_MODES = ["off", "next", "sensitive"] as const;
export type ShadowMode = (typeof SHADOW_MODES)[number];
const SHADOW_MODE_RANK: Record<ShadowMode, number> = { off: 0, next: 1, sensitive: 2 };

export const SETTINGS_SECTIONS = [
  "providers",
  "quota",
  "machines",
  "reviews",
  "planning",
  "upkeep",
  "trial",
  "keys",
  "migration",
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Roles that route through provider chains only when quotaPolicy !== "off" and an explicit valid list is set. */
export const AUXILIARY_ROLES: readonly AgentKey[] = ["designreview", "scenarios", "comparison"];

export const DEFAULT_PROVIDERS: Record<AgentKey, string> = {
  lead: "claude-code",
  plan: "claude-code",
  explore: "claude-code",
  build: "claude-code",
  qa: "codex",
  design: "claude-code",
  review1: "codex",
  review2: "codex",
  security: "claude-code",
  shadow: "acp-cursor",
  designreview: "codex",
  scenarios: "codex",
  risk: "codex",
  comparison: "claude-code",
};

export const NATIVE_INHERITABLE_KEYS = [
  "quotaPolicy",
  "machinePool",
  "agentPermissions",
  "prReviews",
  "deepReviewLines",
  "rafterScans",
  "mergeCards",
  "superviseAgents",
  "nightlyChecks",
  "leadCompactAtTokens",
  "shadowMode",
  "shadowBlocks",
  "shadowPrs",
] as const;
export type NativeInheritableKey = (typeof NATIVE_INHERITABLE_KEYS)[number];

export const FACTORY_OWNED_DEFAULT_KEYS = [
  "mergePolicy",
  "evidenceContract",
  "tracksEnabled",
  "designReviewEnabled",
  "designFixChecksEnabled",
  "holdoutsEnabled",
  "riskSummaryEnabled",
  "outcomesEnabled",
  "visualProofEnabled",
  "taskCleanupEnabled",
  "projectMode",
] as const;
export type FactoryOwnedDefaultKey = (typeof FACTORY_OWNED_DEFAULT_KEYS)[number];

export const INHERITABLE_SCALAR_KEYS = [...NATIVE_INHERITABLE_KEYS, ...FACTORY_OWNED_DEFAULT_KEYS] as const;
export type InheritableScalarKey = (typeof INHERITABLE_SCALAR_KEYS)[number];

export const TRIAL_SCALAR_KEYS: readonly InheritableScalarKey[] = ["shadowMode", "shadowBlocks", "shadowPrs"];
export const TRIAL_ROLE_KEYS: readonly AgentKey[] = ["shadow", "comparison"];

export const SECRET_KEYS = ["rafterApiKey", "rafterGithubToken"] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];

export const MIGRATION_KEYS = ["migrationHold", "migrationReview", "allowFactoryStage"] as const;
export type MigrationKey = (typeof MIGRATION_KEYS)[number];

export type SettingKey = InheritableScalarKey | AgentKey | SecretKey | MigrationKey | "providerChains";
export type SettingScopeKind = "inheritable" | "role" | "shared" | "migration" | "aggregate";
export type SettingAuthority = "page" | "tighten-only" | "terminal-only" | "secret";
export type ValueSource = "default" | "project" | "shared";
export type SettingsScope = { kind: "defaults" } | { kind: "project"; prefix: string };
export type SettingsCaller =
  | { kind: "page" }
  | { kind: "cli-person" }
  | { kind: "cli-agent"; threadId: string };

export const machinePoolSchema = z.array(z.string().trim().min(1).max(200)).transform((ids) => [...new Set(ids)]);

/**
 * Synchronous schema for the native `machinePool` string setting.
 * Blank keeps the default; rejects empty items (extra commas) and duplicates without transforming.
 */
export const machinePoolSettingSchema: z.ZodType<string, string> = z.string().superRefine((raw, ctx) => {
  const trimmed = raw.trim();
  if (!trimmed) return;
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const id = part.trim();
    if (!id) {
      ctx.addIssue({ code: "custom", message: "machinePool contains an empty machine ID; remove extra commas." });
      return;
    }
    if (seen.has(id)) {
      ctx.addIssue({ code: "custom", message: `Duplicate machine ID "${id}" in machinePool.` });
      return;
    }
    seen.add(id);
  }
});

function parseSavedProviderChainsObject(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

/**
 * Synchronous schema for the native `providerChains` string setting so `bb plugin config`
 * refuses broken JSON, unknown roles, empty lists, duplicate entries, wrong types, and >8 entries
 * before saving, without transforming values (required by StandardSchemaV1).
 * When `getCurrentRaw` is supplied, unchanged legacy entries for other roles are preserved so
 * a preset or single-role editor is not blocked by an older mistake in another role.
 */
export function createProviderChainsSettingSchema(getCurrentRaw?: () => string | undefined): z.ZodType<string, string> {
  return z.string().superRefine((raw, ctx) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      ctx.addIssue({ code: "custom", message: `providerChains must be valid JSON (${String(error)}).` });
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      ctx.addIssue({ code: "custom", message: "providerChains must be a JSON object mapping role names to lists of 1 to 8 entries." });
      return;
    }
    const saved = parseSavedProviderChainsObject(getCurrentRaw?.());
    for (const [role, value] of Object.entries(parsed)) {
      if (saved !== null && Object.prototype.hasOwnProperty.call(saved, role) && canonicalJson(value) === canonicalJson(saved[role])) {
        continue;
      }
      if (!AGENT_KEYS.some((key) => key === role)) {
        ctx.addIssue({ code: "custom", message: `Unknown provider chain role "${role}".` });
        return;
      }
      const validated = validateChainEntries(value);
      if (!validated.ok) {
        ctx.addIssue({ code: "custom", message: `Invalid provider chain for "${role}" ${validated.error}.` });
        return;
      }
      if (Array.isArray(value) && validated.entries.length < value.length) {
        ctx.addIssue({ code: "custom", message: `Duplicate entry in provider chain for "${role}".` });
        return;
      }
    }
  });
}

export const providerChainsSettingSchema: z.ZodType<string, string> = createProviderChainsSettingSchema();

/**
 * Inspect saved `providerChains` JSON and return safe human-readable warnings without quoting
 * raw JSON values or parser error snippets that could echo stored data.
 */
export function safeProviderChainWarnings(json: string): Array<{ id: string; title: string; detail: string }> {
  const trimmed = (json || "").trim();
  if (!trimmed) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return [{
      id: "provider-chains-invalid-json",
      title: "Saved provider list could not be read",
      detail: "The saved providerChains setting is not valid JSON. All role lists are ignored and defaults are used until it is repaired.",
    }];
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return [{
      id: "provider-chains-invalid-shape",
      title: "Saved provider list has an invalid format",
      detail: "The saved providerChains setting must be a JSON object mapping role names to lists. All role lists are ignored and defaults are used until it is repaired.",
    }];
  }
  const warnings: Array<{ id: string; title: string; detail: string }> = [];
  for (const [key, value] of Object.entries(raw)) {
    if (!AGENT_KEYS.some((role) => role === key)) {
      const safeKey = /^[a-zA-Z0-9_-]{1,40}$/.test(key) ? `"${key}"` : "(invalid key name)";
      warnings.push({
        id: `provider-chains-unknown-role:${/^[a-zA-Z0-9_-]{1,40}$/.test(key) ? key : "invalid"}`,
        title: `Unknown role ${safeKey} in saved provider list`,
        detail: `The unrecognized role key ${safeKey} in providerChains is ignored until it is removed or corrected.`,
      });
      continue;
    }
    const validated = validateChainEntries(value);
    if (!validated.ok) {
      const role = key as AgentKey;
      warnings.push({
        id: `provider-chains-invalid-role:${role}`,
        title: `Invalid saved provider list for ${AGENT_LABELS[role]}`,
        detail: `The saved provider list for ${AGENT_LABELS[role]} is invalid (must be 1 to 8 valid entries); using defaults for ${AGENT_LABELS[role]} until it is repaired.`,
      });
    }
  }
  return warnings;
}

export const roleExecValueSchema = z.object({
  providerId: z.string().trim().min(1).max(100),
  model: z.string().trim().min(1).max(200).nullable(),
  reasoningLevel: z.string().trim().min(1).max(100).nullable(),
});

export const roleValueSchema = roleExecValueSchema.extend({
  entries: z.array(chainEntrySchema).min(1).max(8).nullable(),
  shadowCustomModel: z.string().trim().min(1).max(200).nullable().optional(),
});
export type RoleValue = {
  providerId: string;
  model: string | null;
  reasoningLevel: string | null;
  entries: ChainEntry[] | null;
  shadowCustomModel?: string | null;
};

export type WireChainEntry = string | {
  provider: string;
  model: string;
  reasoningLevel?: string;
  quotaSource?: string;
};

/** Convert normalized ChainEntry objects into SF-25 strict wire form (bare string when model is omitted). */
export function toWireChainEntries(entries: readonly ChainEntry[]): WireChainEntry[] {
  return entries.map((entry) =>
    entry.model === undefined
      ? entry.provider
      : {
        provider: entry.provider,
        model: entry.model,
        ...(entry.reasoningLevel === undefined ? {} : { reasoningLevel: entry.reasoningLevel }),
        ...(entry.quotaSource === undefined ? {} : { quotaSource: entry.quotaSource }),
      },
  );
}

export const roleOverrideSchema = roleValueSchema;
export type RoleOverride = RoleValue;

/** Defaults seeded from createFactory (server.ts), NOT old factorySchema missing-field defaults. */
export const factoryDefaultsSchema = z.object({
  mergePolicy: z.enum(MERGE_POLICIES).default("person"),
  evidenceContract: z.boolean().default(true),
  tracksEnabled: z.boolean().default(true),
  designReviewEnabled: z.boolean().default(true),
  designFixChecksEnabled: z.boolean().default(false),
  holdoutsEnabled: z.boolean().default(true),
  riskSummaryEnabled: z.boolean().default(true),
  outcomesEnabled: z.boolean().default(true),
  visualProofEnabled: z.boolean().default(true),
  taskCleanupEnabled: z.boolean().default(true),
  projectMode: z.enum(PROJECT_MODES).default("auto"),
});
export type FactoryDefaults = z.infer<typeof factoryDefaultsSchema>;

/** Original defaults used by createFactory before project-level inheritance existed. */
export const INITIAL_FACTORY_DEFAULTS: FactoryDefaults = factoryDefaultsSchema.parse({});

export const inheritableValuesSchema = z.object({
  quotaPolicy: z.enum(QUOTA_POLICIES),
  machinePool: machinePoolSchema,
  agentPermissions: z.enum(PERMISSION_MODES),
  prReviews: z.boolean(),
  deepReviewLines: z.number().int().min(1).max(100_000),
  rafterScans: z.boolean(),
  mergeCards: z.boolean(),
  superviseAgents: z.boolean(),
  nightlyChecks: z.boolean(),
  leadCompactAtTokens: z.number().int().min(0).max(2_000_000),
  shadowMode: z.enum(SHADOW_MODES),
  shadowBlocks: z.boolean(),
  shadowPrs: z.number().int().min(0).max(50),
  mergePolicy: z.enum(MERGE_POLICIES),
  evidenceContract: z.boolean(),
  tracksEnabled: z.boolean(),
  designReviewEnabled: z.boolean(),
  designFixChecksEnabled: z.boolean(),
  holdoutsEnabled: z.boolean(),
  riskSummaryEnabled: z.boolean(),
  outcomesEnabled: z.boolean(),
  visualProofEnabled: z.boolean(),
  taskCleanupEnabled: z.boolean(),
  projectMode: z.enum(PROJECT_MODES),
});
export type InheritableScalars = z.infer<typeof inheritableValuesSchema>;

export const inheritableScalarOverridesSchema = inheritableValuesSchema.partial();

export const factorySettingsOverridesSchema = z.object({
  initialized: z.boolean().optional(),
  values: inheritableScalarOverridesSchema.optional(),
  roles: z.record(z.string(), roleOverrideSchema).optional(),
  trialId: z.number().int().positive().optional(),
});
export type FactorySettingsOverrides = {
  initialized?: boolean;
  values?: Partial<InheritableScalars>;
  roles?: Partial<Record<AgentKey, RoleOverride>>;
  trialId?: number;
};

export type NativeSettingsSnapshot = {
  quotaPolicy: QuotaPolicy;
  providerChains: string;
  machinePool: string;
  agentPermissions: PermissionMode;
  prReviews: boolean;
  deepReviewLines: number;
  rafterScans: boolean;
  mergeCards: boolean;
  superviseAgents: boolean;
  nightlyChecks: boolean;
  leadCompactAtTokens: number;
  shadowMode: ShadowMode;
  shadowBlocks: boolean;
  shadowPrs: number;
  migrationHold: string;
  migrationReview: string;
  allowFactoryStage: boolean;
  rafterApiKeySet: boolean;
  rafterGithubTokenSet: boolean;
};

export type RosterSnapshot = {
  roles: Record<AgentKey, Exec>;
  shadowCustomModel: string | null;
};

export type FactorySettingsInput = {
  prefix: string;
  archivedAt: string | null;
  mergePolicy: FactoryDefaults["mergePolicy"];
  mergeLarge?: boolean;
  evidenceContract: boolean;
  tracksEnabled: boolean;
  designReviewEnabled: boolean;
  designFixChecksEnabled: boolean;
  holdoutsEnabled: boolean;
  riskSummaryEnabled: boolean;
  outcomesEnabled: boolean;
  visualProofEnabled: boolean;
  taskCleanupEnabled: boolean;
  projectMode: FactoryDefaults["projectMode"];
  settingsOverrides?: FactorySettingsOverrides;
};

export type ResolvedRole = {
  role: AgentKey;
  exec: Exec;
  shadowCustomModel: string | null;
  /** Explicit validated entries for this role, or null when no explicit list is set. */
  explicitEntries: ChainEntry[] | null;
  /** Effective ordered chain (with quotaPolicy off, single entry from exec.providerId). */
  effectiveChain: ChainEntry[];
  /** True when routing uses the chain rather than the direct seat. */
  routesViaChain: boolean;
  /** Provider ID that would be picked first under the current quota policy. */
  effectiveFirstProvider: string;
  /** When roster and explicit list disagree, names the choice currently inactive. */
  inactiveChoice: string | null;
  warning: string | null;
  source: "default" | "project";
  chainSource: "default" | "explicit" | "project" | "builtin";
};

export type ResolvedSettings = {
  scalars: InheritableScalars;
  defaults: InheritableScalars;
  sources: Record<InheritableScalarKey, ValueSource>;
  roles: Record<AgentKey, ResolvedRole>;
  defaultRoles: Record<AgentKey, ResolvedRole>;
  warnings: string[];
  trial: { scope: "shared" | "private"; trialId: number };
};

export function parseMachinePool(raw: string): string[] {
  return [...new Set((raw || "").split(",").map((id) => id.trim()).filter(Boolean))];
}

export function formatMachinePool(pool: readonly string[]): string {
  return [...new Set(pool.map((id) => id.trim()).filter(Boolean))].join(",");
}

export function isAgentKey(key: string): key is AgentKey {
  return (AGENT_KEYS as readonly string[]).includes(key);
}

export function isNativeInheritableKey(key: string): key is NativeInheritableKey {
  return (NATIVE_INHERITABLE_KEYS as readonly string[]).includes(key);
}

export function isFactoryOwnedDefaultKey(key: string): key is FactoryOwnedDefaultKey {
  return (FACTORY_OWNED_DEFAULT_KEYS as readonly string[]).includes(key);
}

export function isInheritableScalarKey(key: string): key is InheritableScalarKey {
  return (INHERITABLE_SCALAR_KEYS as readonly string[]).includes(key);
}

export function isSecretKey(key: string): key is SecretKey {
  return (SECRET_KEYS as readonly string[]).includes(key);
}

export function isMigrationKey(key: string): key is MigrationKey {
  return (MIGRATION_KEYS as readonly string[]).includes(key);
}

export function isTrialKey(key: string): boolean {
  return (TRIAL_SCALAR_KEYS as readonly string[]).includes(key) || (TRIAL_ROLE_KEYS as readonly string[]).includes(key);
}

export function hasTrialOverride(overrides?: FactorySettingsOverrides): boolean {
  if (!overrides) return false;
  if (overrides.values) {
    for (const key of TRIAL_SCALAR_KEYS) {
      if (overrides.values[key] !== undefined) return true;
    }
  }
  if (overrides.roles) {
    for (const key of TRIAL_ROLE_KEYS) {
      if (overrides.roles[key] !== undefined) return true;
    }
  }
  return false;
}

export type SettingRegistryEntry = {
  key: SettingKey;
  section: SettingsSection;
  scope: SettingScopeKind;
  label: string;
  explanation: string;
  authority: SettingAuthority;
  defaultSource: "native" | "agents" | "factory-defaults" | "none";
  codec: z.ZodTypeAny;
  defaultReader: (native: NativeSettingsSnapshot, factoryDefaults: FactoryDefaults, roster: RosterSnapshot) => unknown;
  cliCommand?: (prefix: string, value: unknown) => string;
};

const BOOL_SCALAR_META: Record<
  | "prReviews" | "rafterScans" | "mergeCards" | "superviseAgents" | "nightlyChecks" | "shadowBlocks"
  | "evidenceContract" | "tracksEnabled" | "designReviewEnabled" | "designFixChecksEnabled"
  | "holdoutsEnabled" | "riskSummaryEnabled" | "outcomesEnabled" | "visualProofEnabled" | "taskCleanupEnabled",
  { section: SettingsSection; label: string; explanation: string; authority: SettingAuthority; defaultSource: "native" | "factory-defaults"; cliAlias?: string }
> = {
  prReviews: { section: "reviews", label: "Run pull request work automatically", explanation: "Start reviewers and update pull requests automatically.", authority: "page", defaultSource: "native", cliAlias: "reviews" },
  rafterScans: { section: "reviews", label: "Scan with Rafter", explanation: "Run a Rafter security scan before the Security reviewer starts.", authority: "tighten-only", defaultSource: "native" },
  mergeCards: { section: "reviews", label: "Merge card in the Lead's chat", explanation: "Show a merge confirmation card in the Lead's chat when a PR is ready.", authority: "page", defaultSource: "native" },
  superviseAgents: { section: "upkeep", label: "Retry a failed agent once", explanation: "Retry an interrupted agent once when Provider retry does not own the failure.", authority: "page", defaultSource: "native" },
  nightlyChecks: { section: "upkeep", label: "Nightly check", explanation: "Run daily board, ledger, and stalled-task checks without messaging agents.", authority: "page", defaultSource: "native" },
  shadowBlocks: { section: "trial", label: "Its changes hold the pull request", explanation: "Keep a PR in draft when the shadow security reviewer requests changes.", authority: "tighten-only", defaultSource: "native" },
  evidenceContract: { section: "reviews", label: "Require QA and full review evidence", explanation: "Require QA pass and file-by-file reviewer coverage before ready/merge.", authority: "tighten-only", defaultSource: "factory-defaults", cliAlias: "evidence-contract" },
  tracksEnabled: { section: "planning", label: "Let the Lead pick a route per task", explanation: "Enable direct, plan, and explore tracks for tasks.", authority: "page", defaultSource: "factory-defaults", cliAlias: "tracks" },
  designReviewEnabled: { section: "planning", label: "Review plans before building", explanation: "Run fresh design reviewers on READY plans before a Builder starts.", authority: "tighten-only", defaultSource: "factory-defaults", cliAlias: "design-review" },
  designFixChecksEnabled: { section: "planning", label: "Shorter plan reviews from round 3", explanation: "From round 3, re-check only prior findings with Blockers holding the plan.", authority: "terminal-only", defaultSource: "factory-defaults", cliAlias: "design-fix-checks" },
  holdoutsEnabled: { section: "planning", label: "Hidden checks for QA", explanation: "Draft private holdout scenarios that only QA and the person can read.", authority: "tighten-only", defaultSource: "factory-defaults", cliAlias: "holdouts" },
  riskSummaryEnabled: { section: "reviews", label: "Merge risk summary", explanation: "Post a merge-risk summary on ready PRs and merge cards.", authority: "tighten-only", defaultSource: "factory-defaults", cliAlias: "risk-summary" },
  outcomesEnabled: { section: "upkeep", label: "Watch merged work for 14 days", explanation: "Watch merged PRs for reverts and base-branch CI failures.", authority: "tighten-only", defaultSource: "factory-defaults", cliAlias: "outcomes" },
  visualProofEnabled: { section: "reviews", label: "Screenshots of UI changes", explanation: "Ask QA to attach screenshots for UI changes.", authority: "tighten-only", defaultSource: "factory-defaults", cliAlias: "visual-proof" },
  taskCleanupEnabled: { section: "upkeep", label: "Clean up finished tasks", explanation: "Clear caches at Done and archive finished task worktrees after 24 hours.", authority: "page", defaultSource: "factory-defaults", cliAlias: "cleanup" },
};

function buildRegistry(): Record<SettingKey, SettingRegistryEntry> {
  const entries: Partial<Record<SettingKey, SettingRegistryEntry>> = {
    quotaPolicy: {
      key: "quotaPolicy",
      section: "quota",
      scope: "inheritable",
      label: "When a provider runs low",
      explanation: "Controls whether roles stay on their first choice or switch across providers using quota.",
      authority: "page",
      defaultSource: "native",
      codec: z.enum(QUOTA_POLICIES),
      defaultReader: (native) => native.quotaPolicy,
    },
    providerChains: {
      key: "providerChains",
      section: "providers",
      scope: "aggregate",
      label: "Each role's provider list",
      explanation: "Legacy aggregate provider chain JSON; configure each role individually.",
      authority: "page",
      defaultSource: "native",
      codec: z.string(),
      defaultReader: (native) => native.providerChains,
    },
    machinePool: {
      key: "machinePool",
      section: "machines",
      scope: "inheritable",
      label: "Machines for new worktrees",
      explanation: "Machines allowed for fresh Builder, Explorer, and Designer worktrees. Empty means default placement.",
      authority: "page",
      defaultSource: "native",
      codec: machinePoolSchema,
      defaultReader: (native) => parseMachinePool(native.machinePool),
    },
    agentPermissions: {
      key: "agentPermissions",
      section: "machines",
      scope: "inheritable",
      label: "Agent permissions",
      explanation: "Controls whether new agents ask first, edit files freely, or never ask.",
      authority: "tighten-only",
      defaultSource: "native",
      codec: z.enum(PERMISSION_MODES),
      defaultReader: (native) => native.agentPermissions,
    },
    deepReviewLines: {
      key: "deepReviewLines",
      section: "reviews",
      scope: "inheritable",
      label: "Add Reviewer 2 above N changed lines",
      explanation: "Require Reviewer 2 when total additions plus deletions exceed this threshold.",
      authority: "tighten-only",
      defaultSource: "native",
      codec: z.number().int().min(1).max(100_000),
      defaultReader: (native) => native.deepReviewLines,
    },
    leadCompactAtTokens: {
      key: "leadCompactAtTokens",
      section: "upkeep",
      scope: "inheritable",
      label: "Shorten the Lead's memory above N tokens",
      explanation: "Compact an idle Lead above this context size. Set 0 to turn it off.",
      authority: "page",
      defaultSource: "native",
      codec: z.number().int().min(0).max(2_000_000),
      defaultReader: (native) => native.leadCompactAtTokens,
    },
    shadowMode: {
      key: "shadowMode",
      section: "trial",
      scope: "inheritable",
      label: "When it runs",
      explanation: "Run the shadow security reviewer off, on the next N PRs, or on sensitive PRs.",
      authority: "tighten-only",
      defaultSource: "native",
      codec: z.enum(SHADOW_MODES),
      defaultReader: (native) => native.shadowMode,
    },
    shadowPrs: {
      key: "shadowPrs",
      section: "trial",
      scope: "inheritable",
      label: "Pull requests left",
      explanation: "Remaining pull requests in the current next-N shadow reviewer trial.",
      authority: "tighten-only",
      defaultSource: "native",
      codec: z.number().int().min(0).max(50),
      defaultReader: (native) => native.shadowPrs,
    },
    mergePolicy: {
      key: "mergePolicy",
      section: "reviews",
      scope: "inheritable",
      label: "Who merges pull requests",
      explanation: "Keep merging with you, or let the Lead merge small non-sensitive green PRs.",
      authority: "tighten-only",
      defaultSource: "factory-defaults",
      codec: z.enum(MERGE_POLICIES),
      defaultReader: (_n, defaults) => defaults.mergePolicy,
      cliCommand: (prefix, value) => `merge-policy ${prefix} ${String(value)}`,
    },
    projectMode: {
      key: "projectMode",
      section: "planning",
      scope: "inheritable",
      label: "Project type",
      explanation: "Auto-detect Greenfield vs Brownfield, or set it explicitly.",
      authority: "page",
      defaultSource: "factory-defaults",
      codec: z.enum(PROJECT_MODES),
      defaultReader: (_n, defaults) => defaults.projectMode,
    },
    rafterApiKey: {
      key: "rafterApiKey",
      section: "keys",
      scope: "shared",
      label: "Rafter key",
      explanation: "Shared API key for Rafter security scans. Never shown after saving.",
      authority: "secret",
      defaultSource: "native",
      codec: z.string(),
      defaultReader: (native) => ({ set: native.rafterApiKeySet }),
    },
    rafterGithubToken: {
      key: "rafterGithubToken",
      section: "keys",
      scope: "shared",
      label: "GitHub token for Rafter",
      explanation: "Optional shared read-only token for private repository scans. Never shown after saving.",
      authority: "secret",
      defaultSource: "native",
      codec: z.string(),
      defaultReader: (native) => ({ set: native.rafterGithubTokenSet }),
    },
    migrationHold: {
      key: "migrationHold",
      section: "migration",
      scope: "migration",
      label: "Pause one factory during migration",
      explanation: "Hold background work and merges for one factory prefix during migration.",
      authority: "terminal-only",
      defaultSource: "native",
      codec: z.string(),
      defaultReader: (native) => native.migrationHold,
    },
    migrationReview: {
      key: "migrationReview",
      section: "migration",
      scope: "migration",
      label: "Let reviewers finish one paused pull request",
      explanation: "Permit one PR number:SHA re-review pass while a migration hold is active.",
      authority: "terminal-only",
      defaultSource: "native",
      codec: z.string(),
      defaultReader: (native) => native.migrationReview,
    },
    allowFactoryStage: {
      key: "allowFactoryStage",
      section: "migration",
      scope: "migration",
      label: "Allow copying from the old plugin",
      explanation: "One-time opt-in for isolated migration staging commands.",
      authority: "terminal-only",
      defaultSource: "native",
      codec: z.boolean(),
      defaultReader: (native) => native.allowFactoryStage,
    },
  };

  for (const [key, meta] of Object.entries(BOOL_SCALAR_META)) {
    const typedKey = key as keyof typeof BOOL_SCALAR_META;
    entries[typedKey] = {
      key: typedKey,
      section: meta.section,
      scope: "inheritable",
      label: meta.label,
      explanation: meta.explanation,
      authority: meta.authority,
      defaultSource: meta.defaultSource,
      codec: z.boolean(),
      defaultReader: (native, defaults) =>
        meta.defaultSource === "native" ? native[typedKey as NativeInheritableKey] : defaults[typedKey as FactoryOwnedDefaultKey],
      ...(meta.cliAlias === undefined
        ? {}
        : {
          cliCommand: (prefix: string, value: unknown) =>
            meta.cliAlias === "reviews"
              ? `reviews ${value ? "resume" : "pause"} ${prefix}`
              : `${meta.cliAlias} ${prefix} ${value ? "on" : "off"}`,
        }),
    };
  }

  for (const role of AGENT_KEYS) {
    entries[role] = {
      key: role,
      section: role === "shadow" || role === "comparison" ? "trial" : "providers",
      scope: "role",
      label: AGENT_LABELS[role],
      explanation: `Provider, model, reasoning level, and fallback order for ${AGENT_LABELS[role]}.`,
      authority: "page",
      defaultSource: "agents",
      codec: roleValueSchema,
      defaultReader: (native, _defaults, roster) => {
        const parsed = parseProviderChains(native.providerChains);
        return {
          ...roster.roles[role],
          entries: parsed.chains[role] ? toWireChainEntries(parsed.chains[role]!) as ChainEntry[] : null,
          ...(role === "shadow" ? { shadowCustomModel: roster.shadowCustomModel } : {}),
        };
      },
    };
  }

  return entries as Record<SettingKey, SettingRegistryEntry>;
}

export const SETTINGS_REGISTRY: Readonly<Record<SettingKey, SettingRegistryEntry>> = buildRegistry();

/**
 * Adopt an uninitialized factory record into sparse overrides without changing behavior.
 * Compares the already-parsed legacy record against createFactory defaults (NOT missing-field
 * defaults), keeping only actual differences plus legacy pause state as prReviews: false.
 */
export function adoptLegacyFactory(
  factory: FactorySettingsInput,
  legacyPaused: boolean,
  originalDefaults: FactoryDefaults = INITIAL_FACTORY_DEFAULTS,
): FactorySettingsOverrides {
  if (factory.settingsOverrides?.initialized === true) {
    return factory.settingsOverrides;
  }
  const values: Partial<InheritableScalars> = { ...(factory.settingsOverrides?.values ?? {}) };
  for (const key of FACTORY_OWNED_DEFAULT_KEYS) {
    if (values[key] !== undefined) continue;
    const current = factory[key];
    if (current !== originalDefaults[key]) {
      (values as Record<string, unknown>)[key] = current;
    }
  }
  if (legacyPaused && values.prReviews === undefined) {
    values.prReviews = false;
  }
  const out: FactorySettingsOverrides = {
    initialized: true,
    ...(Object.keys(values).length === 0 ? {} : { values }),
    ...(factory.settingsOverrides?.roles && Object.keys(factory.settingsOverrides.roles).length > 0
      ? { roles: { ...factory.settingsOverrides.roles } }
      : {}),
    ...(factory.settingsOverrides?.trialId !== undefined ? { trialId: factory.settingsOverrides.trialId } : {}),
  };
  return out;
}

export function resolveEffectiveRole(
  role: AgentKey,
  args: {
    quotaPolicy: QuotaPolicy;
    rosterExec: Exec;
    shadowCustomModel: string | null;
    explicitEntries: ChainEntry[] | null;
    source: "default" | "project";
    explicitSource: "default" | "explicit" | "project";
    chainWarning?: string | null;
  },
): ResolvedRole {
  const { quotaPolicy, rosterExec, shadowCustomModel, explicitEntries, source, explicitSource } = args;
  const isAuxiliary = AUXILIARY_ROLES.includes(role);
  const routesViaChain = isAuxiliary
    ? quotaPolicy !== "off" && explicitEntries !== null && explicitEntries.length > 0
    : quotaPolicy !== "off";
  const effectiveChain: ChainEntry[] = !routesViaChain
    ? [{ provider: rosterExec.providerId }]
    : explicitEntries !== null
      ? explicitEntries.map((entry) => ({ ...entry }))
      : defaultChain(role, rosterExec.providerId);
  const effectiveFirstProvider = effectiveChain[0]?.provider ?? rosterExec.providerId;
  const chainSource: ResolvedRole["chainSource"] = !routesViaChain
    ? explicitSource
    : explicitEntries !== null
      ? explicitSource
      : "builtin";

  let inactiveChoice: string | null = null;
  if (quotaPolicy === "off" && explicitEntries !== null && explicitEntries[0] !== undefined && explicitEntries[0].provider !== rosterExec.providerId) {
    inactiveChoice = `Provider list starting with ${explicitEntries[0].provider} is inactive while quota policy is off; using ${rosterExec.providerId}.`;
  } else if (routesViaChain && effectiveFirstProvider !== rosterExec.providerId) {
    inactiveChoice = `Agent choice ${rosterExec.providerId} is inactive while quota policy is ${quotaPolicy}; list starts with ${effectiveFirstProvider}.`;
  } else if (isAuxiliary && quotaPolicy !== "off" && explicitEntries === null) {
    inactiveChoice = `No explicit list set for ${AGENT_LABELS[role]}; uses its direct seat (${rosterExec.providerId}).`;
  }

  return {
    role,
    exec: { ...rosterExec },
    shadowCustomModel: role === "shadow" ? shadowCustomModel : null,
    explicitEntries: explicitEntries === null ? null : explicitEntries.map((entry) => ({ ...entry })),
    effectiveChain,
    routesViaChain,
    effectiveFirstProvider,
    inactiveChoice,
    warning: args.chainWarning ?? null,
    source,
    chainSource,
  };
}

/**
 * Pure resolution of effective settings, defaults, sources, and warnings.
 * Single source of truth for runtime consumers, UI, and CLI.
 */
export function resolveEffectiveSettings(input: {
  native: NativeSettingsSnapshot;
  factoryDefaults: FactoryDefaults;
  roster: RosterSnapshot;
  factory?: FactorySettingsInput;
  legacyPaused?: boolean;
}): ResolvedSettings {
  const { native, factoryDefaults, roster, factory, legacyPaused = false } = input;
  const parsedChains = parseProviderChains(native.providerChains);
  const warnings: string[] = [...parsedChains.warnings];
  const roleWarnings = new Map<AgentKey, string>();
  for (const warning of parsedChains.warnings) {
    for (const role of AGENT_KEYS) {
      if (warning.includes(`"${role}"`)) roleWarnings.set(role, warning);
    }
  }

  const defaults: InheritableScalars = {
    quotaPolicy: native.quotaPolicy,
    machinePool: parseMachinePool(native.machinePool),
    agentPermissions: native.agentPermissions,
    prReviews: native.prReviews,
    deepReviewLines: native.deepReviewLines,
    rafterScans: native.rafterScans,
    mergeCards: native.mergeCards,
    superviseAgents: native.superviseAgents,
    nightlyChecks: native.nightlyChecks,
    leadCompactAtTokens: native.leadCompactAtTokens,
    shadowMode: native.shadowMode,
    shadowBlocks: native.shadowBlocks,
    shadowPrs: native.shadowPrs,
    ...factoryDefaults,
  };

  const defaultRoles = {} as Record<AgentKey, ResolvedRole>;
  for (const role of AGENT_KEYS) {
    const explicit = parsedChains.chains[role] ?? null;
    defaultRoles[role] = resolveEffectiveRole(role, {
      quotaPolicy: defaults.quotaPolicy,
      rosterExec: roster.roles[role],
      shadowCustomModel: role === "shadow" ? roster.shadowCustomModel : null,
      explicitEntries: explicit,
      source: "default",
      explicitSource: explicit === null ? "default" : "explicit",
      chainWarning: roleWarnings.get(role) ?? null,
    });
  }

  if (!factory) {
    const sources = Object.fromEntries(
      INHERITABLE_SCALAR_KEYS.map((key) => [key, key === "shadowPrs" ? "shared" : "default"]),
    ) as Record<InheritableScalarKey, ValueSource>;
    return {
      scalars: { ...defaults, machinePool: [...defaults.machinePool] },
      defaults: { ...defaults, machinePool: [...defaults.machinePool] },
      sources,
      roles: defaultRoles,
      defaultRoles,
      warnings,
      trial: { scope: "shared", trialId: 0 },
    };
  }

  const overrides = factory.settingsOverrides;
  const initialized = overrides?.initialized === true;
  const values = overrides?.values ?? {};
  const roleOverrides = overrides?.roles ?? {};
  const isPrivateTrial = hasTrialOverride(overrides) && overrides?.trialId !== undefined;

  const scalars = { ...defaults, machinePool: [...defaults.machinePool] };
  const sources = {} as Record<InheritableScalarKey, ValueSource>;

  for (const key of INHERITABLE_SCALAR_KEYS) {
    if (key === "prReviews") {
      // Honor the legacy pr-watch-paused flag even on initialized records (e.g. pause during downgrade).
      if (legacyPaused) {
        scalars.prReviews = false;
        sources.prReviews = "project";
      } else if (values.prReviews !== undefined) {
        scalars.prReviews = values.prReviews;
        sources.prReviews = "project";
      } else {
        scalars.prReviews = defaults.prReviews;
        sources.prReviews = "default";
      }
      continue;
    }
    if (key === "shadowPrs") {
      if (values.shadowPrs !== undefined) {
        scalars.shadowPrs = values.shadowPrs;
        sources.shadowPrs = "project";
      } else if (isPrivateTrial) {
        // Never clone a shared remaining budget into a private trial.
        scalars.shadowPrs = 0;
        sources.shadowPrs = "project";
      } else {
        scalars.shadowPrs = defaults.shadowPrs;
        sources.shadowPrs = "shared";
      }
      continue;
    }
    if (values[key] !== undefined) {
      (scalars as Record<string, unknown>)[key] = key === "machinePool"
        ? [...(values.machinePool ?? [])]
        : values[key];
      sources[key] = "project";
    } else if (!initialized && isFactoryOwnedDefaultKey(key)) {
      (scalars as Record<string, unknown>)[key] = factory[key];
      sources[key] = factory[key] !== defaults[key] ? "project" : "default";
    } else {
      sources[key] = "default";
    }
  }

  const roles = {} as Record<AgentKey, ResolvedRole>;
  for (const role of AGENT_KEYS) {
    const override = roleOverrides[role];
    if (override !== undefined) {
      roles[role] = resolveEffectiveRole(role, {
        quotaPolicy: scalars.quotaPolicy,
        rosterExec: { providerId: override.providerId, model: override.model, reasoningLevel: override.reasoningLevel },
        shadowCustomModel: role === "shadow" ? (override.shadowCustomModel ?? null) : null,
        explicitEntries: override.entries === null ? null : dedupeChainEntries(override.entries.map((entry) => normalizeChainEntry(entry as Parameters<typeof normalizeChainEntry>[0]))),
        source: "project",
        explicitSource: override.entries === null ? "default" : "project",
        chainWarning: null,
      });
    } else {
      const explicit = parsedChains.chains[role] ?? null;
      roles[role] = resolveEffectiveRole(role, {
        quotaPolicy: scalars.quotaPolicy,
        rosterExec: roster.roles[role],
        shadowCustomModel: role === "shadow" ? roster.shadowCustomModel : null,
        explicitEntries: explicit,
        source: "default",
        explicitSource: explicit === null ? "default" : "explicit",
        chainWarning: roleWarnings.get(role) ?? null,
      });
    }
  }

  return {
    scalars,
    defaults: { ...defaults, machinePool: [...defaults.machinePool] },
    sources,
    roles,
    defaultRoles,
    warnings,
    trial: isPrivateTrial ? { scope: "private", trialId: overrides!.trialId! } : { scope: "shared", trialId: 0 },
  };
}

/**
 * Resolve execution parameters for a bare chain entry vs an object entry.
 * Bare entry matching the roster provider inherits its roster model (or shadowCustomModel)
 * and reasoning level; other bare entries use their own defaults.
 */
export function resolveChainEntryDefaults(
  role: AgentKey,
  entry: ChainEntry,
  resolvedRole: Pick<ResolvedRole, "exec" | "shadowCustomModel">,
): { providerId: string; model: string | null; reasoningLevel: string | null; quotaSource?: string } {
  if (entry.model !== undefined) {
    return {
      providerId: entry.provider,
      model: entry.model,
      reasoningLevel: entry.reasoningLevel ?? null,
      ...(entry.quotaSource === undefined ? {} : { quotaSource: entry.quotaSource }),
    };
  }
  const matchesRoster = entry.provider === resolvedRole.exec.providerId;
  const model = matchesRoster
    ? (role === "shadow" && resolvedRole.shadowCustomModel !== null ? resolvedRole.shadowCustomModel : resolvedRole.exec.model)
    : null;
  const reasoningLevel = matchesRoster ? resolvedRole.exec.reasoningLevel : null;
  return {
    providerId: entry.provider,
    model,
    reasoningLevel,
    ...(entry.quotaSource === undefined ? {} : { quotaSource: entry.quotaSource }),
  };
}

export type OverlapResult = {
  overlaps: boolean;
  mode: "off" | "enabled";
  sharedProviders: string[];
  detail: string;
  suggestion: string;
};

/** Compare effective Builder and Reviewer 1 providers. */
export function overlapWorsened(before: OverlapResult, after: OverlapResult): boolean {
  if (!after.overlaps) return false;
  if (!before.overlaps) return true;
  return after.sharedProviders.some((p) => !before.sharedProviders.includes(p));
}

export function builderReview1Overlap(resolved: Pick<ResolvedSettings, "scalars" | "roles">): OverlapResult {
  const mode = resolved.scalars.quotaPolicy === "off" ? "off" : "enabled";
  const build = resolved.roles.build;
  const review1 = resolved.roles.review1;
  if (mode === "off") {
    const overlaps = build.exec.providerId === review1.exec.providerId;
    return {
      overlaps,
      mode,
      sharedProviders: overlaps ? [build.exec.providerId] : [],
      detail: overlaps
        ? `Builder and Reviewer 1 both run on ${build.exec.providerId}.`
        : "Builder and Reviewer 1 use different providers.",
      suggestion: overlaps
        ? `Move Reviewer 1 to a provider other than ${build.exec.providerId}, or choose Save anyway to keep sharing it.`
        : "",
    };
  }
  const buildProviders = new Set(build.effectiveChain.map((entry) => entry.provider));
  const shared = [...new Set(review1.effectiveChain.map((entry) => entry.provider).filter((provider) => buildProviders.has(provider)))];
  const overlaps = shared.length > 0;
  return {
    overlaps,
    mode,
    sharedProviders: shared,
    detail: overlaps
      ? `Builder and Reviewer 1 provider lists overlap on ${shared.join(", ")}.`
      : "Builder and Reviewer 1 provider lists have no providers in common.",
    suggestion: overlaps
      ? `Remove ${shared.join(", ")} from Reviewer 1's list (or replace it with another provider), or choose Save anyway.`
      : "",
  };
}

function chainTupleKey(entry: ChainEntry): string {
  return JSON.stringify([entry.provider, entry.model ?? null, entry.reasoningLevel ?? null, entry.quotaSource ?? null]);
}

export function formatChainTuple(entry: ChainEntry): string {
  if (entry.model === undefined) return entry.provider;
  return `${entry.provider}/${entry.model}${entry.reasoningLevel ? ` · ${entry.reasoningLevel}` : ""}${entry.quotaSource ? ` (quota: ${entry.quotaSource})` : ""}`;
}

export type ChainListOp =
  | { kind: "edit"; nextEntriesRaw: unknown; preserveBareShorthand?: boolean }
  | { kind: "preset"; proposed: Exec };

/**
 * Shared pure list transform for explicit edits, preset promotion, and preset previews.
 * Preserves full (provider, model, reasoningLevel, quotaSource) tuples and relative order
 * except for the requested move.
 */
export function transformChainList(
  currentEntries: ChainEntry[] | null,
  op: ChainListOp,
): { ok: true; entries: ChainEntry[] | null; unchanged: boolean; displaced: string[] } | { ok: false; error: string } {
  const currentDeduped = currentEntries === null ? null : dedupeChainEntries(currentEntries);
  if (op.kind === "preset") {
    const { proposed } = op;
    if (currentDeduped === null) return { ok: true, entries: null, unchanged: true, displaced: [] };
    if (proposed.model === null) {
      const idx = currentDeduped.findIndex((entry) => entry.provider === proposed.providerId);
      if (idx === 0) return { ok: true, entries: currentDeduped, unchanged: true, displaced: [] };
      if (idx > 0) {
        const reordered = [
          currentDeduped[idx]!,
          ...currentDeduped.slice(0, idx),
          ...currentDeduped.slice(idx + 1),
        ];
        return { ok: true, entries: reordered, unchanged: false, displaced: [] };
      }
    }
    if (proposed.model !== null) {
      const exactIdx = currentDeduped.findIndex((entry) =>
        entry.provider === proposed.providerId
        && entry.model === proposed.model
        && (entry.reasoningLevel ?? null) === proposed.reasoningLevel,
      );
      if (exactIdx === 0) return { ok: true, entries: currentDeduped, unchanged: true, displaced: [] };
      if (exactIdx > 0) {
        const reordered = [
          currentDeduped[exactIdx]!,
          ...currentDeduped.slice(0, exactIdx),
          ...currentDeduped.slice(exactIdx + 1),
        ];
        return { ok: true, entries: reordered, unchanged: false, displaced: [] };
      }
    }
    const matchingSource = proposed.model !== null
      ? currentDeduped.find((entry) => entry.provider === proposed.providerId && entry.model === proposed.model)?.quotaSource
      : undefined;
    const promoted: ChainEntry = proposed.model !== null
      ? {
        provider: proposed.providerId,
        model: proposed.model,
        ...(proposed.reasoningLevel !== null ? { reasoningLevel: proposed.reasoningLevel } : {}),
        ...(matchingSource !== undefined ? { quotaSource: matchingSource } : {}),
      }
      : { provider: proposed.providerId };
    const deduped = dedupeChainEntries([promoted, ...currentDeduped]);
    const validated = validateChainEntries(toWireChainEntries(deduped));
    if (!validated.ok) return { ok: false, error: validated.error };
    const unchanged = validated.entries.length === currentDeduped.length
      && validated.entries.every((entry, idx) => chainTupleKey(entry) === chainTupleKey(currentDeduped[idx]!));
    return { ok: true, entries: validated.entries, unchanged, displaced: [] };
  }

  const validated = validateChainEntries(op.nextEntriesRaw);
  if (!validated.ok) return { ok: false, error: validated.error };
  const nextEntries = validated.entries;

  // Preserve a prior object for bare provider shorthand only when uniquely replacing it,
  // never when the prior list already had a bare entry or when the submitted list keeps
  // an explicit model entry for that provider. Reject ambiguous shorthand.
  const previousModelsByProvider = new Map<string, ChainEntry[]>();
  const hadBareProvider = new Set<string>();
  for (const prev of currentDeduped ?? []) {
    if (prev.model === undefined) {
      hadBareProvider.add(prev.provider);
      continue;
    }
    const list = previousModelsByProvider.get(prev.provider) ?? [];
    if (!list.some((item) => chainTupleKey(item) === chainTupleKey(prev))) list.push(prev);
    previousModelsByProvider.set(prev.provider, list);
  }
  const nextExplicitProviders = new Set<string>();
  for (const entry of nextEntries) {
    if (entry.model !== undefined) nextExplicitProviders.add(entry.provider);
  }
  const resolved: ChainEntry[] = [];
  const preserveShorthand = op.preserveBareShorthand !== false;
  for (const entry of nextEntries) {
    if (!preserveShorthand || entry.model !== undefined || hadBareProvider.has(entry.provider) || nextExplicitProviders.has(entry.provider)) {
      resolved.push(entry);
      continue;
    }
    const priorModels = previousModelsByProvider.get(entry.provider) ?? [];
    if (priorModels.length === 1) {
      resolved.push({ ...priorModels[0]! });
      continue;
    }
    if (priorModels.length > 1) {
      return {
        ok: false,
        error: `Ambiguous provider "${entry.provider}": multiple saved model entries exist; specify the model explicitly.`,
      };
    }
    resolved.push(entry);
  }
  const entries = dedupeChainEntries(resolved);
  const unchanged = currentDeduped !== null
    && entries.length === currentDeduped.length
    && entries.every((entry, idx) => chainTupleKey(entry) === chainTupleKey(currentDeduped[idx]!));

  const displaced: string[] = [];
  if (!unchanged) {
    const nextTupleKeys = new Set(entries.map(chainTupleKey));
    for (const prev of currentDeduped ?? []) {
      if (prev.model !== undefined && !nextTupleKeys.has(chainTupleKey(prev))) {
        const label = formatChainTuple(prev);
        if (!displaced.includes(label)) displaced.push(label);
      }
    }
  }
  return { ok: true, entries, unchanged, displaced };
}

export function promotePresetList(
  currentEntries: ChainEntry[] | null,
  proposed: Exec,
): { ok: true; entries: ChainEntry[] | null } | { ok: false; error: string } {
  const transformed = transformChainList(currentEntries, { kind: "preset", proposed });
  if (!transformed.ok) return transformed;
  return { ok: true, entries: transformed.entries };
}

/**
 * Derive a coupled roster + list update when replacing a role's ordered list deliberately.
 * Sets first roster execution to match entries[0], preserves provider-bound model choices on
 * uniquely replaced entries, and discloses any displaced choices.
 */
export function applyChainWithRoster(
  role: AgentKey,
  currentExec: Exec,
  currentCustomModel: string | null,
  currentEntries: ChainEntry[] | null,
  nextEntriesRaw: unknown,
  options?: {
    preserveBareShorthand?: boolean;
    /** True for explicit page edits where the caller sends the intended role tuple and raw list separately. */
    explicitPageEdit?: boolean;
    incomingExec?: Exec;
    incomingCustomModel?: { present: boolean; value: string | null };
  },
): { ok: true; exec: Exec; shadowCustomModel: string | null; entries: ChainEntry[]; displaced: string[] } | { ok: false; error: string } {
  const transformed = transformChainList(currentEntries, {
    kind: "edit",
    nextEntriesRaw,
    preserveBareShorthand: options?.preserveBareShorthand,
  });
  if (!transformed.ok) return transformed;
  const entries = transformed.entries!;
  if (options?.explicitPageEdit && options.incomingExec) {
    return reconcileExplicitRoleEdit({
      role,
      currentExec,
      currentCustomModel,
      currentEntries,
      incomingExec: options.incomingExec,
      incomingEntries: entries,
      incomingCustomModel: options.incomingCustomModel ?? { present: false, value: null },
    });
  }
  if (transformed.unchanged) {
    return {
      ok: true,
      exec: { ...currentExec },
      shadowCustomModel: role === "shadow" ? currentCustomModel : null,
      entries,
      displaced: [],
    };
  }

  const displaced: string[] = [];
  const first = entries[0]!;
  let exec: Exec;
  let shadowCustomModel = role === "shadow" ? currentCustomModel : null;
  const explicitClear = options?.preserveBareShorthand === false;

  if (first.provider === currentExec.providerId) {
    const nextModel = first.model !== undefined ? first.model : (explicitClear ? null : currentExec.model);
    const nextReasoning = first.reasoningLevel !== undefined ? first.reasoningLevel : (explicitClear ? null : currentExec.reasoningLevel);
    if (explicitClear && currentExec.model !== null && nextModel === null) {
      displaced.push(`${currentExec.providerId}/${currentExec.model}`);
    }
    if (explicitClear && currentExec.reasoningLevel !== null && nextReasoning === null) {
      displaced.push(`${currentExec.providerId}/${currentExec.reasoningLevel} (reasoning level)`);
    }
    exec = {
      providerId: first.provider,
      model: nextModel,
      reasoningLevel: nextReasoning,
    };
  } else {
    if (currentExec.model !== null) {
      displaced.push(`${currentExec.providerId}/${currentExec.model}`);
    }
    if (role === "shadow" && currentCustomModel !== null) {
      displaced.push(`${currentExec.providerId}/${currentCustomModel} (custom shadow model)`);
      shadowCustomModel = null;
    }
    exec = {
      providerId: first.provider,
      model: first.model ?? null,
      reasoningLevel: first.reasoningLevel ?? null,
    };
  }

  for (const label of transformed.displaced) {
    if (!displaced.includes(label)) displaced.push(label);
  }

  return { ok: true, exec, shadowCustomModel, entries, displaced };
}

export type AuthorityResult =
  | { allowed: true; requiresConfirm?: string }
  | { allowed: false; reason: string; command: string };

/**
 * Enforce person-only and tightening-only authority rules across page RPC, CLI person, and agent threads.
 * Checks each effective transition `prev -> next`, catching both direct edits and resets to weaker defaults.
 */
export function checkTransitionAuthority(args: {
  caller: SettingsCaller;
  key: SettingKey;
  prev: unknown;
  next: unknown;
  scope: SettingsScope;
  effectiveShadowMode?: ShadowMode;
}): AuthorityResult {
  const { caller, key, prev, next, scope, effectiveShadowMode } = args;
  const cliHint = (cmd?: string) => cmd ?? "";

  if (caller.kind === "cli-agent") {
    return {
      allowed: false,
      reason: "Agents cannot change factory settings, including aliases.",
      command: cliHint(),
    };
  }

  if (isSecretKey(key)) {
    return {
      allowed: false,
      reason: "Secrets are never read or changed through the Factory settings service.",
      command: "Use bb's plugin settings page to update this secret.",
    };
  }

  if (isMigrationKey(key)) {
    if (caller.kind !== "cli-person") {
      return {
        allowed: false,
        reason: "Migration settings can only be changed from your own terminal.",
        command: cliHint(),
      };
    }
    return { allowed: true };
  }

  if (key === "agentPermissions") {
    const prevMode = prev as PermissionMode;
    const nextMode = next as PermissionMode;
    if (caller.kind === "page" && PERMISSION_RANK[nextMode] > PERMISSION_RANK[prevMode]) {
      return {
        allowed: false,
        reason: `Loosening agent permissions (${prevMode} -> ${nextMode}) requires your own terminal.`,
        command: cliHint(),
      };
    }
    if (caller.kind === "cli-person" && nextMode === "full" && prevMode !== "full") {
      return { allowed: true, requiresConfirm: "Switching agent permissions to full (Never ask) lets agents run any command without approval." };
    }
    return { allowed: true };
  }

  if (caller.kind === "cli-person") {
    return { allowed: true };
  }

  // Page caller: reject any weakening transition and both directions of designFixChecksEnabled.
  if (key === "designFixChecksEnabled" && prev !== next) {
    return {
      allowed: false,
      reason: "Shorter plan reviews from round 3 is set only from your own terminal.",
      command: scope.kind === "project" ? `bb factory design-fix-checks ${scope.prefix} ${next ? "on" : "off"}` : cliHint(),
    };
  }
  if (key === "mergePolicy" && prev === "person" && next !== "person") {
    return {
      allowed: false,
      reason: "Letting the Lead merge is set only from your own terminal.",
      command: scope.kind === "project" ? `bb factory merge-policy ${scope.prefix} ${String(next)}` : cliHint(),
    };
  }
  const guardBooleans: ReadonlyArray<{ k: SettingKey; label: string; cmd?: (prefix: string) => string }> = [
    { k: "evidenceContract", label: "Turning the evidence contract off", cmd: (p) => `bb factory evidence-contract ${p} off` },
    { k: "designReviewEnabled", label: "Turning design review off", cmd: (p) => `bb factory design-review ${p} off` },
    { k: "holdoutsEnabled", label: "Turning holdout scenarios off", cmd: (p) => `bb factory holdouts ${p} off` },
    { k: "riskSummaryEnabled", label: "Turning the merge-risk summary off", cmd: (p) => `bb factory risk-summary ${p} off` },
    { k: "outcomesEnabled", label: "Turning outcome signals off", cmd: (p) => `bb factory outcomes ${p} off` },
    { k: "visualProofEnabled", label: "Turning visual proof off", cmd: (p) => `bb factory visual-proof ${p} off` },
    { k: "rafterScans", label: "Turning Rafter scans off" },
    { k: "shadowBlocks", label: "Turning shadow reviewer blocking off" },
  ];
  for (const guard of guardBooleans) {
    if (key === guard.k && prev === true && next === false) {
      return {
        allowed: false,
        reason: `${guard.label} is set only from your own terminal.`,
        command: scope.kind === "project" && guard.cmd ? guard.cmd(scope.prefix) : cliHint(),
      };
    }
  }
  if (key === "deepReviewLines" && typeof prev === "number" && typeof next === "number" && next > prev) {
    return {
      allowed: false,
      reason: `Increasing the second-review threshold (${prev} -> ${next}) is set only from your own terminal.`,
      command: cliHint(),
    };
  }
  if (key === "shadowMode") {
    const prevMode = prev as ShadowMode;
    const nextMode = next as ShadowMode;
    if (SHADOW_MODE_RANK[nextMode] < SHADOW_MODE_RANK[prevMode]) {
      return {
        allowed: false,
        reason: `Reducing shadow security trial coverage (${prevMode} -> ${nextMode}) is set only from your own terminal.`,
        command: cliHint(),
      };
    }
  }
  if (key === "shadowPrs" && typeof prev === "number" && typeof next === "number" && next < prev) {
    if (effectiveShadowMode === "next") {
      return {
        allowed: false,
        reason: `Reducing remaining shadow trial reviews (${prev} -> ${next}) is set only from your own terminal.`,
        command: cliHint(),
      };
    }
  }

  return { allowed: true };
}

/**
 * Check authority for every effective scalar setting whose value changes between `before` and `after`.
 * Catches side-effect transitions such as starting a private trial dropping shadowPrs to 0.
 */
export function checkAllEffectiveTransitions(args: {
  caller: SettingsCaller;
  before: Pick<ResolvedSettings, "scalars">;
  after: Pick<ResolvedSettings, "scalars">;
  scope: SettingsScope;
}): { allowed: true; confirmReasons: string[] } | { allowed: false; key: InheritableScalarKey; reason: string; command: string } {
  const { caller, before, after, scope } = args;
  const confirmReasons: string[] = [];
  for (const key of INHERITABLE_SCALAR_KEYS) {
    const prev = before.scalars[key];
    const next = after.scalars[key];
    if (JSON.stringify(prev) === JSON.stringify(next)) continue;
    const auth = checkTransitionAuthority({
      caller,
      key,
      prev,
      next,
      scope,
      effectiveShadowMode: before.scalars.shadowMode,
    });
    if (!auth.allowed) return { allowed: false, key, reason: auth.reason, command: auth.command };
    if (auth.requiresConfirm && !confirmReasons.includes(auth.requiresConfirm)) {
      confirmReasons.push(auth.requiresConfirm);
    }
  }
  return { allowed: true, confirmReasons };
}

/** Deterministic canonical JSON for revision and confirmation token hashing. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * Opaque revision of displayed settings and relevant defaults.
 * Ignores runtime progress (agents, PRs, plans, trial runs, cleanup timestamps) and NEVER includes secret values.
 */
export function computeSettingsRevision(input: {
  scope: SettingsScope;
  native: NativeSettingsSnapshot;
  factoryDefaults: FactoryDefaults;
  roster: RosterSnapshot;
  factories: readonly FactorySettingsInput[];
  legacyPausedByPrefix?: Readonly<Record<string, boolean>>;
}): string {
  const { scope, native, factoryDefaults, roster, factories, legacyPausedByPrefix = {} } = input;
  const projectSummary = (f: FactorySettingsInput) => ({
    prefix: f.prefix,
    archived: f.archivedAt !== null,
    legacyPaused: legacyPausedByPrefix[f.prefix] === true,
    mergeLarge: f.mergeLarge === true,
    initialized: f.settingsOverrides?.initialized === true,
    overrides: f.settingsOverrides ?? null,
    scalars: f.settingsOverrides?.initialized === true ? null : {
      mergePolicy: f.mergePolicy,
      evidenceContract: f.evidenceContract,
      tracksEnabled: f.tracksEnabled,
      designReviewEnabled: f.designReviewEnabled,
      designFixChecksEnabled: f.designFixChecksEnabled,
      holdoutsEnabled: f.holdoutsEnabled,
      riskSummaryEnabled: f.riskSummaryEnabled,
      outcomesEnabled: f.outcomesEnabled,
      visualProofEnabled: f.visualProofEnabled,
      taskCleanupEnabled: f.taskCleanupEnabled,
      projectMode: f.projectMode,
    },
  });
  const payload = {
    scope,
    native,
    factoryDefaults,
    roster,
    factories: (scope.kind === "project"
      ? factories.filter((f) => f.prefix === scope.prefix)
      : [...factories].sort((a, b) => a.prefix.localeCompare(b.prefix))
    ).map(projectSummary),
  };
  return createHash("sha256").update(canonicalJson(payload)).digest("hex").slice(0, 24);
}

/** Confirmation token bound to the exact revision, proposal, and impact. */
export function computeConfirmToken(input: {
  revision: string;
  scope: SettingsScope;
  change: unknown;
  impact: unknown;
}): string {
  return createHash("sha256").update(canonicalJson(input)).digest("hex").slice(0, 16);
}

/** Copy effective factory-owned scalar fields back onto the record so older readers agree where representable. */
export function syncFactoryRecordFields(
  factory: Pick<FactorySettingsInput, FactoryOwnedDefaultKey> & { mergeLarge?: boolean },
  scalars: Pick<InheritableScalars, FactoryOwnedDefaultKey>,
): void {
  for (const key of FACTORY_OWNED_DEFAULT_KEYS) {
    (factory as Record<string, unknown>)[key] = scalars[key];
  }
  if (scalars.mergePolicy === "person" && "mergeLarge" in factory) {
    factory.mergeLarge = false;
  }
}
