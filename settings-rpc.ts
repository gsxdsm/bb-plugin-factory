// Shared RPC schemas and pure formatting helpers for the SF-13 Factory settings page.
import { z } from "zod";
import { AGENT_KEYS, AGENT_LABELS, ROSTER_PRESETS, type AgentKey, type Exec } from "./roster";
import { MERGE_CHOICES } from "./roles";
import { SETTINGS_SECTIONS, type OverlapResult, type QuotaPolicy, type ResolvedSettings, type SettingsSection, type ValueSource } from "./settings";

export const settingsScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("defaults") }),
  z.object({ kind: z.literal("project"), prefix: z.string().trim().min(1).max(20) }),
]);
export type SettingsScopeInput = z.infer<typeof settingsScopeSchema>;

export const settingsRoleExecSchema = z.object({
  providerId: z.string().trim().min(1).max(100),
  model: z.string().trim().min(1).max(200).nullable(),
  reasoningLevel: z.string().trim().min(1).max(100).nullable(),
});

export const settingsChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("set"), key: z.string().trim().min(1).max(60), value: z.unknown() }),
  z.object({ kind: z.literal("reset"), key: z.string().trim().min(1).max(60) }),
  z.object({
    kind: z.literal("preset"),
    preset: z.enum(ROSTER_PRESETS),
    seats: z.array(z.object({ key: z.enum(AGENT_KEYS), proposed: settingsRoleExecSchema })).min(1).max(20),
  }),
]);
export type SettingsChangeInput = z.infer<typeof settingsChangeSchema>;

export const settingsWireChainEntrySchema = z.union([
  z.string(),
  z.object({
    provider: z.string(),
    model: z.string(),
    reasoningLevel: z.string().optional(),
    quotaSource: z.string().optional(),
  }),
]);

export const settingsRowSchema = z.object({
  key: z.string(),
  section: z.enum(SETTINGS_SECTIONS),
  label: z.string(),
  explanation: z.string(),
  effective: z.unknown(),
  default: z.unknown(),
  source: z.enum(["default", "project", "shared"]),
  allowedActions: z.array(z.string()),
  warning: z.string().nullable(),
  affectedProjects: z.array(z.string()),
  effectiveChain: z.array(settingsWireChainEntrySchema).optional(),
  defaultEffectiveChain: z.array(settingsWireChainEntrySchema).optional(),
  chainSource: z.enum(["default", "explicit", "project", "builtin"]).optional(),
  routesViaChain: z.boolean().optional(),
});
export type SettingsRowDto = z.infer<typeof settingsRowSchema>;

export const overlapResultSchema = z.object({
  overlaps: z.boolean(),
  mode: z.enum(["off", "enabled"]),
  sharedProviders: z.array(z.string()),
  detail: z.string(),
  suggestion: z.string(),
});

export const settingsCatalogModelSchema = z.object({
  id: z.string(),
  model: z.string(),
  isDefault: z.boolean(),
  defaultReasoningEffort: z.string(),
  efforts: z.array(z.string()),
});
export type SettingsCatalogModel = z.infer<typeof settingsCatalogModelSchema>;

export const settingsCatalogProviderSchema = z.object({
  id: z.string(),
  name: z.string(),
  available: z.boolean(),
  signedOut: z.boolean(),
  status: z.string(),
  permissionModes: z.array(z.string()).nullable().optional(),
  modelsStatus: z.enum(["ok", "unavailable"]),
  models: z.array(settingsCatalogModelSchema),
  error: z.string().nullable(),
});
export type SettingsCatalogProvider = z.infer<typeof settingsCatalogProviderSchema>;

export const settingsMachineSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  connected: z.boolean(),
  hasCheckout: z.boolean(),
  isProjectHost: z.boolean(),
});
export type SettingsMachineDto = z.infer<typeof settingsMachineSchema>;

export const settingsProjectSummarySchema = z.object({
  prefix: z.string(),
  name: z.string(),
  archived: z.boolean(),
  overrideCount: z.number(),
});
export type SettingsProjectSummaryDto = z.infer<typeof settingsProjectSummarySchema>;

export const settingsTrialSummarySchema = z.object({
  scope: z.enum(["shared", "private"]),
  trialId: z.number(),
  runs: z.number(),
  comparedRuns: z.number(),
});
export type SettingsTrialSummaryDto = z.infer<typeof settingsTrialSummarySchema>;

