import { z } from "zod";
import type { Committed } from "./factory-storage";
import { AGENT_KEYS, AGENT_LABELS, computePreset, sameExec, type AgentKey, type Exec, type PresetSeat, type RosterCatalog, type RosterPreset } from "./roster";
import { defaultChain, type ChainEntry } from "./routing";
import { execFromRoleRow, openRoleDraft, packRoleDraft, roleRowFromExec, wireToChainEntries, type DraftRow, type RoleRowValue } from "./role-ownership";
import { checkProviderPermissionMode } from "./settings-page-helpers";
import {
  SETTINGS_REGISTRY,
  INITIAL_FACTORY_DEFAULTS,
  FACTORY_OWNED_DEFAULT_KEYS,
  INHERITABLE_SCALAR_KEYS,
  adoptLegacyFactory,
  applyChainWithRoster,
  builderReview1Overlap,
  checkAllEffectiveTransitions,
  checkTransitionAuthority,
  computeConfirmToken,
  computeSettingsRevision,
  factoryDefaultsSchema,
  formatMachinePool,
  hasTrialOverride,
  isAgentKey,
  isFactoryOwnedDefaultKey,
  isInheritableScalarKey,
  isMigrationKey,
  isNativeInheritableKey,
  isSecretKey,
  isTrialKey,
  overlapWorsened,
  promotePresetList,
  resolveEffectiveSettings,
  roleExecValueSchema,
  roleValueSchema,
  syncFactoryRecordFields,
  toWireChainEntries,
  type FactoryDefaults,
  type FactorySettingsInput,
  type FactorySettingsOverrides,
  type InheritableScalars,
  type NativeSettingsSnapshot,
  type OverlapResult,
  type ResolvedRole,
  type ResolvedSettings,
  type RoleValue,
  type RosterSnapshot,
  type SettingKey,
  type SettingsCaller,
  type SettingsScope,
  type ValueSource,
  type WireChainEntry,
} from "./settings";

export const FACTORY_DEFAULTS_KV = "factory-defaults";
export const PR_WATCH_PAUSED_PREFIX = "pr-watch-paused:";

export type SettingsChange =
  | { kind: "set"; key: SettingKey; value: unknown }
  | { kind: "reset"; key: SettingKey }
  | { kind: "preset"; preset: RosterPreset; seats: ReadonlyArray<{ key: AgentKey; proposed: Exec }> };

export type SettingsRow = {
  key: SettingKey;
  section: string;
  label: string;
  explanation: string;
  effective: unknown;
  default: unknown;
  source: ValueSource;
  allowedActions: string[];
  warning: string | null;
  affectedProjects: string[];
  effectiveChain?: WireChainEntry[];
  defaultEffectiveChain?: WireChainEntry[];
  chainSource?: "default" | "explicit" | "project" | "builtin";
  routesViaChain?: boolean;
};

export type SettingsSnapshot = {
  scope: SettingsScope;
  pluginId: string;
  revision: string;
  rows: SettingsRow[];
  warnings: string[];
  resolved: ResolvedSettings;
  overlap: OverlapResult;
};

export type SettingsImpact = {
  affectedProjects: string[];
  unchangedProjects: string[];
  displacedChoices: string[];
  warnings: string[];
  overlaps: Array<{ scope: string; result: OverlapResult }>;
  trialChange: string | null;
  presetProposals?: PresetSeat[];
};

export type SettingsChallenge = { token: string; reasons: string[]; suggestions: string[] };
export type SettingsError = { field: string; code: string; message: string; command?: string };
export type SettingsOutcome =
  | { kind: "preview"; impact: SettingsImpact; challenge?: SettingsChallenge }
  | { kind: "ok"; snapshot: SettingsSnapshot; impact: SettingsImpact }
  | { kind: "invalid"; errors: SettingsError[] }
  | { kind: "conflict"; latest: SettingsSnapshot };

export type HostInfo = { id: string; name?: string; status: string; lifecycle: { phase: string } };

export type SettingsServiceDeps<TFactory extends FactorySettingsInput = FactorySettingsInput> = {
  pluginId: string;
  readNativeRaw: () => Promise<Record<string, unknown>>;
  writeNative: (patch: Record<string, unknown>) => Promise<Record<string, unknown>>;
  readRoster: () => Promise<RosterSnapshot>;
  writeRoster: (next: RosterSnapshot) => Promise<RosterSnapshot>;
  readKv: <T = unknown>(key: string) => Promise<T | undefined>;
  writeKv: (key: string, value: unknown) => Promise<void>;
  deleteKv: (key: string) => Promise<void>;
  listFactories: () => Promise<Committed<TFactory>[]>;
  findFactory: (prefix: string) => Promise<Committed<TFactory>>;
  mutateFactory: <R>(prefix: string, change: (factory: TFactory) => R) => Promise<R>;
  validateFactory?: (factory: TFactory) => void;
  onFactoriesChanged: (prefixes: string[], reason: string) => void;
  onNativeChanged?: (changedKeys: string[]) => void;
  listProviders?: () => Promise<ReadonlyArray<{ id: string; available: boolean; capabilities?: { permissionModes?: readonly string[] } }> | null>;
  providerModels?: (providerId: string) => Promise<ReadonlyArray<{
    id: string;
    model: string;
    isDefault: boolean;
    defaultReasoningEffort: string;
    supportedReasoningEfforts: ReadonlyArray<{ reasoningEffort: string }>;
  }> | null>;
  listProjectHosts?: (factory: TFactory) => Promise<string[]>;
  listHosts?: () => Promise<HostInfo[]>;
  createTrial?: () => Promise<number>;
  readTrialSummary?: (trialId: number) => Promise<{ runs: number; comparedRuns: number }>;
  logWarn?: (message: string) => void;
};

export function toNativeSnapshot(raw: Record<string, unknown>): NativeSettingsSnapshot {
  const apiKey = typeof raw.rafterApiKey === "string" ? raw.rafterApiKey.trim() : "";
  const ghToken = typeof raw.rafterGithubToken === "string" ? raw.rafterGithubToken.trim() : "";
  return {
    quotaPolicy: (raw.quotaPolicy as NativeSettingsSnapshot["quotaPolicy"]) ?? "off",
    providerChains: typeof raw.providerChains === "string" ? raw.providerChains : "{}",
    machinePool: typeof raw.machinePool === "string" ? raw.machinePool : "",
    agentPermissions: (raw.agentPermissions as NativeSettingsSnapshot["agentPermissions"]) ?? "auto",
    prReviews: raw.prReviews !== false,
    deepReviewLines: typeof raw.deepReviewLines === "number" ? raw.deepReviewLines : 300,
    rafterScans: raw.rafterScans !== false,
    mergeCards: raw.mergeCards !== false,
    superviseAgents: raw.superviseAgents === true,
    nightlyChecks: raw.nightlyChecks !== false,
    leadCompactAtTokens: typeof raw.leadCompactAtTokens === "number" ? raw.leadCompactAtTokens : 300_000,
    shadowMode: (raw.shadowMode as NativeSettingsSnapshot["shadowMode"]) ?? "off",
    shadowBlocks: raw.shadowBlocks === true,
    shadowPrs: typeof raw.shadowPrs === "number" ? raw.shadowPrs : 0,
    migrationHold: typeof raw.migrationHold === "string" ? raw.migrationHold : "",
    migrationReview: typeof raw.migrationReview === "string" ? raw.migrationReview : "",
    allowFactoryStage: raw.allowFactoryStage === true,
    rafterApiKeySet: apiKey.length > 0,
    rafterGithubTokenSet: ghToken.length > 0,
  };
}

/**
 * Patch only the named roles in raw providerChains JSON, keeping malformed and unknown
 * entries for every other role verbatim. Refuses unparseable JSON rather than wiping it.
 */
function patchProviderChainsRaw(
  rawJson: string,
  updates: Partial<Record<AgentKey, ChainEntry[] | null>>,
): { ok: true; json: string } | { ok: false; error: string } {
  const trimmed = (rawJson || "").trim();
  let parsed: Record<string, unknown>;
  if (trimmed === "") {
    parsed = {};
  } else {
    let raw: unknown;
    try {
      raw = JSON.parse(trimmed);
    } catch {
      return { ok: false, error: "providerChains contains invalid JSON; repair or replace it before editing individual roles." };
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { ok: false, error: "providerChains must be a JSON object mapping role names to lists; repair it before editing individual roles." };
    }
    parsed = { ...(raw as Record<string, unknown>) };
  }
  for (const [role, entries] of Object.entries(updates) as Array<[AgentKey, ChainEntry[] | null | undefined]>) {
    if (entries === undefined) continue;
    if (entries === null) delete parsed[role];
    else parsed[role] = toWireChainEntries(entries);
  }
  return { ok: true, json: JSON.stringify(parsed) };
}

const stableJson = (value: unknown): string => JSON.stringify(value);

function cloneOverrides(overrides?: FactorySettingsOverrides): FactorySettingsOverrides {
  return {
    ...(overrides?.initialized === true ? { initialized: true } : {}),
    ...(overrides?.values ? { values: { ...overrides.values, ...(overrides.values.machinePool ? { machinePool: [...overrides.values.machinePool] } : {}) } } : {}),
    ...(overrides?.roles ? { roles: Object.fromEntries(Object.entries(overrides.roles).map(([k, v]) => [k, v ? { ...v, entries: v.entries ? [...v.entries] : null } : v])) } : {}),
    ...(overrides?.trialId !== undefined ? { trialId: overrides.trialId } : {}),
  };
}

function cleanEmptyOverrides(overrides: FactorySettingsOverrides): FactorySettingsOverrides {
  const out: FactorySettingsOverrides = {};
  if (overrides.initialized === true) out.initialized = true;
  if (overrides.values && Object.keys(overrides.values).length > 0) out.values = overrides.values;
  if (overrides.roles && Object.keys(overrides.roles).length > 0) out.roles = overrides.roles;
  if (overrides.trialId !== undefined) out.trialId = overrides.trialId;
  return out;
}

const toRoleWire = (role: ResolvedRole): RoleValue => ({
  providerId: role.exec.providerId,
  model: role.exec.model,
  reasoningLevel: role.exec.reasoningLevel,
  entries: role.explicitEntries === null ? null : toWireChainEntries(role.explicitEntries) as ChainEntry[],
  ...(role.role === "shadow" ? { shadowCustomModel: role.shadowCustomModel } : {}),
});

/** Build a confirmation challenge bound to the exact revision, proposal, and impact. */
function buildChallenge(
  revision: string,
  scope: SettingsScope,
  change: SettingsChange,
  impact: SettingsImpact,
  extraReasons: string[] = [],
): SettingsChallenge | undefined {
  const reasons = [...extraReasons, ...impact.overlaps.map((o) => `${o.scope}: ${o.result.detail}`)];
  if (reasons.length === 0) return undefined;
  return {
    token: computeConfirmToken({ revision, scope, change, impact }),
    reasons,
    suggestions: [...new Set(impact.overlaps.map((o) => o.result.suggestion).filter(Boolean))],
  };
}

const draftRowInputSchema = z.object({
  provider: z.string().trim().min(1).max(100),
  model: z.string().trim().min(1).max(200).nullable(),
  reasoningLevel: z.string().trim().min(1).max(100).nullable(),
  quotaSource: z.string().trim().min(1).max(100).nullable(),
  custom: z.string().trim().min(1).max(200, "Custom model ID must be 200 characters or fewer.").nullable(),
  preferObject: z.boolean().optional(),
  originIndex: z.number().int().min(0).max(64).optional(),
});