export const settingsSnapshotSchema = z.object({
  scope: settingsScopeSchema,
  pluginId: z.string(),
  revision: z.string(),
  rows: z.array(settingsRowSchema),
  warnings: z.array(z.string()),
  overlap: overlapResultSchema,
  projectName: z.string().nullable(),
  projectHostId: z.string().nullable(),
  hostId: z.string().nullable(),
  mergeChoice: z.enum(MERGE_CHOICES).optional(),
  catalog: z.object({
    status: z.enum(["ok", "unavailable"]),
    error: z.string().nullable(),
    providers: z.array(settingsCatalogProviderSchema),
  }),
  machines: z.array(settingsMachineSchema),
  trialSummary: settingsTrialSummarySchema,
  factories: z.array(settingsProjectSummarySchema),
});
export type SettingsSnapshotDto = z.infer<typeof settingsSnapshotSchema>;

export const settingsChallengeSchema = z.object({
  token: z.string(),
  reasons: z.array(z.string()),
  suggestions: z.array(z.string()),
});
export type SettingsChallengeDto = z.infer<typeof settingsChallengeSchema>;

export const settingsImpactSchema = z.object({
  affectedProjects: z.array(z.string()),
  unchangedProjects: z.array(z.string()),
  displacedChoices: z.array(z.string()),
  warnings: z.array(z.string()),
  overlaps: z.array(z.object({ scope: z.string(), result: overlapResultSchema })),
  trialChange: z.string().nullable(),
});
export type SettingsImpactDto = z.infer<typeof settingsImpactSchema>;

export const settingsErrorSchema = z.object({
  field: z.string(),
  code: z.string(),
  message: z.string(),
  command: z.string().optional(),
});
export type SettingsErrorDto = z.infer<typeof settingsErrorSchema>;

export const settingsOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("preview"),
    impact: settingsImpactSchema,
    challenge: settingsChallengeSchema.optional(),
  }),
  z.object({
    kind: z.literal("ok"),
    snapshot: settingsSnapshotSchema,
    impact: settingsImpactSchema,
  }),
  z.object({
    kind: z.literal("invalid"),
    errors: z.array(settingsErrorSchema),
  }),
  z.object({
    kind: z.literal("conflict"),
    latest: settingsSnapshotSchema,
  }),
]);
export type SettingsOutcomeDto = z.infer<typeof settingsOutcomeSchema>;

export const settingsPresetSeatSchema = z.object({
  key: z.enum(AGENT_KEYS),
  label: z.string(),
  reviewer: z.boolean(),
  current: settingsRoleExecSchema,
  proposed: settingsRoleExecSchema,
  changed: z.boolean(),
  ticked: z.boolean(),
  why: z.array(z.string()),
  listChoices: z.array(z.string()).optional(),
  listBefore: z.array(settingsWireChainEntrySchema).optional(),
  listAfter: z.array(settingsWireChainEntrySchema).optional(),
});
export type SettingsPresetSeatDto = z.infer<typeof settingsPresetSeatSchema>;

export const settingsPresetPreviewSchema = z.object({
  scope: settingsScopeSchema,
  revision: z.string(),
  preset: z.enum(ROSTER_PRESETS),
  shadowOn: z.boolean(),
  quotaPolicy: z.string(),
  providers: z.array(z.object({ id: z.string(), available: z.boolean() })),
  seats: z.array(settingsPresetSeatSchema),
});
export type SettingsPresetPreviewDto = z.infer<typeof settingsPresetPreviewSchema>;

export const settingsNowWindowSchema = z.object({
  label: z.string(),
  usedPercent: z.number(),
  remainingPercent: z.number(),
  resetsAtMs: z.number().nullable(),
  durationHours: z.number().nullable(),
  scope: z.enum(["global", "model"]),
  modelScope: z.string().nullable(),
});
export type SettingsNowWindowDto = z.infer<typeof settingsNowWindowSchema>;

export const settingsNowProviderSchema = z.object({
  providerId: z.string(),
  providerName: z.string(),
  status: z.enum(["ok", "unknown", "signed_out", "unavailable", "unsupported", "timeout", "error"]),
  freshness: z.enum(["fresh", "stale", "unavailable"]),
  observedAtMs: z.number().nullable(),
  ageMs: z.number().nullable(),
  remainingPercent: z.number().nullable(),
  windows: z.array(settingsNowWindowSchema),
  reasons: z.array(z.string()),
  sharedWithHosts: z.array(z.string()),
  note: z.string().nullable(),
  checking: z.boolean().optional(),
  reused: z.boolean().optional(),
  canRetry: z.boolean().optional(),
  liveReason: z.string().nullable().optional(),
  refused: z.boolean().optional(),
  expiredExhausted: z.boolean().optional(),
});
export type SettingsNowProviderDto = z.infer<typeof settingsNowProviderSchema>;

export const settingsNowRoleSchema = z.object({
  role: z.enum(AGENT_KEYS),
  label: z.string(),
  outcome: z.enum(["start", "cannot_start", "direct"]),
  providerId: z.string().nullable(),
  providerName: z.string().nullable(),
  model: z.string().nullable(),
  reasoningLevel: z.string().nullable(),
  hostId: z.string().nullable(),
  hostName: z.string().nullable(),
  quotaSource: z.string().nullable(),
  reason: z.string(),
  remedy: z.string().nullable(),
  ageMs: z.number().nullable(),
});
export type SettingsNowRoleDto = z.infer<typeof settingsNowRoleSchema>;

export const settingsNowSchema = z.object({
  prefix: z.string(),
  name: z.string(),
  quotaPolicy: z.string(),
  hostId: z.string().nullable(),
  hosts: z.array(z.object({ id: z.string(), name: z.string(), status: z.string() })),
  observedAtMs: z.number(),
  providers: z.array(settingsNowProviderSchema),
  roles: z.array(settingsNowRoleSchema),
  error: z.string().nullable(),
  checkingHostIds: z.array(z.string()).optional(),
});
export type SettingsNowDto = z.infer<typeof settingsNowSchema>;

export const settingsHostQuotaSchema = z.object({
  hostId: z.string(),
  hostName: z.string(),
  observedAtMs: z.number(),
  checking: z.boolean(),
  providers: z.array(settingsNowProviderSchema),
  error: z.string().nullable(),
});
export type SettingsHostQuotaDto = z.infer<typeof settingsHostQuotaSchema>;

import { checkProviderPermissionMode, describeProviderReadiness } from "./settings-page-helpers";

/** Compute scope-specific warnings for unknown machines, unknown/unavailable providers, and overlap. */
export function buildScopeWarnings(args: {
  scope: SettingsScopeInput;
  resolved: ResolvedSettings;
  overlap: OverlapResult;
  catalogStatus: "ok" | "unavailable";
  providers: ReadonlyArray<{ id: string; name: string; available: boolean; signedOut: boolean; status?: string; permissionModes?: readonly string[] | null }>;
  machines: ReadonlyArray<{ id: string; name: string; connected: boolean; hasCheckout: boolean }>;
  baseWarnings: readonly string[];
}): string[] {
  const { scope, resolved, overlap, catalogStatus, providers, machines, baseWarnings } = args;
  const warnings: string[] = [];
  const push = (w: string) => {
    if (!warnings.includes(w)) warnings.push(w);
  };
  for (const w of baseWarnings) push(w);
  if (overlap.overlaps) push(overlap.detail);

  if (machines.length > 0) {
    const pool = resolved.scalars.machinePool;
    for (const hostId of pool) {
      const found = machines.find((m) => m.id === hostId);
      if (!found) {
        push(`Unknown machine "${hostId}" in machine pool; fresh worktrees will not use it.`);
      } else if (scope.kind === "project" && !found.hasCheckout) {
        push(`Machine "${found.name}" does not have a checkout of ${scope.prefix}; fresh worktrees will skip it.`);
      }
    }
  }

  if (catalogStatus === "ok") {
    const providerMap = new Map(providers.map((p) => [p.id, p]));
    for (const role of AGENT_KEYS) {
      const resolvedRole = resolved.roles[role];
      const list = resolvedRole.effectiveChain;
      for (const entry of list) {
        const prov = providerMap.get(entry.provider);
        if (!prov) {
          push(`${AGENT_LABELS[role]}: unknown provider "${entry.provider}". Remove or replace it.`);
        } else {
          const issue = describeProviderReadiness(prov);
          if (issue) push(`${AGENT_LABELS[role]}: ${prov.name} ${issue.warningDetail}`);
          if (Array.isArray(prov.permissionModes) && prov.permissionModes.length > 0) {
            const compat = checkProviderPermissionMode(prov.id, resolved.scalars.agentPermissions, prov.permissionModes, prov.name);
            if (compat.state === "incompatible") {
              push(`${AGENT_LABELS[role]}: ${compat.message}`);
            }
          }
        }
      }
    }
  }

  return warnings;
}

export function countProjectOverrides(resolved: ResolvedSettings): number {
  let count = 0;
  for (const source of Object.values(resolved.sources)) {
    if (source === "project") count += 1;
  }
  for (const role of AGENT_KEYS) {
    if (resolved.roles[role].source === "project") count += 1;
  }
  return count;
}

export type SettingsPageRoleValue = {
  providerId: string;
  model: string | null;
  reasoningLevel: string | null;
  entries: Array<string | { provider: string; model: string; reasoningLevel?: string; quotaSource?: string }> | null;
  shadowCustomModel?: string | null;
};

export type SettingsPageSectionMeta = {
  slug: SettingsSection;
  label: string;
  group: "everyday" | "advanced";
};

export type RoleExecSummary = Exec;
export type SettingValueSource = ValueSource;