/** Derive next role exec, entries, shadowCustomModel, and displaced choices from a raw role edit value. */
function deriveRoleUpdate(
  role: AgentKey,
  currentRole: ResolvedRole,
  val: Record<string, unknown>,
  context?: { quotaPolicy: string; builtin: ChainEntry[] },
): { ok: true; exec: Exec; entries: ChainEntry[] | null; entriesChanged: boolean; shadowCustomModel: string | null; displaced: string[] } | { ok: false; code: string; message: string } {
  const displaced: string[] = [];

  // Security check: validate shadowCustomModel strictly (no String() coercion, max 200 chars) on every path.
  let checkedShadowCustom: { present: boolean; value: string | null } = { present: false, value: null };
  if (role === "shadow" && "shadowCustomModel" in val && typeof val.shadowCustomModel !== "undefined") {
    if (val.shadowCustomModel !== null && typeof val.shadowCustomModel !== "string") {
      return { ok: false, code: "invalid_value", message: "Custom model ID must be text or null." };
    }
    const trimmed = val.shadowCustomModel === null ? null : val.shadowCustomModel.trim() || null;
    const checkedCustom = roleValueSchema.shape.shadowCustomModel.safeParse(trimmed);
    if (!checkedCustom.success) {
      return { ok: false, code: "invalid_value", message: checkedCustom.error.issues[0]?.message ?? "Custom model ID is invalid (max 200 characters)." };
    }
    checkedShadowCustom = { present: true, value: checkedCustom.data ?? null };
  }

  // Shared draft projection path: run the exact open -> project -> pack check against the revision-checked snapshot.
  // Never apply a second shadowCustomModel override after packing.
  if ("draftRows" in val && Array.isArray(val.draftRows)) {
    const parsedRows = z.array(draftRowInputSchema).safeParse(val.draftRows);
    if (!parsedRows.success) {
      return { ok: false, code: "invalid_value", message: parsedRows.error.issues[0]?.message ?? "Invalid role draft rows." };
    }
    let parsedActive: RoleRowValue | null = null;
    if (val.draftActive !== null && val.draftActive !== undefined) {
      const activeRes = draftRowInputSchema.omit({ preferObject: true, originIndex: true }).safeParse(val.draftActive);
      if (!activeRes.success) {
        return { ok: false, code: "invalid_value", message: activeRes.error.issues[0]?.message ?? "Invalid active role choice." };
      }
      parsedActive = activeRes.data;
    }
    let parsedDraftCustom: { present: boolean; value: string | null } = { present: false, value: null };
    if ("draftCustom" in val && typeof val.draftCustom !== "undefined") {
      if (val.draftCustom !== null && typeof val.draftCustom !== "string") {
        return { ok: false, code: "invalid_value", message: "Custom model ID must be text or null." };
      }
      const trimmed = val.draftCustom === null ? null : val.draftCustom.trim() || null;
      const checkedCustom = roleValueSchema.shape.shadowCustomModel.safeParse(trimmed);
      if (!checkedCustom.success) {
        return { ok: false, code: "invalid_value", message: checkedCustom.error.issues[0]?.message ?? "Custom model ID is invalid (max 200 characters)." };
      }
      parsedDraftCustom = { present: true, value: checkedCustom.data ?? null };
    }
    if (role !== "shadow" && (parsedActive?.custom != null || parsedDraftCustom.value !== null || parsedRows.data.some((r) => r.custom !== null))) {
      return { ok: false, code: "invalid_value", message: "Only Shadow security supports a custom model ID." };
    }
    const baseRole = roleRowFromExec(role, currentRole.exec, currentRole.shadowCustomModel);
    const baseEntries = currentRole.explicitEntries === null ? null : toWireChainEntries(currentRole.explicitEntries);
    const builtin = toWireChainEntries(context?.builtin ?? defaultChain(role, currentRole.exec.providerId));
    const off = (context?.quotaPolicy ?? "off") === "off";
    if (!off && parsedActive !== null) {
      return {
        ok: false,
        code: "invalid_value",
        message: "Quota routing is now on, so the separate \"Runs now\" choice no longer applies. Reload this role before saving.",
      };
    }
    const base = openRoleDraft({ role: baseRole, entries: baseEntries, builtin, off, agentRole: role }).base;
    const draftCustom = role === "shadow"
      ? (parsedDraftCustom.present ? parsedDraftCustom.value : (checkedShadowCustom.present ? checkedShadowCustom.value : baseRole.custom))
      : null;
    const packed = packRoleDraft({ base, rows: parsedRows.data as DraftRow[], active: parsedActive, custom: draftCustom });
    if (!packed.ok) {
      return { ok: false, code: "invalid_chain", message: `Row ${packed.index + 1}: ${packed.error}` };
    }
    // Check explicit shadowCustomModel agrees with the packed projection instead of overriding it post-pack.
    if (role === "shadow" && checkedShadowCustom.present && checkedShadowCustom.value !== packed.stored.role.custom) {
      return {
        ok: false,
        code: "invalid_value",
        message: "Custom model ID does not match the role draft. Clear or update it in the Custom model ID field.",
      };
    }
    const nextExec = execFromRoleRow(packed.stored.role);
    const nextCustom = role === "shadow" ? packed.stored.role.custom : null;
    const nextEntries = wireToChainEntries(packed.stored.entries);
    const entriesChanged = stableJson(baseEntries) !== stableJson(packed.stored.entries);

    const savedRows: RoleRowValue[] = [
      ...packed.projection.rows,
      ...(packed.projection.active ? [packed.projection.active] : []),
    ];
    const hasExecModel = currentRole.exec.model !== null
      && savedRows.some((r) => r.provider === currentRole.exec.providerId && r.model === currentRole.exec.model);
    const hasExecLevel = currentRole.exec.reasoningLevel !== null
      && savedRows.some((r) => r.provider === currentRole.exec.providerId && r.reasoningLevel === currentRole.exec.reasoningLevel);

    if (nextExec.providerId !== currentRole.exec.providerId) {
      if (currentRole.exec.model !== null && !hasExecModel) displaced.push(`${currentRole.exec.providerId}/${currentRole.exec.model}`);
      if (currentRole.exec.reasoningLevel !== null && !hasExecLevel) displaced.push(`${currentRole.exec.providerId}/${currentRole.exec.reasoningLevel} (reasoning level)`);
      if (role === "shadow" && packed.projection.displacedCustom !== null) {
        displaced.push(packed.projection.displacedCustom);
      }
    } else {
      if (currentRole.exec.model !== null && nextExec.model === null && !hasExecModel) displaced.push(`${currentRole.exec.providerId}/${currentRole.exec.model}`);
      if (currentRole.exec.reasoningLevel !== null && nextExec.reasoningLevel === null && !hasExecLevel) displaced.push(`${currentRole.exec.providerId}/${currentRole.exec.reasoningLevel} (reasoning level)`);
      if (role === "shadow" && packed.projection.displacedCustom !== null) {
        displaced.push(packed.projection.displacedCustom);
      }
    }
    const nextKeys = new Set(savedRows.map((r) => JSON.stringify([r.provider, r.model ?? null, r.reasoningLevel ?? null, r.quotaSource ?? null])));
    for (const prev of currentRole.explicitEntries ?? []) {
      if (prev.model !== undefined) {
        const k = JSON.stringify([prev.provider, prev.model ?? null, prev.reasoningLevel ?? null, prev.quotaSource ?? null]);
        if (!nextKeys.has(k)) {
          const label = `${prev.provider}/${prev.model}${prev.reasoningLevel ? ` reasoning=${prev.reasoningLevel}` : ""}${prev.quotaSource ? ` quota=${prev.quotaSource}` : ""}`;
          if (!displaced.includes(label)) displaced.push(label);
        }
      }
    }

    return { ok: true, exec: nextExec, entries: nextEntries, entriesChanged, shadowCustomModel: nextCustom, displaced };
  }

  if ("entries" in val && val.entries !== null && val.entries !== undefined) {
    const preserveBareShorthand = val.explicitList === true ? false : undefined;
    const applied = applyChainWithRoster(
      role,
      currentRole.exec,
      currentRole.shadowCustomModel,
      currentRole.explicitEntries,
      val.entries,
      preserveBareShorthand === undefined ? undefined : { preserveBareShorthand },
    );
    if (!applied.ok) return { ok: false, code: "invalid_chain", message: applied.error };
    const shadowCustomModel = checkedShadowCustom.present ? checkedShadowCustom.value : applied.shadowCustomModel;
    return { ok: true, exec: applied.exec, entries: applied.entries, entriesChanged: true, shadowCustomModel, displaced: applied.displaced };
  }
  const parsed = roleValueSchema.safeParse({
    providerId: val.providerId ?? currentRole.exec.providerId,
    model: val.model === undefined ? currentRole.exec.model : val.model,
    reasoningLevel: val.reasoningLevel === undefined ? currentRole.exec.reasoningLevel : val.reasoningLevel,
    entries: null,
    ...(role === "shadow" && val.shadowCustomModel !== undefined ? { shadowCustomModel: val.shadowCustomModel } : {}),
  });
  if (!parsed.success) return { ok: false, code: "invalid_value", message: parsed.error.issues[0]?.message ?? "Invalid role settings." };
  const exec: Exec = { providerId: parsed.data.providerId, model: parsed.data.model, reasoningLevel: parsed.data.reasoningLevel };
  let shadowCustomModel = role === "shadow" ? currentRole.shadowCustomModel : null;
  if (role === "shadow" && "shadowCustomModel" in val) {
    shadowCustomModel = parsed.data.shadowCustomModel ?? null;
  } else if (role === "shadow" && exec.providerId !== currentRole.exec.providerId && currentRole.shadowCustomModel !== null) {
    displaced.push(`${currentRole.exec.providerId}/${currentRole.shadowCustomModel} (custom shadow model)`);
    shadowCustomModel = null;
  }
  const entriesChanged = "entries" in val && val.entries === null;
  const entries: ChainEntry[] | null = entriesChanged ? null : currentRole.explicitEntries;
  return { ok: true, exec, entries, entriesChanged, shadowCustomModel, displaced };
}

export function createSettingsService<TFactory extends FactorySettingsInput>(deps: SettingsServiceDeps<TFactory>) {
  let writeLock: Promise<unknown> = Promise.resolve();
  let cachedNative: NativeSettingsSnapshot | null = null;
  let cachedFactoryDefaults: FactoryDefaults = { ...INITIAL_FACTORY_DEFAULTS };
  let cachedRoster: RosterSnapshot | null = null;
  const cachedEffective = new Map<string, ResolvedSettings>();
  const cachedLegacyPaused = new Map<string, boolean>();

  function withWriteLock<T>(run: () => Promise<T>): Promise<T> {
    const next = writeLock.then(run);
    writeLock = next.catch(() => undefined);
    return next;
  }

  // Pure read helpers: NEVER mutate shared caches.
  async function fetchFactoryDefaults(): Promise<FactoryDefaults> {
    const stored = await deps.readKv(FACTORY_DEFAULTS_KV);
    const parsed = factoryDefaultsSchema.safeParse(stored ?? {});
    return parsed.success ? parsed.data : { ...INITIAL_FACTORY_DEFAULTS };
  }
  async function fetchNative(): Promise<NativeSettingsSnapshot> {
    return toNativeSnapshot(await deps.readNativeRaw());
  }
  async function fetchRoster(): Promise<RosterSnapshot> {
    return deps.readRoster();
  }
  async function fetchLegacyPausedMap(factories: readonly TFactory[]): Promise<Record<string, boolean>> {
    const map: Record<string, boolean> = {};
    for (const f of factories) {
      map[f.prefix] = (await deps.readKv<boolean>(`${PR_WATCH_PAUSED_PREFIX}${f.prefix}`)) === true;
    }
    return map;
  }
  async function loadState() {
    const [native, factoryDefaults, roster, factories] = await Promise.all([
      fetchNative(), fetchFactoryDefaults(), fetchRoster(), deps.listFactories(),
    ]);
    return { native, factoryDefaults, roster, factories, legacyPausedByPrefix: await fetchLegacyPausedMap(factories) };
  }

  function resolveFromCache(factory: TFactory, legacyPaused?: boolean): ResolvedSettings {
    if (cachedNative === null || cachedRoster === null) throw new Error("Settings service cache is not initialized yet.");
    return resolveEffectiveSettings({
      native: cachedNative,
      factoryDefaults: cachedFactoryDefaults,
      roster: cachedRoster,
      factory,
      legacyPaused: legacyPaused ?? cachedLegacyPaused.get(factory.prefix) === true,
    });
  }
  function refreshCacheSync(factories: readonly Committed<TFactory>[]): void {
    if (cachedNative === null || cachedRoster === null) return;
    for (const f of factories) cachedEffective.set(f.prefix, resolveFromCache(f));
  }
  /** Write the shared cache ONLY after a committed read or write of this factory. */
  function indexFactorySync(factory: Committed<TFactory>, legacyPaused?: boolean): ResolvedSettings | null {
    if (legacyPaused !== undefined) cachedLegacyPaused.set(factory.prefix, legacyPaused);
    if (cachedNative === null || cachedRoster === null) return null;
    const resolved = resolveFromCache(factory, legacyPaused);
    cachedEffective.set(factory.prefix, resolved);
    return resolved;
  }
  function removeFactorySync(prefix: string): void {
    cachedEffective.delete(prefix);
    cachedLegacyPaused.delete(prefix);
  }
  /** Resolve synchronously from the freshly-read record itself (never a prefix-only cache hit). */
  function resolveRecordSync(factory: TFactory): ResolvedSettings {
    return resolveFromCache(factory);
  }
  function effectiveForSync(factory: TFactory): ResolvedSettings {
    return cachedEffective.get(factory.prefix) ?? resolveFromCache(factory);
  }
  /** Read-only resolution for a caller's factory copy. Never mutates any shared cache. */
  async function effectiveFor(factory: TFactory): Promise<ResolvedSettings> {
    const [native, factoryDefaults, roster, legacyPaused] = await Promise.all([
      fetchNative(), fetchFactoryDefaults(), fetchRoster(),
      deps.readKv<boolean>(`${PR_WATCH_PAUSED_PREFIX}${factory.prefix}`).then((v) => v === true),
    ]);
    return resolveEffectiveSettings({ native, factoryDefaults, roster, factory, legacyPaused });
  }
  async function effectiveDefaults(): Promise<ResolvedSettings> {
    const [native, factoryDefaults, roster] = await Promise.all([fetchNative(), fetchFactoryDefaults(), fetchRoster()]);
    return resolveEffectiveSettings({ native, factoryDefaults, roster });
  }

  async function initializeExistingFactories(): Promise<void> {
    await withWriteLock(async () => {
      const defaults = await fetchFactoryDefaults();
      for (const factory of await deps.listFactories()) {
        if (factory.settingsOverrides?.initialized === true) continue;
        const legacyPaused = (await deps.readKv<boolean>(`${PR_WATCH_PAUSED_PREFIX}${factory.prefix}`)) === true;
        await deps.mutateFactory(factory.prefix, (current) => {
          if (current.settingsOverrides?.initialized === true) return;
          current.settingsOverrides = adoptLegacyFactory(current, legacyPaused, defaults);
        });
      }
      const state = await loadState();
      cachedNative = state.native;
      cachedFactoryDefaults = state.factoryDefaults;
      cachedRoster = state.roster;
      for (const [prefix, paused] of Object.entries(state.legacyPausedByPrefix)) cachedLegacyPaused.set(prefix, paused);
      refreshCacheSync(state.factories);
    });
  }

  function handleNativeSettingsChange(nextRaw: Record<string, unknown>, prevRaw: Record<string, unknown>, factories: readonly Committed<TFactory>[]): void {
    const next = toNativeSnapshot(nextRaw);
    const prev = toNativeSnapshot(prevRaw);
    cachedNative = next;
    refreshCacheSync(factories);
    const changedKeys = (Object.keys(next) as (keyof NativeSettingsSnapshot)[]).filter((k) => next[k] !== prev[k]);
    if (changedKeys.length > 0) deps.onNativeChanged?.(changedKeys);
  }

  function buildSnapshotFromState(scope: SettingsScope, state: Awaited<ReturnType<typeof loadState>>): SettingsSnapshot {
    const factory = scope.kind === "project" ? state.factories.find((f) => f.prefix === scope.prefix) : undefined;
    if (scope.kind === "project" && factory === undefined) throw new Error(`No factory ${scope.prefix}.`);
    const resolved = resolveEffectiveSettings({
      native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster,
      factory, legacyPaused: factory ? state.legacyPausedByPrefix[factory.prefix] === true : false,
    });
    const revision = computeSettingsRevision({
      scope, native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster,
      factories: state.factories, legacyPausedByPrefix: state.legacyPausedByPrefix,
    });
    const activeFactories = state.factories.filter((f) => f.archivedAt === null);
    const inheritorsFor = (key: SettingKey): string[] => {
      if (scope.kind !== "defaults") return [];
      if (isInheritableScalarKey(key)) {
        return activeFactories.filter((f) =>
          resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true }).sources[key] !== "project",
        ).map((f) => f.prefix);
      }
      if (isAgentKey(key)) return activeFactories.filter((f) => f.settingsOverrides?.roles?.[key] === undefined).map((f) => f.prefix);
      return [];
    };

    const rows: SettingsRow[] = [
      ...INHERITABLE_SCALAR_KEYS.map((key) => {
        const reg = SETTINGS_REGISTRY[key];
        return {
          key, section: reg.section, label: reg.label, explanation: reg.explanation,
          effective: resolved.scalars[key], default: resolved.defaults[key], source: resolved.sources[key],
          allowedActions: reg.authority === "terminal-only" ? ["terminal"] : reg.authority === "tighten-only" ? ["tighten", "terminal"] : ["edit", ...(scope.kind === "project" && resolved.sources[key] === "project" ? ["reset"] : [])],
          warning: key === "shadowPrs" && resolved.trial.scope === "private" && factory?.settingsOverrides?.values?.shadowPrs === undefined
            ? "Private trial has no explicit count set, so it starts with 0 remaining pull requests (shared budget is not cloned)."
            : null,
          affectedProjects: inheritorsFor(key),
        };
      }),
      ...AGENT_KEYS.map((role) => {
        const reg = SETTINGS_REGISTRY[role];
        const eff = resolved.roles[role];
        const def = resolved.defaultRoles[role];
        return {
          key: role, section: reg.section, label: reg.label, explanation: reg.explanation,
          effective: toRoleWire(eff), default: toRoleWire(def), source: eff.source,
          allowedActions: ["edit", ...(scope.kind === "project" && eff.source === "project" ? ["reset"] : [])],
          warning: eff.warning ?? eff.inactiveChoice ?? null,
          affectedProjects: inheritorsFor(role),
          effectiveChain: toWireChainEntries(eff.effectiveChain),
          defaultEffectiveChain: toWireChainEntries(def.effectiveChain),
          chainSource: eff.chainSource,
          routesViaChain: eff.routesViaChain,
        };
      }),
      ...(["rafterApiKey", "rafterGithubToken"] as const).map((key) => {
        const reg = SETTINGS_REGISTRY[key];
        const status = { set: key === "rafterApiKey" ? state.native.rafterApiKeySet : state.native.rafterGithubTokenSet };
        return {
          key, section: reg.section, label: reg.label, explanation: reg.explanation,
          effective: status, default: status, source: "shared" as ValueSource,
          allowedActions: ["link"], warning: null, affectedProjects: activeFactories.map((f) => f.prefix),
        };
      }),
      ...(["migrationHold", "migrationReview", "allowFactoryStage"] as const).map((key) => {
        const reg = SETTINGS_REGISTRY[key];
        return {
          key, section: reg.section, label: reg.label, explanation: reg.explanation,
          effective: state.native[key], default: state.native[key], source: "default" as ValueSource,
          allowedActions: ["terminal"], warning: null, affectedProjects: [],
        };
      }),
    ];
    return { scope, pluginId: deps.pluginId, revision, rows, warnings: resolved.warnings, resolved, overlap: builderReview1Overlap(resolved) };
  }

  async function read(scope: SettingsScope): Promise<SettingsSnapshot> {
    return buildSnapshotFromState(scope, await loadState());
  }

  async function validateRoleAgainstCatalog(
    role: AgentKey,
    exec: Exec,
    entries: ChainEntry[] | null,
    currentRole?: ResolvedRole,
    agentPermissions: "auto" | "accept-edits" | "full" = "auto",
    options?: { isDormantExec?: boolean },
  ): Promise<{ errors: SettingsError[]; warnings: string[] }> {
    const errors: SettingsError[] = [];
    const warnings: string[] = [];
    if (!deps.listProviders) return { errors, warnings };
    const providers = await deps.listProviders();
    if (providers === null) {
      return { errors: [{ field: role, code: "catalog_unavailable", message: "Couldn't read the provider list; cannot validate provider changes right now." }], warnings };
    }
    const existingTuples = new Set<string>();
    if (currentRole) {
      existingTuples.add(JSON.stringify([currentRole.exec.providerId, currentRole.exec.model, currentRole.exec.reasoningLevel]));
      for (const prev of currentRole.explicitEntries ?? []) {
        existingTuples.add(JSON.stringify([prev.provider, prev.model ?? null, prev.reasoningLevel ?? null]));
      }
    }
    const firstEntry = entries && entries.length > 0 ? entries[0]! : null;
    const isSeparateActive = firstEntry !== null && (
      firstEntry.provider !== exec.providerId
      || (firstEntry.model ?? null) !== exec.model
      || (firstEntry.reasoningLevel ?? null) !== exec.reasoningLevel
    );
    const toCheck: Array<{ provider: string; model: string | null; reasoningLevel: string | null; label: string; prefix: string; isDormant?: boolean }> = [
      ...(entries ?? []).map((e, i) => ({ provider: e.provider, model: e.model ?? null, reasoningLevel: e.reasoningLevel ?? null, label: `${role} list entry ${e.provider}${e.model ? `/${e.model}` : ""}`, prefix: `Row ${i + 1}: `, isDormant: false })),
      { provider: exec.providerId, model: exec.model, reasoningLevel: exec.reasoningLevel, label: role, prefix: isSeparateActive ? "Runs now: " : (firstEntry !== null ? "Row 1: " : ""), isDormant: options?.isDormantExec === true },
    ];
    const modelCache = new Map<string, Awaited<ReturnType<NonNullable<SettingsServiceDeps["providerModels"]>>>>();
    for (const item of toCheck) {
      if (!providers.some((p) => p.id === item.provider)) {
        const isUnchangedDormantExec = item.isDormant === true
          && currentRole !== undefined
          && currentRole.exec.providerId === item.provider
          && currentRole.exec.model === item.model
          && currentRole.exec.reasoningLevel === item.reasoningLevel;
        if (isUnchangedDormantExec) {
          warnings.push(`Inactive choice "${item.provider}" for ${item.label} is not installed; kept because the list runs instead.`);
          continue;
        }
        errors.push({ field: role, code: "unknown_provider", message: `${item.prefix}Unknown provider "${item.provider}" for ${item.label}.` });
        continue;
      }
      if (!providers.some((p) => p.id === item.provider && p.available)) {
        warnings.push(`Provider "${item.provider}" for ${item.label} is currently unavailable.`);
      }
      if (item.model === null && item.reasoningLevel === null) continue;
      if (!deps.providerModels) continue;
      if (!modelCache.has(item.provider)) modelCache.set(item.provider, await deps.providerModels(item.provider).catch(() => null));
      const models = modelCache.get(item.provider);
      if (models == null) {
        errors.push({ field: role, code: "catalog_unavailable", message: `${item.prefix}Couldn't read models for ${item.provider}; cannot validate ${item.label} right now.` });
        continue;
      }
      const entry = item.model === null ? models.find((m) => m.isDefault) : models.find((m) => m.id === item.model || m.model === item.model);
      if (entry === undefined && item.model !== null) {
        errors.push({ field: role, code: "unknown_model", message: `${item.prefix}${item.provider} has no model "${item.model}".` });
      } else if (entry !== undefined && item.reasoningLevel !== null && !entry.supportedReasoningEfforts.some((e) => e.reasoningEffort === item.reasoningLevel)) {
        const isUntouched = existingTuples.has(JSON.stringify([item.provider, item.model, item.reasoningLevel]));
        const prefix = item.prefix;
        if (isUntouched) {
          warnings.push(`${prefix}${item.provider}/${entry.id} doesn't advertise reasoning level ${item.reasoningLevel}; kept because this row was unchanged.`);
        } else {
          errors.push({
            field: role,
            code: "unsupported_reasoning",
            message: `${prefix}${item.provider}/${entry.id} doesn't offer reasoning level ${item.reasoningLevel}. Pick "Default reasoning" to save.`,
          });
        }
      }
    }
    return { errors, warnings };
  }

  /**
   * Separate permission-mode impact check run on full before/after resolved snapshots.
   * Never uses `entriesChanged ? entries : null` and never treats a single machine's catalog as proving multiple machines incompatible.
   */
  async function evaluatePermissionModeImpact(args: {
    before: ResolvedSettings;
    after: ResolvedSettings;
    scopeLabel: string;
    roleKeys: readonly AgentKey[];
    rejectNewlyIncompatible: boolean;
    providers?: ReadonlyArray<{ id: string; available: boolean; capabilities?: { permissionModes?: readonly string[] } }> | null;
    multiHost?: boolean;
  }): Promise<{ errors: SettingsError[]; warnings: string[] }> {
    const errors: SettingsError[] = [];
    const warnings: string[] = [];
    if (!deps.listProviders) return { errors, warnings };
    const providers = args.providers !== undefined ? args.providers : await deps.listProviders();
    if (!providers || providers.length === 0) return { errors, warnings };
    const providerMap = new Map(providers.map((p) => [p.id, p]));
    const mode = args.after.scalars.agentPermissions;
    let multiHost = args.multiHost;
    if (multiHost === undefined) {
      if (args.after.scalars.machinePool.length > 1) {
        multiHost = true;
      } else if (args.after.scalars.machinePool.length === 1) {
        multiHost = false;
      } else if (deps.listHosts) {
        const hosts = await deps.listHosts().catch(() => null);
        multiHost = hosts !== null && hosts.filter((h) => h.status === "connected" && h.lifecycle.phase === "active").length > 1;
      } else {
        multiHost = false;
      }
    }
    const applicableProviders = (resolved: ResolvedSettings, role: AgentKey): string[] => {
      const r = resolved.roles[role];
      if ((role === "designreview" || role === "scenarios") && !r.routesViaChain) {
        const alt: AgentKey = role === "designreview" ? "plan" : "qa";
        return [r.exec.providerId, resolved.roles[alt].exec.providerId];
      }
      return r.effectiveChain.length > 0 ? r.effectiveChain.map((e) => e.provider) : [r.exec.providerId];
    };
    for (const role of args.roleKeys) {
      const prevPath = applicableProviders(args.before, role);
      const nextPath = applicableProviders(args.after, role);
      const compats = nextPath.map((pid) =>
        checkProviderPermissionMode(pid, mode, providerMap.get(pid)?.capabilities?.permissionModes ?? null),
      );
      const anyIncompatible = compats.some((c) => c.state === "incompatible");
      const allIncompatible = compats.length > 0 && compats.every((c) => c.state === "incompatible");
      const pathChanged = JSON.stringify(prevPath) !== JSON.stringify(nextPath);
      const firstIncompat = compats.find((c): c is Extract<typeof c, { state: "incompatible" }> => c.state === "incompatible");
      if (allIncompatible && pathChanged && args.rejectNewlyIncompatible && !multiHost && firstIncompat) {
        errors.push({
          field: role,
          code: "incompatible_permission_mode",
          message: `${firstIncompat.message} ${firstIncompat.remedy}`,
        });
      } else if (anyIncompatible && firstIncompat) {
        const hostNote = multiHost ? " (checked one machine; other machines may differ)" : "";
        warnings.push(`${args.scopeLabel} · ${AGENT_LABELS[role]}: ${firstIncompat.message}${hostNote}`);
      }
    }
    return { errors, warnings };
  }

  async function validatePoolForFactories(
    pool: string[],
    targetFactories: readonly TFactory[],
    isDefaultsEdit: boolean,
    state: Awaited<ReturnType<typeof loadState>>,
  ): Promise<{ errors: SettingsError[]; warnings: string[] }> {
    const errors: SettingsError[] = [];
    const warnings: string[] = [];
    if (pool.length === 0) return { errors, warnings };
    const hosts = deps.listHosts ? await deps.listHosts() : null;
    if (hosts !== null) {
      for (const hostId of pool) {
        if (!hosts.some((h) => h.id === hostId)) errors.push({ field: "machinePool", code: "unknown_host", message: `Unknown machine "${hostId}".` });
      }
    }
    if (errors.length > 0 || !deps.listProjectHosts) return { errors, warnings };
    for (const factory of targetFactories) {
      if (factory.archivedAt !== null) continue;
      const sources = await deps.listProjectHosts(factory).catch(() => null);
      if (sources === null) continue;
      const matching = pool.filter((id) => sources.includes(id));
      if (matching.length === 0) {
        const prevPool = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory, legacyPaused: state.legacyPausedByPrefix[factory.prefix] === true }).scalars.machinePool;
        const wasCompatible = prevPool.length === 0 || prevPool.some((id) => sources.includes(id));
        if (!isDefaultsEdit || wasCompatible) {
          errors.push({ field: "machinePool", code: "incompatible_pool", message: `None of the selected machines have ${factory.prefix}'s project checkout.` });
        } else {
          warnings.push(`${factory.prefix} already has no matching machine in its pool; it will get no fresh pool placement until fixed.`);
        }
      } else if (hosts !== null && !matching.some((id) => hosts.some((h) => h.id === id && h.status === "connected" && h.lifecycle.phase === "active"))) {
        warnings.push(`Selected machines for ${factory.prefix} are currently offline; fresh worktrees wait until one reconnects.`);
      }
    }
    return { errors, warnings };
  }

  type WritePlan = {
    nativePatch?: Record<string, unknown>;
    factoryDefaultsPatch?: Partial<FactoryDefaults>;
    rosterPatch?: RosterSnapshot;
    projectPatch?: { prefix: string; nextOverrides: FactorySettingsOverrides; pauseKv?: "set" | "delete"; needsPrivateTrial?: boolean };
  };
  type Evaluation =
    | { ok: false; errors: SettingsError[] }
    | { ok: true; impact: SettingsImpact; challenge?: SettingsChallenge; plan: WritePlan };

  function finishEvaluation(
    revision: string,
    scope: SettingsScope,
    change: SettingsChange,
    impact: SettingsImpact,
    plan: WritePlan,
    confirmReasons: string[] = [],
  ): Evaluation {
    const challenge = buildChallenge(revision, scope, change, impact, confirmReasons);
    return { ok: true, impact, ...(challenge ? { challenge } : {}), plan };
  }

  function checkImpactTransitions(
    caller: SettingsCaller,
    activeFactories: readonly TFactory[],
    beforeState: { native: NativeSettingsSnapshot; factoryDefaults: FactoryDefaults; roster: RosterSnapshot; legacyPausedByPrefix: Record<string, boolean> },
    afterState: { native: NativeSettingsSnapshot; factoryDefaults: FactoryDefaults; roster: RosterSnapshot; projectPrefix?: string; projectOverrides?: FactorySettingsOverrides; clearLegacyPause?: boolean },
  ): { ok: true; confirmReasons: string[] } | { ok: false; error: SettingsError } {
    const confirmReasons: string[] = [];
    for (const f of activeFactories) {
      if (afterState.projectPrefix !== undefined && f.prefix !== afterState.projectPrefix) continue;
      const legacyPaused = beforeState.legacyPausedByPrefix[f.prefix] === true;
      const before = resolveEffectiveSettings({ native: beforeState.native, factoryDefaults: beforeState.factoryDefaults, roster: beforeState.roster, factory: f, legacyPaused });
      const afterF = afterState.projectPrefix === f.prefix && afterState.projectOverrides !== undefined ? { ...f, settingsOverrides: afterState.projectOverrides } : f;
      const after = resolveEffectiveSettings({ native: afterState.native, factoryDefaults: afterState.factoryDefaults, roster: afterState.roster, factory: afterF, legacyPaused: afterState.clearLegacyPause && afterState.projectPrefix === f.prefix ? false : legacyPaused });
      const check = checkAllEffectiveTransitions({ caller, before, after, scope: { kind: "project", prefix: f.prefix } });
      if (!check.allowed) {
        if (
          check.key === "shadowPrs"
          && before.trial.scope === "shared"
          && after.trial.scope === "private"
          && before.scalars.shadowPrs > 0
          && after.scalars.shadowPrs === 0
        ) {
          const n = before.scalars.shadowPrs;
          return {
            ok: false,
            error: {
              field: check.key,
              code: "terminal_only",
              message: `This project shares ${n} ${n === 1 ? "review" : "reviews"}. To start a separate trial, first set Pull requests left for this project to ${n} or more. That adds project reviews and leaves the shared ${n} available. Or wait for the shared count to reach zero.`,
            },
          };
        }
        const noCmd = check.command === "" ? " No terminal command exists for this setting yet." : "";
        return { ok: false, error: { field: check.key, code: "terminal_only", message: `${f.prefix}: ${check.reason}${noCmd}`, ...(check.command ? { command: check.command } : {}) } };
      }
      for (const r of check.confirmReasons) if (!confirmReasons.includes(r)) confirmReasons.push(r);
    }
    return { ok: true, confirmReasons };
  }

  async function evaluateChange(
    scope: SettingsScope,
    change: SettingsChange,
    caller: SettingsCaller,
    state: Awaited<ReturnType<typeof loadState>>,
    revision: string,
    providedCatalog?: RosterCatalog,
  ): Promise<Evaluation> {
    if (caller.kind === "cli-agent") {
      return { ok: false, errors: [{ field: change.kind === "preset" ? "preset" : change.key, code: "person_only", message: "Agents cannot change factory settings, including aliases." }] };
    }
    const activeFactories = state.factories.filter((f) => f.archivedAt === null);
    const currentSnapshot = buildSnapshotFromState(scope, state);
    const warnings: string[] = [];
    const displacedChoices: string[] = [];

    // ----- Preset -----
    if (change.kind === "preset") {
      let catalog = providedCatalog;
      if (catalog === undefined) {
        if (!deps.listProviders || !deps.providerModels) return { ok: false, errors: [{ field: "preset", code: "catalog_unavailable", message: "Provider catalog is unavailable." }] };
        const providers = await deps.listProviders();
        if (providers === null) return { ok: false, errors: [{ field: "preset", code: "preset_providers_unreadable", message: "Couldn't read the providers on this machine." }] };
        const models: Record<string, any[]> = {};
        await Promise.all(providers.filter((p) => p.available).map(async (provider) => {
          const list = await deps.providerModels!(provider.id).catch(() => null);
          if (list) models[provider.id] = list.map((m) => ({ id: m.id, model: m.model, isDefault: m.isDefault, defaultReasoningEffort: m.defaultReasoningEffort, efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort) }));
        }));
        catalog = { providers, models };
      }
      const currentRoles = Object.fromEntries(AGENT_KEYS.map((k) => [k, currentSnapshot.resolved.roles[k].exec])) as Record<AgentKey, Exec>;
      const freshSeats = computePreset(change.preset, currentRoles, catalog);
      const selected: PresetSeat[] = [];
      for (const item of change.seats) {
        const seat = freshSeats.find((s) => s.key === item.key);
        if (!seat) return { ok: false, errors: [{ field: item.key, code: "preset_seat_unknown", message: `Not a preset seat: ${item.key}.` }] };
        if (!sameExec(seat.proposed, item.proposed)) return { ok: false, errors: [{ field: item.key, code: "preset_stale", message: "The roster or the providers changed since this preview, so nothing was applied." }] };
        selected.push(seat);
      }

      const nextRoster: RosterSnapshot = { roles: { ...state.roster.roles }, shadowCustomModel: state.roster.shadowCustomModel };
      const chainUpdates: Partial<Record<AgentKey, ChainEntry[] | null>> = {};
      const factory = scope.kind === "project" ? state.factories.find((f) => f.prefix === scope.prefix)! : undefined;
      const nextOverrides = factory ? cloneOverrides(adoptLegacyFactory(factory, state.legacyPausedByPrefix[factory.prefix] === true, state.factoryDefaults)) : undefined;
      const changedKeys = new Set<AgentKey>();

      for (const seat of selected) {
        if (!seat.changed) continue;
        const key = seat.key as AgentKey;
        changedKeys.add(key);
        const currentRole = currentSnapshot.resolved.roles[key];
        const nextExec: Exec = seat.proposed;
        let nextEntries: ChainEntry[] | null = currentRole.explicitEntries;
        if (currentRole.explicitEntries !== null) {
          const promoted = promotePresetList(currentRole.explicitEntries, seat.proposed);
          if (!promoted.ok) return { ok: false, errors: [{ field: key, code: "chain_too_long", message: `${AGENT_LABELS[key]}: ${promoted.error}` }] };
          nextEntries = promoted.entries;
          if (nextExec.providerId !== currentRole.exec.providerId && currentRole.exec.model !== null) {
            displacedChoices.push(`${currentRole.exec.providerId}/${currentRole.exec.model}`);
          }
        }
        if (scope.kind === "defaults") {
          nextRoster.roles[key] = nextExec;
          if (nextEntries !== null) chainUpdates[key] = nextEntries;
        } else if (nextOverrides) {
          nextOverrides.roles = { ...(nextOverrides.roles ?? {}), [key]: { ...nextExec, entries: nextEntries === null ? null : toWireChainEntries(nextEntries) as ChainEntry[] } };
        }
      }

      let nextProviderChains = state.native.providerChains;
      if (scope.kind === "defaults" && Object.keys(chainUpdates).length > 0) {
        const patched = patchProviderChainsRaw(state.native.providerChains, chainUpdates);
        if (!patched.ok) return { ok: false, errors: [{ field: "providerChains", code: "invalid_chain", message: patched.error }] };
        nextProviderChains = patched.json;
      }
      const nextNative = scope.kind === "defaults" ? { ...state.native, providerChains: nextProviderChains } : state.native;
      const trans = checkImpactTransitions(caller, factory ? [factory] : activeFactories, state, { native: nextNative, factoryDefaults: state.factoryDefaults, roster: scope.kind === "defaults" ? nextRoster : state.roster, projectPrefix: factory?.prefix, projectOverrides: nextOverrides });
      if (!trans.ok) return { ok: false, errors: [trans.error] };

      const affectedProjects: string[] = [];
      const unchangedProjects: string[] = [];
      const overlaps: Array<{ scope: string; result: OverlapResult }> = [];
      const checkOverlap = changedKeys.has("build") || changedKeys.has("review1");
      const presetRolesToCheck = new Set<AgentKey>(changedKeys);
      if (changedKeys.has("plan")) presetRolesToCheck.add("designreview");
      if (changedKeys.has("qa")) presetRolesToCheck.add("scenarios");
      const presetRoleList = [...presetRolesToCheck];
      if (scope.kind === "defaults" && checkOverlap) {
        const ovBefore = builderReview1Overlap(currentSnapshot.resolved);
        const ovAfter = builderReview1Overlap(resolveEffectiveSettings({ native: nextNative, factoryDefaults: state.factoryDefaults, roster: nextRoster }));
        if (overlapWorsened(ovBefore, ovAfter)) overlaps.push({ scope: "Defaults", result: ovAfter });
        else if (ovAfter.overlaps) warnings.push(`Defaults: ${ovAfter.detail}`);
      }
      if (scope.kind === "defaults" && presetRoleList.length > 0) {
        const afterDefaults = resolveEffectiveSettings({ native: nextNative, factoryDefaults: state.factoryDefaults, roster: nextRoster });
        const permCheck = await evaluatePermissionModeImpact({
          before: currentSnapshot.resolved,
          after: afterDefaults,
          scopeLabel: "Defaults",
          roleKeys: presetRoleList,
          rejectNewlyIncompatible: true,
          providers: catalog.providers,
        });
        if (permCheck.errors.length > 0) return { ok: false, errors: permCheck.errors };
        warnings.push(...permCheck.warnings);
      }
      for (const f of activeFactories) {
        if (scope.kind === "project" && f.prefix !== scope.prefix) { unchangedProjects.push(f.prefix); continue; }
        const before = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
        const afterF = scope.kind === "project" ? { ...f, settingsOverrides: nextOverrides } : f;
        const after = resolveEffectiveSettings({ native: nextNative, factoryDefaults: state.factoryDefaults, roster: scope.kind === "defaults" ? nextRoster : state.roster, factory: afterF, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
        if (selected.some((s) => stableJson(before.roles[s.key as AgentKey]) !== stableJson(after.roles[s.key as AgentKey]))) {
          affectedProjects.push(f.prefix);
          if (checkOverlap) {
            const ovBefore = builderReview1Overlap(before);
            const ovAfter = builderReview1Overlap(after);
            if (overlapWorsened(ovBefore, ovAfter)) overlaps.push({ scope: f.prefix, result: ovAfter });
            else if (ovAfter.overlaps) warnings.push(`${f.prefix}: ${ovAfter.detail}`);
          }
          if (presetRoleList.length > 0) {
            const permCheck = await evaluatePermissionModeImpact({
              before,
              after,
              scopeLabel: f.prefix,
              roleKeys: presetRoleList,
              rejectNewlyIncompatible: scope.kind === "project",
              providers: catalog.providers,
            });
            if (permCheck.errors.length > 0) return { ok: false, errors: permCheck.errors };
            warnings.push(...permCheck.warnings);
          }
        } else unchangedProjects.push(f.prefix);
      }
      const impact: SettingsImpact = { affectedProjects, unchangedProjects, displacedChoices, warnings, overlaps, trialChange: null, presetProposals: selected };
      const plan: WritePlan = scope.kind === "defaults"
        ? { rosterPatch: nextRoster, ...(nextProviderChains !== state.native.providerChains ? { nativePatch: { providerChains: nextProviderChains } } : {}) }
        : { projectPatch: { prefix: scope.prefix, nextOverrides: cleanEmptyOverrides(nextOverrides!) } };
      return finishEvaluation(revision, scope, change, impact, plan, trans.confirmReasons);
    }

    const key = change.key;
    if (isSecretKey(key)) return { ok: false, errors: [{ field: key, code: "secret_protected", message: "Secrets cannot be read or edited here; use bb's plugin settings page." }] };
    if (key === "providerChains") return { ok: false, errors: [{ field: key, code: "aggregate_key", message: "Edit each role individually instead of aggregate providerChains JSON." }] };
    if (scope.kind === "defaults" && change.kind === "reset") return { ok: false, errors: [{ field: key, code: "cannot_reset_default", message: "Defaults cannot be reset to a parent scope." }] };

    // ----- Migration keys -----
    if (isMigrationKey(key)) {
      if (scope.kind === "project") return { ok: false, errors: [{ field: key, code: "not_project_overridable", message: "Migration settings apply to the installation, not individual projects." }] };
      if (change.kind !== "set") return { ok: false, errors: [{ field: key, code: "cannot_reset_default", message: "Migration settings cannot be reset." }] };
      const auth = checkTransitionAuthority({ caller, key, prev: state.native[key], next: change.value, scope });
      if (!auth.allowed) {
        const noCmd = auth.command === "" ? " No terminal command exists for this setting yet." : "";
        return { ok: false, errors: [{ field: key, code: "terminal_only", message: `${auth.reason}${noCmd}`, ...(auth.command ? { command: auth.command } : {}) }] };
      }
      const parsed = SETTINGS_REGISTRY[key].codec.safeParse(change.value);
      if (!parsed.success) return { ok: false, errors: [{ field: key, code: "invalid_value", message: parsed.error.issues[0]?.message ?? "Invalid value." }] };
      return { ok: true, impact: { affectedProjects: [], unchangedProjects: activeFactories.map((f) => f.prefix), displacedChoices: [], warnings: [], overlaps: [], trialChange: null }, plan: { nativePatch: { [key]: parsed.data } } };
    }

    // ----- Inheritable scalars -----
    if (isInheritableScalarKey(key)) {
      let nextValue: unknown;
      if (change.kind === "set") {
        const parsed = SETTINGS_REGISTRY[key].codec.safeParse(change.value);
        if (!parsed.success) return { ok: false, errors: [{ field: key, code: "invalid_value", message: parsed.error.issues[0]?.message ?? "Invalid value." }] };
        nextValue = parsed.data;
      }

      if (scope.kind === "defaults") {
        const defaultAuth = checkTransitionAuthority({ caller, key, prev: currentSnapshot.resolved.defaults[key], next: nextValue, scope, effectiveShadowMode: currentSnapshot.resolved.scalars.shadowMode });
        if (!defaultAuth.allowed) {
          const noCmd = defaultAuth.command === "" ? " No terminal command exists for this setting yet." : "";
          return { ok: false, errors: [{ field: key, code: "terminal_only", message: `${defaultAuth.reason}${noCmd}`, ...(defaultAuth.command ? { command: defaultAuth.command } : {}) }] };
        }
        if (key === "machinePool") {
          const inheritors = activeFactories.filter((f) => resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true }).sources.machinePool !== "project");
          const poolCheck = await validatePoolForFactories(nextValue as string[], inheritors, true, state);
          if (poolCheck.errors.length > 0) return { ok: false, errors: poolCheck.errors };
          warnings.push(...poolCheck.warnings);
        }
        const nextNative = isNativeInheritableKey(key) ? { ...state.native, [key]: key === "machinePool" ? formatMachinePool(nextValue as string[]) : nextValue } : state.native;
        const nextDefaults = isFactoryOwnedDefaultKey(key) ? { ...state.factoryDefaults, [key]: nextValue } : state.factoryDefaults;
        const trans = checkImpactTransitions(caller, activeFactories, state, { native: nextNative, factoryDefaults: nextDefaults, roster: state.roster });
        if (!trans.ok) return { ok: false, errors: [trans.error] };
        const confirmReasons = defaultAuth.requiresConfirm ? [defaultAuth.requiresConfirm, ...trans.confirmReasons.filter((r) => r !== defaultAuth.requiresConfirm)] : trans.confirmReasons;

        const affectedProjects: string[] = [];
        const unchangedProjects: string[] = [];
        const overlaps: Array<{ scope: string; result: OverlapResult }> = [];
        if (key === "quotaPolicy") {
          const ov = builderReview1Overlap(resolveEffectiveSettings({ native: nextNative, factoryDefaults: nextDefaults, roster: state.roster }));
          if (ov.overlaps && !currentSnapshot.overlap.overlaps) overlaps.push({ scope: "Defaults", result: ov });
          else if (ov.overlaps) warnings.push(`Defaults: ${ov.detail}`);
        }
        for (const f of activeFactories) {
          const before = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
          const after = resolveEffectiveSettings({ native: nextNative, factoryDefaults: nextDefaults, roster: state.roster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
          if (stableJson(before.scalars[key]) !== stableJson(after.scalars[key])) {
            affectedProjects.push(f.prefix);
            if (key === "quotaPolicy") { const ovAfter = builderReview1Overlap(after); if (ovAfter.overlaps && !builderReview1Overlap(before).overlaps) overlaps.push({ scope: f.prefix, result: ovAfter }); }
            if (key === "agentPermissions" || key === "quotaPolicy") {
              const permCheck = await evaluatePermissionModeImpact({
                before,
                after,
                scopeLabel: f.prefix,
                roleKeys: AGENT_KEYS,
                rejectNewlyIncompatible: false,
              });
              warnings.push(...permCheck.warnings);
            }
          } else unchangedProjects.push(f.prefix);
        }
        if (key === "agentPermissions" || key === "quotaPolicy") {
          const afterDefaults = resolveEffectiveSettings({ native: nextNative, factoryDefaults: nextDefaults, roster: state.roster });
          const permCheck = await evaluatePermissionModeImpact({
            before: currentSnapshot.resolved,
            after: afterDefaults,
            scopeLabel: "Defaults",
            roleKeys: AGENT_KEYS,
            rejectNewlyIncompatible: false,
          });
          warnings.push(...permCheck.warnings);
        }
        const impact: SettingsImpact = { affectedProjects, unchangedProjects, displacedChoices, warnings, overlaps, trialChange: isTrialKey(key) ? `Shared trial setting ${key} changes for ${affectedProjects.length} inheriting project(s).` : null };
        const plan: WritePlan = isNativeInheritableKey(key) ? { nativePatch: { [key]: key === "machinePool" ? formatMachinePool(nextValue as string[]) : nextValue } } : { factoryDefaultsPatch: { [key]: nextValue } as Partial<FactoryDefaults> };
        return finishEvaluation(revision, scope, change, impact, plan, confirmReasons);
      }

      const factory = state.factories.find((f) => f.prefix === scope.prefix)!;
      const legacyPaused = state.legacyPausedByPrefix[factory.prefix] === true;
      const before = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory, legacyPaused });
      const nextOverrides = cloneOverrides(adoptLegacyFactory(factory, legacyPaused, state.factoryDefaults));
      let needsPrivateTrial = false;
      let trialChange: string | null = null;
      if (change.kind === "set") {
        nextOverrides.values = { ...(nextOverrides.values ?? {}), [key]: nextValue } as Partial<InheritableScalars>;
        if (isTrialKey(key) && nextOverrides.trialId === undefined) {
          needsPrivateTrial = true;
          trialChange = key === "shadowPrs"
            ? `${factory.prefix} switches from the shared trial to its own private trial with ${String(nextValue)} pull request(s) left.`
            : `${factory.prefix} switches from the shared trial to its own private trial (starting with 0 pull requests left; shared budget is not cloned).`;
        }
      } else {
        if (nextOverrides.values) { delete nextOverrides.values[key]; if (Object.keys(nextOverrides.values).length === 0) delete nextOverrides.values; }
        if (isTrialKey(key) && !hasTrialOverride(nextOverrides) && nextOverrides.trialId !== undefined) {
          const prevTrialId = nextOverrides.trialId; delete nextOverrides.trialId;
          trialChange = `${factory.prefix} returns to the shared trial (its earlier private trial #${prevTrialId} history stays separate).`;
        } else if (key === "shadowPrs" && hasTrialOverride(nextOverrides)) {
          trialChange = `${factory.prefix} stays on its private trial; its remaining count resets to 0 (shared budget is not cloned).`;
        }
      }
      const previewOverrides = needsPrivateTrial ? { ...nextOverrides, trialId: 999_999 } : nextOverrides;
      const clearLegacyPause = key === "prReviews" && (change.kind === "reset" || nextValue === true);
      const trans = checkImpactTransitions(caller, [factory], state, { native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, projectPrefix: factory.prefix, projectOverrides: previewOverrides, clearLegacyPause });
      if (!trans.ok) return { ok: false, errors: [trans.error] };
      if (key === "machinePool" && change.kind === "set") {
        const poolCheck = await validatePoolForFactories(nextValue as string[], [factory], false, state);
        if (poolCheck.errors.length > 0) return { ok: false, errors: poolCheck.errors };
        warnings.push(...poolCheck.warnings);
      }
      const after = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: { ...factory, settingsOverrides: previewOverrides }, legacyPaused: clearLegacyPause ? false : legacyPaused });
      const changed = stableJson(before.scalars[key]) !== stableJson(after.scalars[key]) || (change.kind === "reset" && before.sources[key] === "project") || (change.kind === "set" && before.sources[key] !== "project");
      const overlaps: Array<{ scope: string; result: OverlapResult }> = [];
      if (key === "quotaPolicy") { const ovAfter = builderReview1Overlap(after); if (ovAfter.overlaps && !builderReview1Overlap(before).overlaps) overlaps.push({ scope: factory.prefix, result: ovAfter }); }
      if (key === "agentPermissions" || key === "quotaPolicy") {
        const permCheck = await evaluatePermissionModeImpact({
          before,
          after,
          scopeLabel: factory.prefix,
          roleKeys: AGENT_KEYS,
          rejectNewlyIncompatible: false,
        });
        warnings.push(...permCheck.warnings);
      }
      const pauseKv: "set" | "delete" | undefined = key === "prReviews" ? (clearLegacyPause ? "delete" : "set") : undefined;
      return finishEvaluation(revision, scope, change, { affectedProjects: changed ? [factory.prefix] : [], unchangedProjects: activeFactories.filter((f) => f.prefix !== factory.prefix || !changed).map((f) => f.prefix), displacedChoices, warnings, overlaps, trialChange }, { projectPatch: { prefix: factory.prefix, nextOverrides: cleanEmptyOverrides(nextOverrides), pauseKv, needsPrivateTrial } }, trans.confirmReasons);
    }

    // ----- Role edit (shared defaults & project path) -----
    if (isAgentKey(key)) {
      const role = key;
      const isDefaults = scope.kind === "defaults";
      const factory = isDefaults ? undefined : state.factories.find((f) => f.prefix === scope.prefix)!;
      const legacyPaused = factory ? state.legacyPausedByPrefix[factory.prefix] === true : false;
      const nextOverrides = factory ? cloneOverrides(adoptLegacyFactory(factory, legacyPaused, state.factoryDefaults)) : undefined;
      let nextRoster = state.roster;
      let nextProviderChains = state.native.providerChains;
      let needsPrivateTrial = false;
      let trialChange: string | null = null;

      let entriesChanged = false;
      if (change.kind === "reset") {
        if (nextOverrides?.roles) { delete nextOverrides.roles[role]; if (Object.keys(nextOverrides.roles).length === 0) delete nextOverrides.roles; }
        if (isTrialKey(role) && nextOverrides && !hasTrialOverride(nextOverrides) && nextOverrides.trialId !== undefined) {
          const prevTrialId = nextOverrides.trialId; delete nextOverrides.trialId;
          trialChange = `${factory!.prefix} returns to the shared trial (its earlier private trial #${prevTrialId} history stays separate).`;
        }
      } else {
        const val = change.value as Record<string, unknown>;
        if (!val || typeof val !== "object" || Array.isArray(val)) return { ok: false, errors: [{ field: role, code: "invalid_value", message: `Expected a role object for ${role}.` }] };
        const derived = deriveRoleUpdate(role, currentSnapshot.resolved.roles[role], val, {
          quotaPolicy: currentSnapshot.resolved.scalars.quotaPolicy,
          builtin: defaultChain(role, currentSnapshot.resolved.roles[role].exec.providerId),
        });
        if (!derived.ok) return { ok: false, errors: [{ field: role, code: derived.code, message: derived.message }] };
        entriesChanged = derived.entriesChanged;
        displacedChoices.push(...derived.displaced);
        // Only validate the saved list when the caller actually changed it.
        const derivedFirst = derived.entries && derived.entries.length > 0 ? derived.entries[0]! : null;
        const isDormantExec = currentSnapshot.resolved.scalars.quotaPolicy !== "off"
          && derivedFirst !== null
          && derivedFirst.provider !== derived.exec.providerId;
        const catalogCheck = await validateRoleAgainstCatalog(
          role,
          derived.exec,
          entriesChanged ? derived.entries : null,
          currentSnapshot.resolved.roles[role],
          currentSnapshot.resolved.scalars.agentPermissions,
          { isDormantExec },
        );
        if (catalogCheck.errors.length > 0) return { ok: false, errors: catalogCheck.errors };
        warnings.push(...catalogCheck.warnings);

        if (isDefaults) {
          if (entriesChanged) {
            const patched = patchProviderChainsRaw(state.native.providerChains, { [role]: derived.entries });
            if (!patched.ok) return { ok: false, errors: [{ field: "providerChains", code: "invalid_chain", message: patched.error }] };
            nextProviderChains = patched.json;
          }
          nextRoster = { roles: { ...state.roster.roles, [role]: derived.exec }, shadowCustomModel: role === "shadow" ? derived.shadowCustomModel : state.roster.shadowCustomModel };
        } else if (nextOverrides) {
          nextOverrides.roles = {
            ...(nextOverrides.roles ?? {}),
            [role]: {
              ...derived.exec,
              entries: derived.entries === null ? null : toWireChainEntries(derived.entries) as ChainEntry[],
              ...(role === "shadow" ? { shadowCustomModel: derived.shadowCustomModel } : {}),
            },
          };
          if (isTrialKey(role) && nextOverrides.trialId === undefined) {
            needsPrivateTrial = true;
            trialChange = `${factory!.prefix} switches from the shared trial to its own private trial (starting with 0 pull requests left; shared budget is not cloned).`;
          }
        }
      }

      const nextNative = isDefaults ? { ...state.native, providerChains: nextProviderChains } : state.native;
      const previewOverrides = needsPrivateTrial ? { ...nextOverrides!, trialId: 999_999 } : nextOverrides;
      // Check [factory] explicitly on project scope so archived projects cannot bypass authority checks.
      const trans = checkImpactTransitions(caller, factory ? [factory] : activeFactories, state, { native: nextNative, factoryDefaults: state.factoryDefaults, roster: nextRoster, projectPrefix: factory?.prefix, projectOverrides: previewOverrides });
      if (!trans.ok) return { ok: false, errors: [trans.error] };

      const affectedProjects: string[] = [];
      const unchangedProjects: string[] = [];
      const overlaps: Array<{ scope: string; result: OverlapResult }> = [];
      const rolesToCheck: AgentKey[] = [role];
      if (role === "plan") rolesToCheck.push("designreview");
      if (role === "qa") rolesToCheck.push("scenarios");
      const rejectPerm = change.kind !== "reset";
      if (isDefaults) {
        const afterDefaults = resolveEffectiveSettings({ native: nextNative, factoryDefaults: state.factoryDefaults, roster: nextRoster });
        if (role === "build" || role === "review1") {
          const ovBefore = builderReview1Overlap(currentSnapshot.resolved);
          const ovAfter = builderReview1Overlap(afterDefaults);
          if (overlapWorsened(ovBefore, ovAfter)) overlaps.push({ scope: "Defaults", result: ovAfter });
          else if (ovAfter.overlaps) warnings.push(`Defaults: ${ovAfter.detail}`);
        }
        const defaultPermCheck = await evaluatePermissionModeImpact({
          before: currentSnapshot.resolved,
          after: afterDefaults,
          scopeLabel: "Defaults",
          roleKeys: rolesToCheck,
          rejectNewlyIncompatible: rejectPerm,
        });
        if (defaultPermCheck.errors.length > 0) return { ok: false, errors: defaultPermCheck.errors };
        warnings.push(...defaultPermCheck.warnings);
        for (const f of activeFactories) {
          if (f.settingsOverrides?.roles?.[role] !== undefined) { unchangedProjects.push(f.prefix); continue; }
          affectedProjects.push(f.prefix);
          const beforeF = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
          const afterF = resolveEffectiveSettings({ native: nextNative, factoryDefaults: state.factoryDefaults, roster: nextRoster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
          if (role === "build" || role === "review1") {
            const ovBefore = builderReview1Overlap(beforeF);
            const ovAfter = builderReview1Overlap(afterF);
            if (overlapWorsened(ovBefore, ovAfter)) overlaps.push({ scope: f.prefix, result: ovAfter });
            else if (ovAfter.overlaps) warnings.push(`${f.prefix}: ${ovAfter.detail}`);
          }
          const projPermCheck = await evaluatePermissionModeImpact({
            before: beforeF,
            after: afterF,
            scopeLabel: f.prefix,
            roleKeys: rolesToCheck,
            rejectNewlyIncompatible: false,
          });
          warnings.push(...projPermCheck.warnings);
        }
        if (isTrialKey(role)) trialChange = `Shared trial role ${AGENT_LABELS[role]} changes for ${affectedProjects.length} inheriting project(s).`;
      } else {
        affectedProjects.push(factory!.prefix);
        unchangedProjects.push(...activeFactories.filter((f) => f.prefix !== factory!.prefix).map((f) => f.prefix));
        const afterF = resolveEffectiveSettings({ native: nextNative, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: { ...factory!, settingsOverrides: previewOverrides }, legacyPaused });
        if (role === "build" || role === "review1") {
          const ovBefore = builderReview1Overlap(currentSnapshot.resolved);
          const ovAfter = builderReview1Overlap(afterF);
          if (overlapWorsened(ovBefore, ovAfter)) overlaps.push({ scope: factory!.prefix, result: ovAfter });
          else if (ovAfter.overlaps) warnings.push(`${factory!.prefix}: ${ovAfter.detail}`);
        }
        const projPermCheck = await evaluatePermissionModeImpact({
          before: currentSnapshot.resolved,
          after: afterF,
          scopeLabel: factory!.prefix,
          roleKeys: rolesToCheck,
          rejectNewlyIncompatible: rejectPerm,
        });
        if (projPermCheck.errors.length > 0) return { ok: false, errors: projPermCheck.errors };
        warnings.push(...projPermCheck.warnings);
      }
      const plan: WritePlan = isDefaults
        ? { rosterPatch: nextRoster, ...(nextProviderChains !== state.native.providerChains ? { nativePatch: { providerChains: nextProviderChains } } : {}) }
        : { projectPatch: { prefix: factory!.prefix, nextOverrides: cleanEmptyOverrides(nextOverrides!), needsPrivateTrial } };
      return finishEvaluation(revision, scope, change, { affectedProjects, unchangedProjects, displacedChoices, warnings, overlaps, trialChange }, plan, trans.confirmReasons);
    }

    return { ok: false, errors: [{ field: String(key), code: "unknown_key", message: `Unknown setting "${String(key)}".` }] };
  }

  async function writeRosterVerified(
    origRoster: RosterSnapshot,
    nextRoster: RosterSnapshot,
    onCommitState: (state: "none" | "committed" | "uncertain") => void,
  ): Promise<RosterSnapshot> {
    const before = await deps.readRoster();
    if (stableJson(before) !== stableJson(origRoster)) {
      throw new Error("The roster or the providers changed since this preview, so nothing was applied.");
    }
    const wrote = await deps.writeRoster(nextRoster);
    onCommitState("committed");
    let readback: RosterSnapshot;
    try {
      readback = await deps.readRoster();
    } catch (readError) {
      try {
        await deps.writeRoster(origRoster);
        const restoredCheck = await deps.readRoster();
        if (stableJson(restoredCheck) === stableJson(origRoster)) {
          cachedRoster = origRoster;
          onCommitState("none");
          throw new Error(`FAILED: roster readback failed (${String(readError)}); roster was restored; affected fields: agents.`);
        }
      } catch (restoreError) {
        if (String(restoreError).includes("roster was restored")) throw restoreError;
      }
      onCommitState("uncertain");
      throw new Error(`FAILED: roster readback failed (${String(readError)}) and rollback could not be confirmed; affected fields: agents.`);
    }
    if (stableJson(readback) === stableJson(nextRoster)) return wrote;
    try {
      await deps.writeRoster(origRoster);
      const restoredCheck = await deps.readRoster();
      if (stableJson(restoredCheck) === stableJson(origRoster)) {
        cachedRoster = origRoster;
        onCommitState("none");
        throw new Error("FAILED: roster readback did not match written values; roster was restored; affected fields: agents.");
      }
    } catch (restoreError) {
      if (String(restoreError).includes("roster was restored")) throw restoreError;
      onCommitState("uncertain");
      throw new Error(`FAILED: roster readback mismatch and rollback failed (${String(restoreError)}); affected fields: agents.`);
    }
    onCommitState("uncertain");
    throw new Error("FAILED: roster readback mismatch and rollback could not be confirmed; affected fields: agents.");
  }

  async function preview(snapshot: SettingsSnapshot, change: SettingsChange, caller: SettingsCaller): Promise<SettingsOutcome> {
    const state = await loadState();
    const fresh = buildSnapshotFromState(snapshot.scope, state);
    if (fresh.revision !== snapshot.revision) return { kind: "conflict", latest: fresh };
    const evaluated = await evaluateChange(snapshot.scope, change, caller, state, fresh.revision);
    if (!evaluated.ok) return { kind: "invalid", errors: evaluated.errors };
    return { kind: "preview", impact: evaluated.impact, ...(evaluated.challenge ? { challenge: evaluated.challenge } : {}) };
  }

  function applyNativePatchInMemory(base: NativeSettingsSnapshot, patch: Record<string, unknown>): NativeSettingsSnapshot {
    const merged = toNativeSnapshot({ ...base, ...patch });
    return {
      ...merged,
      rafterApiKeySet: "rafterApiKey" in patch ? merged.rafterApiKeySet : base.rafterApiKeySet,
      rafterGithubTokenSet: "rafterGithubToken" in patch ? merged.rafterGithubTokenSet : base.rafterGithubTokenSet,
    };
  }

  async function apply(
    snapshot: SettingsSnapshot,
    change: SettingsChange,
    caller: SettingsCaller,
    confirm?: string,
    options?: {
      catalog?: RosterCatalog;
      onCommitted?: (committed: SettingsSnapshot, meta: { uncertain: boolean; changed: boolean; changedPresetKeys?: string[] }) => void | Promise<void>;
    },
  ): Promise<SettingsOutcome> {
    let pendingNotice: { state: "committed" | "uncertain"; snapshot: SettingsSnapshot; changed: boolean; changedPresetKeys?: string[] } | null = null;
    try {
      return await withWriteLock(async () => {
        const state = await loadState();
        const fresh = buildSnapshotFromState(snapshot.scope, state);
        if (fresh.revision !== snapshot.revision) return { kind: "conflict", latest: fresh };
        const evaluated = await evaluateChange(snapshot.scope, change, caller, state, fresh.revision, options?.catalog);
        if (!evaluated.ok) return { kind: "invalid", errors: evaluated.errors };
        if (evaluated.challenge !== undefined && confirm !== evaluated.challenge.token) {
          return { kind: "preview", impact: evaluated.impact, challenge: evaluated.challenge };
        }

        const { plan } = evaluated;
        const plannedFactories = plan.projectPatch !== undefined
          ? state.factories.map((f) => (f.prefix === plan.projectPatch!.prefix
            ? { ...f, settingsOverrides: plan.projectPatch!.nextOverrides }
            : f))
          : state.factories;
        const plannedSnapshot = buildSnapshotFromState(snapshot.scope, {
          ...state,
          native: plan.nativePatch !== undefined ? applyNativePatchInMemory(state.native, plan.nativePatch) : state.native,
          roster: plan.rosterPatch !== undefined ? plan.rosterPatch : state.roster,
          factoryDefaults: plan.factoryDefaultsPatch !== undefined
            ? factoryDefaultsSchema.parse({ ...state.factoryDefaults, ...plan.factoryDefaultsPatch })
            : state.factoryDefaults,
          factories: plannedFactories,
        });
        const changedPresetKeys = evaluated.impact.presetProposals
          ? evaluated.impact.presetProposals.filter((seat) => seat.changed).map((seat) => seat.key)
          : undefined;
        const targetChanged = change.kind === "preset"
          ? (changedPresetKeys?.length ?? 0) > 0
          : (() => {
            const beforeRow = fresh.rows.find((row) => row.key === change.key);
            const afterRow = plannedSnapshot.rows.find((row) => row.key === change.key);
            return stableJson(beforeRow?.effective) !== stableJson(afterRow?.effective)
              || beforeRow?.source !== afterRow?.source
              || stableJson(beforeRow?.effectiveChain) !== stableJson(afterRow?.effectiveChain);
          })();
        const setCommitState = (next: "none" | "committed" | "uncertain") => {
          pendingNotice = next === "none" ? null : { state: next, snapshot: plannedSnapshot, changed: targetChanged, changedPresetKeys };
        };

        if (plan.rosterPatch !== undefined && plan.nativePatch?.providerChains !== undefined) {
          const origRoster = state.roster;
          const origNative = state.native;
          const latestNativeBefore = toNativeSnapshot(await deps.readNativeRaw());
          if (latestNativeBefore.providerChains !== origNative.providerChains) {
            return { kind: "conflict", latest: buildSnapshotFromState(snapshot.scope, await loadState()) };
          }
          const wroteRoster = await writeRosterVerified(origRoster, plan.rosterPatch, setCommitState);
          let nativeWriteAttempted = false;
          try {
            nativeWriteAttempted = true;
            await deps.writeNative(plan.nativePatch);
            setCommitState("committed");
            const readbackNative = toNativeSnapshot(await deps.readNativeRaw());
            if (readbackNative.providerChains !== plan.nativePatch.providerChains) {
              throw new Error("providerChains readback mismatch");
            }
            cachedRoster = wroteRoster;
            cachedNative = readbackNative;
          } catch (error) {
            const rollbackIssues: string[] = [];
            let rosterRolledBack = false;
            let nativeRolledBack = false;
            const currentNative = await deps.readNativeRaw().then(toNativeSnapshot).catch(() => null);
            let nativeConfirmedOrig = false;
            if (currentNative !== null && currentNative.providerChains === plan.nativePatch.providerChains) {
              try {
                await deps.writeNative({ providerChains: origNative.providerChains });
                const checkNative = await deps.readNativeRaw().then(toNativeSnapshot).catch(() => null);
                if (checkNative !== null && checkNative.providerChains === origNative.providerChains) {
                  cachedNative = checkNative;
                  nativeRolledBack = true;
                  nativeConfirmedOrig = true;
                } else {
                  rollbackIssues.push("could not confirm providerChains rollback");
                }
              } catch (restoreError) {
                cachedNative = currentNative;
                rollbackIssues.push(`providerChains rollback failed (${String(restoreError)})`);
              }
            } else if (currentNative !== null && currentNative.providerChains === origNative.providerChains) {
              nativeConfirmedOrig = true;
            } else if (currentNative !== null && currentNative.providerChains !== origNative.providerChains) {
              cachedNative = currentNative;
              rollbackIssues.push("skipped providerChains rollback because it changed concurrently");
            } else if (currentNative === null) {
              rollbackIssues.push("could not verify providerChains state after failure");
            }
            const currentRoster = await deps.readRoster().catch(() => null);
            let rosterConfirmedOrig = false;
            if (currentRoster !== null && stableJson(currentRoster) === stableJson(plan.rosterPatch)) {
              try {
                await deps.writeRoster(origRoster);
                const checkRoster = await deps.readRoster().catch(() => null);
                if (checkRoster !== null && stableJson(checkRoster) === stableJson(origRoster)) {
                  cachedRoster = checkRoster;
                  rosterRolledBack = true;
                  rosterConfirmedOrig = true;
                } else {
                  rollbackIssues.push("could not confirm roster rollback");
                }
              } catch (restoreError) {
                cachedRoster = currentRoster;
                rollbackIssues.push(`roster rollback failed (${String(restoreError)})`);
              }
            } else if (currentRoster !== null && stableJson(currentRoster) === stableJson(origRoster)) {
              rosterConfirmedOrig = true;
            } else if (currentRoster !== null && stableJson(currentRoster) !== stableJson(origRoster)) {
              cachedRoster = currentRoster;
              rollbackIssues.push("skipped roster rollback because agents changed concurrently");
            } else if (currentRoster === null) {
              rollbackIssues.push("could not verify roster state after failure");
            }
            if (rollbackIssues.length === 0 && nativeConfirmedOrig && rosterConfirmedOrig) {
              setCommitState("none");
            } else if (nativeWriteAttempted || pendingNotice !== null) {
              setCommitState("uncertain");
            }
            const affected = rollbackIssues.length > 0 ? "agents, providerChains" : "providerChains";
            const restored = [rosterRolledBack ? "roster" : null, nativeRolledBack ? "providerChains" : null].filter(Boolean).join(" and ");
            const details = rollbackIssues.length > 0
              ? rollbackIssues.join("; ")
              : `${restored || "state"} was restored`;
            throw new Error(`FAILED: providerChains write failed (${String(error)}); ${details}; affected fields: ${affected}.`);
          }
        } else {
          if (plan.rosterPatch !== undefined) {
            cachedRoster = await writeRosterVerified(state.roster, plan.rosterPatch, setCommitState);
          }
          if (plan.nativePatch !== undefined) {
            if (plan.nativePatch.providerChains !== undefined) {
              const latestNativeBefore = toNativeSnapshot(await deps.readNativeRaw());
              if (latestNativeBefore.providerChains !== state.native.providerChains) {
                return { kind: "conflict", latest: buildSnapshotFromState(snapshot.scope, await loadState()) };
              }
            }
            const rawWritten = await deps.writeNative(plan.nativePatch);
            setCommitState("committed");
            cachedNative = toNativeSnapshot(rawWritten);
          }
        }

        if (plan.factoryDefaultsPatch !== undefined) {
          const nextDefaults = factoryDefaultsSchema.parse({ ...state.factoryDefaults, ...plan.factoryDefaultsPatch });
          await deps.writeKv(FACTORY_DEFAULTS_KV, nextDefaults);
          setCommitState("committed");
          cachedFactoryDefaults = nextDefaults;
        }

        if (plan.projectPatch !== undefined) {
          const patch = plan.projectPatch;
          if (patch.needsPrivateTrial && patch.nextOverrides.trialId === undefined) {
            if (!deps.createTrial) throw new Error("Private trial storage is unavailable.");
            patch.nextOverrides.trialId = await deps.createTrial();
          }
          const pauseKey = `${PR_WATCH_PAUSED_PREFIX}${patch.prefix}`;
          const hadPrevPauseCache = cachedLegacyPaused.has(patch.prefix);
          const prevPauseCache = cachedLegacyPaused.get(patch.prefix);
          const prevPauseKv = patch.pauseKv !== undefined ? await deps.readKv<boolean>(pauseKey) : undefined;
          if (patch.pauseKv === "set") { await deps.writeKv(pauseKey, true); cachedLegacyPaused.set(patch.prefix, true); }
          else if (patch.pauseKv === "delete") { await deps.deleteKv(pauseKey); cachedLegacyPaused.set(patch.prefix, false); }
          try {
            await deps.mutateFactory(patch.prefix, (current) => {
              current.settingsOverrides = patch.nextOverrides;
              const resolved = resolveFromCache(current);
              syncFactoryRecordFields(current, resolved.scalars);
              if (change.kind === "reset" && change.key === "mergePolicy") {
                current.mergeLarge = false;
              }
              deps.validateFactory?.(current);
            });
            setCommitState("committed");
          } catch (error) {
            if (patch.pauseKv !== undefined) {
              try {
                if (prevPauseKv === undefined) await deps.deleteKv(pauseKey);
                else await deps.writeKv(pauseKey, prevPauseKv);
              } catch (restoreError) {
                deps.logWarn?.(`could not restore legacy pause flag for ${patch.prefix}: ${String(restoreError)}`);
              }
              if (hadPrevPauseCache) cachedLegacyPaused.set(patch.prefix, prevPauseCache!);
              else cachedLegacyPaused.delete(patch.prefix);
            }
            throw error;
          }
          indexFactorySync(await deps.findFactory(patch.prefix));
        }

        const latestFactories = await deps.listFactories();
        if (snapshot.scope.kind === "defaults") {
          for (const f of latestFactories) {
            const resolved = resolveFromCache(f);
            cachedEffective.set(f.prefix, resolved);
            const needsMergeLargeClear = resolved.scalars.mergePolicy === "person" && f.mergeLarge === true;
            if (plan.factoryDefaultsPatch !== undefined && (FACTORY_OWNED_DEFAULT_KEYS.some((k) => f[k] !== resolved.scalars[k]) || needsMergeLargeClear)) {
              await deps.mutateFactory(f.prefix, (current) => {
                syncFactoryRecordFields(current, resolved.scalars);
                deps.validateFactory?.(current);
              });
            }
          }
          deps.onFactoriesChanged(latestFactories.map((f) => f.prefix), change.kind === "preset" ? "preset" : change.key);
        } else {
          refreshCacheSync(latestFactories);
          deps.onFactoriesChanged([snapshot.scope.prefix], change.kind === "preset" ? "preset" : change.key);
        }
        return { kind: "ok", snapshot: buildSnapshotFromState(snapshot.scope, await loadState()), impact: evaluated.impact };
      });
    } finally {
      // Send after the write lock is released so a slow notification service never blocks other saves.
      if (pendingNotice !== null && options?.onCommitted !== undefined) {
        const noticeToSend = pendingNotice as { state: "committed" | "uncertain"; snapshot: SettingsSnapshot; changed: boolean; changedPresetKeys?: string[] };
        await options.onCommitted(noticeToSend.snapshot, {
          uncertain: noticeToSend.state === "uncertain",
          changed: noticeToSend.changed,
          ...(noticeToSend.changedPresetKeys !== undefined ? { changedPresetKeys: noticeToSend.changedPresetKeys } : {}),
        });
      }
    }
  }

  async function claimShadowSlot(prefix: string): Promise<{ claimed: boolean; trialId: number; scope: "shared" | "private"; remaining: number }> {
    return withWriteLock(async () => {
      const factory = await deps.findFactory(prefix);
      const eff = await effectiveFor(factory);
      if (eff.scalars.shadowPrs <= 0) return { claimed: false, trialId: eff.trial.trialId, scope: eff.trial.scope, remaining: 0 };
      if (eff.trial.scope === "private") {
        const nextCount = eff.scalars.shadowPrs - 1;
        await deps.mutateFactory(prefix, (current) => {
          const ov = cloneOverrides(current.settingsOverrides);
          ov.values = { ...(ov.values ?? {}), shadowPrs: nextCount };
          current.settingsOverrides = ov;
        });
        indexFactorySync(await deps.findFactory(prefix));
        return { claimed: true, trialId: eff.trial.trialId, scope: "private", remaining: nextCount };
      }
      const nextCount = Math.max(0, (await fetchNative()).shadowPrs - 1);
      cachedNative = toNativeSnapshot(await deps.writeNative({ shadowPrs: nextCount }));
      refreshCacheSync(await deps.listFactories());
      return { claimed: true, trialId: 0, scope: "shared", remaining: nextCount };
    });
  }

  async function refundShadowSlot(prefix: string, trialId: number): Promise<void> {
    await withWriteLock(async () => {
      if (trialId > 0) {
        await deps.mutateFactory(prefix, (current) => {
          if (current.settingsOverrides?.trialId !== trialId) return;
          const ov = cloneOverrides(current.settingsOverrides);
          ov.values = { ...(ov.values ?? {}), shadowPrs: Math.min(50, (ov.values?.shadowPrs ?? 0) + 1) };
          current.settingsOverrides = ov;
        });
        indexFactorySync(await deps.findFactory(prefix));
        return;
      }
      const cur = (await fetchNative()).shadowPrs;
      cachedNative = toNativeSnapshot(await deps.writeNative({ shadowPrs: Math.min(50, cur + 1) }));
      refreshCacheSync(await deps.listFactories());
    });
  }

  return {
    read, preview, apply, effectiveFor, effectiveForSync, resolveRecordSync, effectiveDefaults,
    initializeExistingFactories, handleNativeSettingsChange, indexFactorySync, removeFactorySync,
    claimShadowSlot, refundShadowSlot,
  };
}
