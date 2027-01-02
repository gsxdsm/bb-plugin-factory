import { z } from "zod";
import { AGENT_KEYS, AGENT_LABELS, computePreset, sameExec, type AgentKey, type Exec, type PresetSeat, type RosterCatalog, type RosterPreset } from "./roster";
import { parseProviderChains, validateChainEntries, type ChainEntry } from "./routing";
import {
  SETTINGS_REGISTRY,
  INITIAL_FACTORY_DEFAULTS,
  FACTORY_OWNED_DEFAULT_KEYS,
  INHERITABLE_SCALAR_KEYS,
  adoptLegacyFactory,
  applyChainWithRoster,
  builderReview1Overlap,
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
  parseMachinePool,
  resolveEffectiveSettings,
  roleValueSchema,
  syncFactoryRecordFields,
  type FactoryDefaults,
  type FactorySettingsInput,
  type FactorySettingsOverrides,
  type InheritableScalarKey,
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

export type SettingsChallenge = {
  token: string;
  reasons: string[];
  suggestions: string[];
};

export type SettingsError = {
  field: string;
  code: string;
  message: string;
  command?: string;
};

export type SettingsOutcome =
  | { kind: "preview"; impact: SettingsImpact; challenge?: SettingsChallenge }
  | { kind: "ok"; snapshot: SettingsSnapshot; impact: SettingsImpact }
  | { kind: "invalid"; errors: SettingsError[] }
  | { kind: "conflict"; latest: SettingsSnapshot };

export type HostInfo = {
  id: string;
  name?: string;
  status: string;
  lifecycle: { phase: string };
};

export type SettingsServiceDeps<TFactory extends FactorySettingsInput = FactorySettingsInput> = {
  pluginId: string;
  readNativeRaw: () => Promise<Record<string, unknown>>;
  writeNative: (patch: Record<string, unknown>) => Promise<Record<string, unknown>>;
  readRoster: () => Promise<RosterSnapshot>;
  writeRoster: (next: RosterSnapshot) => Promise<RosterSnapshot>;
  readKv: <T = unknown>(key: string) => Promise<T | undefined>;
  writeKv: (key: string, value: unknown) => Promise<void>;
  deleteKv: (key: string) => Promise<void>;
  listFactories: () => Promise<TFactory[]>;
  findFactory: (prefix: string) => Promise<TFactory>;
  mutateFactory: <R>(prefix: string, change: (factory: TFactory) => R) => Promise<R>;
  onFactoriesChanged: (prefixes: string[], reason: string) => void;
  onNativeChanged?: (changedKeys: string[]) => void;
  listProviders?: () => Promise<ReadonlyArray<{ id: string; available: boolean }> | null>;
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

function stableJson(value: unknown): string {
  return JSON.stringify(value);
}

function cloneOverrides(overrides?: FactorySettingsOverrides): FactorySettingsOverrides {
  return {
    ...(overrides?.initialized === true ? { initialized: true } : {}),
    ...(overrides?.values ? { values: { ...overrides.values, ...(overrides.values.machinePool ? { machinePool: [...overrides.values.machinePool] } : {}) } } : {}),
    ...(overrides?.roles ? { roles: Object.fromEntries(Object.entries(overrides.roles).map(([k, v]) => [k, v ? { ...v, entries: v.entries ? v.entries.map((e) => ({ ...e })) : null } : v])) } : {}),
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

function toRoleWire(role: ResolvedRole): RoleValue {
  return {
    providerId: role.exec.providerId,
    model: role.exec.model,
    reasoningLevel: role.exec.reasoningLevel,
    entries: role.explicitEntries === null ? null : role.explicitEntries.map((e) => ({ ...e })),
    ...(role.role === "shadow" ? { shadowCustomModel: role.shadowCustomModel } : {}),
  };
}

function serializeProviderChains(chains: Partial<Record<AgentKey, ChainEntry[]>>): string {
  const out: Record<string, unknown[]> = {};
  for (const key of AGENT_KEYS) {
    const entries = chains[key];
    if (entries === undefined) continue;
    out[key] = entries.map((entry) =>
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
  return JSON.stringify(out);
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

  async function loadFactoryDefaults(): Promise<FactoryDefaults> {
    const stored = await deps.readKv(FACTORY_DEFAULTS_KV);
    const parsed = factoryDefaultsSchema.safeParse(stored ?? {});
    const defaults = parsed.success ? parsed.data : { ...INITIAL_FACTORY_DEFAULTS };
    cachedFactoryDefaults = defaults;
    return defaults;
  }

  async function loadNative(): Promise<NativeSettingsSnapshot> {
    const snap = toNativeSnapshot(await deps.readNativeRaw());
    cachedNative = snap;
    return snap;
  }

  async function loadRoster(): Promise<RosterSnapshot> {
    const roster = await deps.readRoster();
    cachedRoster = roster;
    return roster;
  }

  async function readLegacyPausedMap(factories: readonly TFactory[]): Promise<Record<string, boolean>> {
    const map: Record<string, boolean> = {};
    for (const f of factories) {
      const paused = (await deps.readKv<boolean>(`${PR_WATCH_PAUSED_PREFIX}${f.prefix}`)) === true;
      map[f.prefix] = paused;
      cachedLegacyPaused.set(f.prefix, paused);
    }
    return map;
  }

  async function loadState() {
    const [native, factoryDefaults, roster, factories] = await Promise.all([
      loadNative(),
      loadFactoryDefaults(),
      loadRoster(),
      deps.listFactories(),
    ]);
    const legacyPausedByPrefix = await readLegacyPausedMap(factories);
    return { native, factoryDefaults, roster, factories, legacyPausedByPrefix };
  }

  function refreshCacheSync(factories: readonly TFactory[]): void {
    if (cachedNative === null || cachedRoster === null) return;
    for (const factory of factories) {
      const resolved = resolveEffectiveSettings({
        native: cachedNative,
        factoryDefaults: cachedFactoryDefaults,
        roster: cachedRoster,
        factory,
        legacyPaused: cachedLegacyPaused.get(factory.prefix) === true,
      });
      cachedEffective.set(factory.prefix, resolved);
    }
  }

  function indexFactorySync(factory: TFactory, legacyPaused?: boolean): ResolvedSettings | null {
    if (legacyPaused !== undefined) cachedLegacyPaused.set(factory.prefix, legacyPaused);
    if (cachedNative === null || cachedRoster === null) return null;
    const resolved = resolveEffectiveSettings({
      native: cachedNative,
      factoryDefaults: cachedFactoryDefaults,
      roster: cachedRoster,
      factory,
      legacyPaused: cachedLegacyPaused.get(factory.prefix) === true,
    });
    cachedEffective.set(factory.prefix, resolved);
    return resolved;
  }

  function removeFactorySync(prefix: string): void {
    cachedEffective.delete(prefix);
    cachedLegacyPaused.delete(prefix);
  }

  function effectiveForSync(factory: TFactory): ResolvedSettings {
    const hit = cachedEffective.get(factory.prefix);
    if (hit !== undefined && cachedNative !== null && cachedRoster !== null) return hit;
    if (cachedNative === null || cachedRoster === null) {
      throw new Error("Settings service cache is not initialized yet.");
    }
    return indexFactorySync(factory)!;
  }

  async function effectiveFor(factory: TFactory): Promise<ResolvedSettings> {
    const [native, factoryDefaults, roster] = await Promise.all([
      loadNative(),
      loadFactoryDefaults(),
      loadRoster(),
    ]);
    const legacyPaused = (await deps.readKv<boolean>(`${PR_WATCH_PAUSED_PREFIX}${factory.prefix}`)) === true;
    cachedLegacyPaused.set(factory.prefix, legacyPaused);
    const resolved = resolveEffectiveSettings({ native, factoryDefaults, roster, factory, legacyPaused });
    cachedEffective.set(factory.prefix, resolved);
    return resolved;
  }

  async function effectiveDefaults(): Promise<ResolvedSettings> {
    const [native, factoryDefaults, roster] = await Promise.all([
      loadNative(),
      loadFactoryDefaults(),
      loadRoster(),
    ]);
    return resolveEffectiveSettings({ native, factoryDefaults, roster });
  }

  /**
   * Idempotently initialize existing factory records (including archived ones) before
   * default edits are applied, without starting any work.
   */
  async function initializeExistingFactories(): Promise<void> {
    const defaults = await loadFactoryDefaults();
    const factories = await deps.listFactories();
    for (const factory of factories) {
      if (factory.settingsOverrides?.initialized === true) continue;
      const legacyPaused = (await deps.readKv<boolean>(`${PR_WATCH_PAUSED_PREFIX}${factory.prefix}`)) === true;
      await deps.mutateFactory(factory.prefix, (current) => {
        if (current.settingsOverrides?.initialized === true) return;
        current.settingsOverrides = adoptLegacyFactory(current, legacyPaused, defaults);
      });
    }
    const [native, roster] = await Promise.all([loadNative(), loadRoster()]);
    cachedNative = native;
    cachedRoster = roster;
    refreshCacheSync(await deps.listFactories());
  }

  function handleNativeSettingsChange(nextRaw: Record<string, unknown>, prevRaw: Record<string, unknown>, factories: readonly TFactory[]): void {
    const next = toNativeSnapshot(nextRaw);
    const prev = toNativeSnapshot(prevRaw);
    cachedNative = next;
    refreshCacheSync(factories);
    const changedKeys: string[] = [];
    for (const key of Object.keys(next) as (keyof NativeSettingsSnapshot)[]) {
      if (next[key] !== prev[key]) changedKeys.push(key);
    }
    if (changedKeys.length > 0) deps.onNativeChanged?.(changedKeys);
  }

  function buildSnapshotFromState(scope: SettingsScope, state: Awaited<ReturnType<typeof loadState>>): SettingsSnapshot {
    const factory = scope.kind === "project" ? state.factories.find((f) => f.prefix === scope.prefix) : undefined;
    if (scope.kind === "project" && factory === undefined) {
      throw new Error(`No factory ${scope.prefix}.`);
    }
    const resolved = resolveEffectiveSettings({
      native: state.native,
      factoryDefaults: state.factoryDefaults,
      roster: state.roster,
      factory,
      legacyPaused: factory ? state.legacyPausedByPrefix[factory.prefix] === true : false,
    });
    const revision = computeSettingsRevision({
      scope,
      native: state.native,
      factoryDefaults: state.factoryDefaults,
      roster: state.roster,
      factories: state.factories,
      legacyPausedByPrefix: state.legacyPausedByPrefix,
    });
    const activeFactories = state.factories.filter((f) => f.archivedAt === null);
    const inheritorsFor = (key: SettingKey): string[] => {
      if (scope.kind !== "defaults") return [];
      if (isInheritableScalarKey(key)) {
        return activeFactories.filter((f) => {
          const r = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
          return r.sources[key] !== "project";
        }).map((f) => f.prefix);
      }
      if (isAgentKey(key)) {
        return activeFactories.filter((f) => f.settingsOverrides?.roles?.[key] === undefined).map((f) => f.prefix);
      }
      return [];
    };

    const rows: SettingsRow[] = [];
    for (const key of INHERITABLE_SCALAR_KEYS) {
      const reg = SETTINGS_REGISTRY[key];
      rows.push({
        key,
        section: reg.section,
        label: reg.label,
        explanation: reg.explanation,
        effective: resolved.scalars[key],
        default: resolved.defaults[key],
        source: resolved.sources[key],
        allowedActions: reg.authority === "terminal-only" ? ["terminal"] : reg.authority === "tighten-only" ? ["tighten", "terminal"] : ["edit", ...(scope.kind === "project" && resolved.sources[key] === "project" ? ["reset"] : [])],
        warning: key === "shadowPrs" && resolved.trial.scope === "private" && factory?.settingsOverrides?.values?.shadowPrs === undefined
          ? "Private trial has no explicit count set, so it starts with 0 remaining pull requests (shared budget is not cloned)."
          : null,
        affectedProjects: inheritorsFor(key),
      });
    }
    for (const role of AGENT_KEYS) {
      const reg = SETTINGS_REGISTRY[role];
      const eff = resolved.roles[role];
      const def = resolved.defaultRoles[role];
      rows.push({
        key: role,
        section: reg.section,
        label: reg.label,
        explanation: reg.explanation,
        effective: toRoleWire(eff),
        default: toRoleWire(def),
        source: eff.source,
        allowedActions: ["edit", ...(scope.kind === "project" && eff.source === "project" ? ["reset"] : [])],
        warning: eff.warning ?? eff.inactiveChoice ?? null,
        affectedProjects: inheritorsFor(role),
      });
    }
    for (const key of ["rafterApiKey", "rafterGithubToken"] as const) {
      const reg = SETTINGS_REGISTRY[key];
      const status = { set: key === "rafterApiKey" ? state.native.rafterApiKeySet : state.native.rafterGithubTokenSet };
      rows.push({
        key,
        section: reg.section,
        label: reg.label,
        explanation: reg.explanation,
        effective: status,
        default: status,
        source: "shared",
        allowedActions: ["link"],
        warning: null,
        affectedProjects: activeFactories.map((f) => f.prefix),
      });
    }
    for (const key of ["migrationHold", "migrationReview", "allowFactoryStage"] as const) {
      const reg = SETTINGS_REGISTRY[key];
      const value = state.native[key];
      rows.push({
        key,
        section: reg.section,
        label: reg.label,
        explanation: reg.explanation,
        effective: value,
        default: value,
        source: "default",
        allowedActions: ["terminal"],
        warning: null,
        affectedProjects: [],
      });
    }

    return {
      scope,
      pluginId: deps.pluginId,
      revision,
      rows,
      warnings: resolved.warnings,
      resolved,
      overlap: builderReview1Overlap(resolved),
    };
  }

  async function read(scope: SettingsScope): Promise<SettingsSnapshot> {
    const state = await loadState();
    return buildSnapshotFromState(scope, state);
  }

  async function validateRoleAgainstCatalog(
    role: AgentKey,
    exec: Exec,
    entries: ChainEntry[] | null,
  ): Promise<{ errors: SettingsError[]; warnings: string[] }> {
    const errors: SettingsError[] = [];
    const warnings: string[] = [];
    const providers = deps.listProviders ? await deps.listProviders() : null;
    const toCheck: Array<{ provider: string; model: string | null; reasoningLevel: string | null; label: string }> = [
      { provider: exec.providerId, model: exec.model, reasoningLevel: exec.reasoningLevel, label: role },
    ];
    for (const entry of entries ?? []) {
      toCheck.push({
        provider: entry.provider,
        model: entry.model ?? null,
        reasoningLevel: entry.reasoningLevel ?? null,
        label: `${role} list entry ${entry.provider}${entry.model ? `/${entry.model}` : ""}`,
      });
    }
    const modelCache = new Map<string, Awaited<ReturnType<NonNullable<SettingsServiceDeps["providerModels"]>>>>();
    for (const item of toCheck) {
      if (providers !== null && !providers.some((p) => p.id === item.provider)) {
        errors.push({ field: role, code: "unknown_provider", message: `Unknown provider "${item.provider}" for ${item.label}.` });
        continue;
      }
      if (providers !== null && !providers.some((p) => p.id === item.provider && p.available)) {
        warnings.push(`Provider "${item.provider}" for ${item.label} is currently unavailable.`);
      }
      if (item.model === null && item.reasoningLevel === null) continue;
      if (!deps.providerModels) continue;
      if (!modelCache.has(item.provider)) {
        modelCache.set(item.provider, await deps.providerModels(item.provider).catch(() => null));
      }
      const models = modelCache.get(item.provider);
      if (models == null) continue;
      const entry = item.model === null ? models.find((m) => m.isDefault) : models.find((m) => m.id === item.model || m.model === item.model);
      if (entry === undefined && item.model !== null) {
        errors.push({ field: role, code: "unknown_model", message: `${item.provider} has no model "${item.model}".` });
      } else if (entry !== undefined && item.reasoningLevel !== null && !entry.supportedReasoningEfforts.some((e) => e.reasoningEffort === item.reasoningLevel)) {
        errors.push({
          field: role,
          code: "unsupported_reasoning",
          message: `${item.provider}/${entry.id} doesn't offer reasoning level ${item.reasoningLevel}.`,
        });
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
        if (!hosts.some((h) => h.id === hostId)) {
          errors.push({ field: "machinePool", code: "unknown_host", message: `Unknown machine "${hostId}".` });
        }
      }
    }
    if (errors.length > 0) return { errors, warnings };
    if (!deps.listProjectHosts) return { errors, warnings };

    for (const factory of targetFactories) {
      if (factory.archivedAt !== null) continue;
      const sources = await deps.listProjectHosts(factory).catch(() => null);
      if (sources === null) continue;
      const matching = pool.filter((id) => sources.includes(id));
      if (matching.length === 0) {
        if (isDefaultsEdit) {
          // Do not break a currently compatible active inheritor; warn for already incompatible projects.
          const currentResolved = resolveEffectiveSettings({
            native: state.native,
            factoryDefaults: state.factoryDefaults,
            roster: state.roster,
            factory,
            legacyPaused: state.legacyPausedByPrefix[factory.prefix] === true,
          });
          const prevPool = currentResolved.scalars.machinePool;
          const wasCompatible = prevPool.length === 0 || prevPool.some((id) => sources.includes(id));
          if (wasCompatible) {
            errors.push({
              field: "machinePool",
              code: "incompatible_pool",
              message: `Machine pool has no machine with ${factory.prefix}'s project checkout.`,
            });
          } else {
            warnings.push(`${factory.prefix} already has no matching machine in its pool; it will get no fresh pool placement until fixed.`);
          }
        } else {
          errors.push({
            field: "machinePool",
            code: "incompatible_pool",
            message: `None of the selected machines have ${factory.prefix}'s project checkout.`,
          });
        }
      } else if (hosts !== null) {
        const connected = matching.some((id) => hosts.some((h) => h.id === id && h.status === "connected" && h.lifecycle.phase === "active"));
        if (!connected) {
          warnings.push(`Selected machines for ${factory.prefix} are currently offline; fresh worktrees wait until one reconnects.`);
        }
      }
    }
    return { errors, warnings };
  }

  type Evaluation =
    | { ok: false; errors: SettingsError[] }
    | {
      ok: true;
      impact: SettingsImpact;
      challenge?: SettingsChallenge;
      plan: {
        nativePatch?: Record<string, unknown>;
        factoryDefaultsPatch?: Partial<FactoryDefaults>;
        rosterPatch?: RosterSnapshot;
        projectPatch?: {
          prefix: string;
          nextOverrides: FactorySettingsOverrides;
          pauseKv?: "set" | "delete";
          needsPrivateTrial?: boolean;
        };
        presetApplied?: string[];
        trialOwnerScope?: "shared" | "private";
      };
    };

  async function evaluateChange(
    scope: SettingsScope,
    change: SettingsChange,
    caller: SettingsCaller,
    state: Awaited<ReturnType<typeof loadState>>,
    revision: string,
  ): Promise<Evaluation> {
    const errors: SettingsError[] = [];
    const warnings: string[] = [];
    const displacedChoices: string[] = [];
    const activeFactories = state.factories.filter((f) => f.archivedAt === null);
    const currentSnapshot = buildSnapshotFromState(scope, state);

    // Agent threads cannot mutate any setting, including aliases.
    if (caller.kind === "cli-agent") {
      return {
        ok: false,
        errors: [{ field: change.kind === "preset" ? "preset" : change.key, code: "person_only", message: "Agents cannot change factory settings, including aliases." }],
      };
    }

    if (change.kind === "preset") {
      if (caller.kind !== "page" && caller.kind !== "cli-person") {
        return { ok: false, errors: [{ field: "preset", code: "person_only", message: "Only the person can apply a preset." }] };
      }
      if (!deps.listProviders || !deps.providerModels) {
        return { ok: false, errors: [{ field: "preset", code: "catalog_unavailable", message: "Provider catalog is unavailable." }] };
      }
      const providers = await deps.listProviders();
      if (providers === null) {
        return { ok: false, errors: [{ field: "preset", code: "preset_providers_unreadable", message: "Couldn't read the providers on this machine." }] };
      }
      const models: Record<string, any[]> = {};
      await Promise.all(providers.filter((p) => p.available).map(async (provider) => {
        const list = await deps.providerModels!(provider.id).catch(() => null);
        if (list) {
          models[provider.id] = list.map((m) => ({
            id: m.id, model: m.model, isDefault: m.isDefault,
            defaultReasoningEffort: m.defaultReasoningEffort,
            efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
          }));
        }
      }));
      const catalog: RosterCatalog = { providers, models };
      const currentRoles = Object.fromEntries(AGENT_KEYS.map((k) => [k, currentSnapshot.resolved.roles[k].exec])) as Record<AgentKey, Exec>;
      const freshSeats = computePreset(change.preset, currentRoles, catalog);
      const selected: PresetSeat[] = [];
      for (const item of change.seats) {
        const seat = freshSeats.find((s) => s.key === item.key);
        if (!seat) {
          errors.push({ field: item.key, code: "preset_seat_unknown", message: `Not a preset seat: ${item.key}.` });
          continue;
        }
        if (!sameExec(seat.proposed, item.proposed)) {
          return {
            ok: false,
            errors: [{ field: item.key, code: "preset_stale", message: "The roster or providers changed since this preview." }],
          };
        }
        selected.push(seat);
      }
      if (errors.length > 0) return { ok: false, errors };

      const nextRoster: RosterSnapshot = {
        roles: { ...state.roster.roles },
        shadowCustomModel: state.roster.shadowCustomModel,
      };
      const parsedChains = parseProviderChains(state.native.providerChains);
      const nextChains: Partial<Record<AgentKey, ChainEntry[]>> = { ...parsedChains.chains };
      const factory = scope.kind === "project" ? state.factories.find((f) => f.prefix === scope.prefix)! : undefined;
      const nextOverrides = factory ? cloneOverrides(adoptLegacyFactory(factory, state.legacyPausedByPrefix[factory.prefix] === true, state.factoryDefaults)) : undefined;

      for (const seat of selected) {
        const key = seat.key as AgentKey;
        const currentRole = currentSnapshot.resolved.roles[key];
        if (!seat.changed) continue;
        // Promote selected proposal to first place, preserve distinct remaining alternatives.
        const existingEntries = currentRole.explicitEntries;
        let nextEntries: ChainEntry[] | null = existingEntries;
        if (existingEntries !== null) {
          const promoted: ChainEntry = seat.proposed.model !== null
            ? {
              provider: seat.proposed.providerId,
              model: seat.proposed.model,
              ...(seat.proposed.reasoningLevel !== null ? { reasoningLevel: seat.proposed.reasoningLevel } : {}),
            }
            : { provider: seat.proposed.providerId };
          const rest = existingEntries.filter((e) => !(e.provider === promoted.provider && (e.model ?? null) === (promoted.model ?? null)));
          if (rest.length + 1 > 8) {
            errors.push({
              field: key,
              code: "chain_too_long",
              message: `Promoting ${seat.proposed.providerId} for ${AGENT_LABELS[key]} would exceed 8 entries; remove an entry first.`,
            });
            continue;
          }
          nextEntries = [promoted, ...rest];
        }
        if (scope.kind === "defaults") {
          nextRoster.roles[key] = seat.proposed;
          if (nextEntries !== null) nextChains[key] = nextEntries;
        } else if (nextOverrides) {
          nextOverrides.roles ??= {};
          nextOverrides.roles[key] = {
            providerId: seat.proposed.providerId,
            model: seat.proposed.model,
            reasoningLevel: seat.proposed.reasoningLevel,
            entries: nextEntries,
          };
        }
      }
      if (errors.length > 0) return { ok: false, errors };

      const nextNative = scope.kind === "defaults" ? { ...state.native, providerChains: serializeProviderChains(nextChains) } : state.native;
      const impacted = scope.kind === "project" ? [factory!] : activeFactories;
      const affectedProjects: string[] = [];
      const unchangedProjects: string[] = [];
      const overlaps: Array<{ scope: string; result: OverlapResult }> = [];
      for (const f of activeFactories) {
        if (scope.kind === "project" && f.prefix !== scope.prefix) {
          unchangedProjects.push(f.prefix);
          continue;
        }
        const before = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
        const afterF = scope.kind === "project" ? { ...f, settingsOverrides: nextOverrides } : f;
        const after = resolveEffectiveSettings({ native: nextNative, factoryDefaults: state.factoryDefaults, roster: scope.kind === "defaults" ? nextRoster : state.roster, factory: afterF, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
        const changed = selected.some((s) => stableJson(before.roles[s.key as AgentKey]) !== stableJson(after.roles[s.key as AgentKey]));
        if (changed) {
          affectedProjects.push(f.prefix);
          const ov = builderReview1Overlap(after);
          if (ov.overlaps) overlaps.push({ scope: f.prefix, result: ov });
        } else {
          unchangedProjects.push(f.prefix);
        }
      }
      const impact: SettingsImpact = { affectedProjects, unchangedProjects, displacedChoices, warnings, overlaps, trialChange: null, presetProposals: selected };
      if (overlaps.length > 0) {
        const token = computeConfirmToken({ revision, scope, change, impact });
        return {
          ok: true,
          impact,
          challenge: {
            token,
            reasons: overlaps.map((o) => `${o.scope}: ${o.result.detail}`),
            suggestions: [...new Set(overlaps.map((o) => o.result.suggestion).filter(Boolean))],
          },
          plan: scope.kind === "defaults"
            ? { rosterPatch: nextRoster, nativePatch: { providerChains: nextNative.providerChains }, presetApplied: selected.filter((s) => s.changed).map((s) => s.key) }
            : { projectPatch: { prefix: scope.prefix, nextOverrides: cleanEmptyOverrides(nextOverrides!) }, presetApplied: selected.filter((s) => s.changed).map((s) => s.key) },
        };
      }
      return {
        ok: true,
        impact,
        plan: scope.kind === "defaults"
          ? { rosterPatch: nextRoster, nativePatch: { providerChains: nextNative.providerChains }, presetApplied: selected.filter((s) => s.changed).map((s) => s.key) }
          : { projectPatch: { prefix: scope.prefix, nextOverrides: cleanEmptyOverrides(nextOverrides!) }, presetApplied: selected.filter((s) => s.changed).map((s) => s.key) },
      };
    }

    const key = change.key;
    if (isSecretKey(key)) {
      return { ok: false, errors: [{ field: key, code: "secret_protected", message: "Secrets cannot be read or edited here; use bb's plugin settings page." }] };
    }
    if (key === "providerChains") {
      return { ok: false, errors: [{ field: key, code: "aggregate_key", message: "Edit each role individually instead of aggregate providerChains JSON." }] };
    }

    if (scope.kind === "defaults" && change.kind === "reset") {
      return { ok: false, errors: [{ field: key, code: "cannot_reset_default", message: "Defaults cannot be reset to a parent scope." }] };
    }

    if (isMigrationKey(key)) {
      if (scope.kind === "project") {
        return { ok: false, errors: [{ field: key, code: "not_project_overridable", message: "Migration settings apply to the installation, not individual projects." }] };
      }
      if (change.kind !== "set") {
        return { ok: false, errors: [{ field: key, code: "cannot_reset_default", message: "Migration settings cannot be reset." }] };
      }
      const auth = checkTransitionAuthority({ caller, key, prev: state.native[key], next: change.value, scope });
      if (!auth.allowed) {
        return { ok: false, errors: [{ field: key, code: "terminal_only", message: auth.reason, command: auth.command }] };
      }
      const parsed = SETTINGS_REGISTRY[key].codec.safeParse(change.value);
      if (!parsed.success) {
        return { ok: false, errors: [{ field: key, code: "invalid_value", message: parsed.error.issues[0]?.message ?? "Invalid value." }] };
      }
      return {
        ok: true,
        impact: { affectedProjects: [], unchangedProjects: activeFactories.map((f) => f.prefix), displacedChoices: [], warnings: [], overlaps: [], trialChange: null },
        plan: { nativePatch: { [key]: parsed.data } },
      };
    }

    // Inheritable scalar key
    if (isInheritableScalarKey(key)) {
      let nextValue: unknown;
      if (change.kind === "set") {
        const parsed = SETTINGS_REGISTRY[key].codec.safeParse(change.value);
        if (!parsed.success) {
          return { ok: false, errors: [{ field: key, code: "invalid_value", message: parsed.error.issues[0]?.message ?? "Invalid value." }] };
        }
        nextValue = parsed.data;
      }

      if (scope.kind === "defaults") {
        // Check default-level authority first (even if every project currently overrides it!).
        const prevDefault = currentSnapshot.resolved.defaults[key];
        const confirmReasons: string[] = [];
        const suggestions: string[] = [];
        const defaultAuth = checkTransitionAuthority({
          caller,
          key,
          prev: prevDefault,
          next: nextValue,
          scope,
          effectiveShadowMode: currentSnapshot.resolved.scalars.shadowMode,
        });
        if (!defaultAuth.allowed) {
          return { ok: false, errors: [{ field: key, code: "terminal_only", message: defaultAuth.reason, command: defaultAuth.command }] };
        }
        if (defaultAuth.requiresConfirm) confirmReasons.push(defaultAuth.requiresConfirm);

        // Pool validation across active inheritors
        if (key === "machinePool") {
          const inheritors = activeFactories.filter((f) => {
            const r = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
            return r.sources.machinePool !== "project";
          });
          const poolCheck = await validatePoolForFactories(nextValue as string[], inheritors, true, state);
          if (poolCheck.errors.length > 0) return { ok: false, errors: poolCheck.errors };
          warnings.push(...poolCheck.warnings);
        }

        const nextNative = isNativeInheritableKey(key)
          ? { ...state.native, [key]: key === "machinePool" ? formatMachinePool(nextValue as string[]) : nextValue }
          : state.native;
        const nextFactoryDefaults = isFactoryOwnedDefaultKey(key)
          ? { ...state.factoryDefaults, [key]: nextValue }
          : state.factoryDefaults;

        const affectedProjects: string[] = [];
        const unchangedProjects: string[] = [];
        const overlaps: Array<{ scope: string; result: OverlapResult }> = [];
        const afterDefaults = resolveEffectiveSettings({ native: nextNative, factoryDefaults: nextFactoryDefaults, roster: state.roster });
        if (key === "quotaPolicy") {
          const ov = builderReview1Overlap(afterDefaults);
          if (ov.overlaps && !currentSnapshot.overlap.overlaps) {
            overlaps.push({ scope: "Defaults", result: ov });
          } else if (ov.overlaps) {
            warnings.push(`Defaults: ${ov.detail}`);
          }
        }
        for (const f of activeFactories) {
          const before = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
          const after = resolveEffectiveSettings({ native: nextNative, factoryDefaults: nextFactoryDefaults, roster: state.roster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
          if (stableJson(before.scalars[key]) !== stableJson(after.scalars[key])) {
            const pAuth = checkTransitionAuthority({
              caller,
              key,
              prev: before.scalars[key],
              next: after.scalars[key],
              scope: { kind: "project", prefix: f.prefix },
              effectiveShadowMode: after.scalars.shadowMode,
            });
            if (!pAuth.allowed) {
              return { ok: false, errors: [{ field: key, code: "terminal_only", message: `${f.prefix}: ${pAuth.reason}`, command: pAuth.command }] };
            }
            if (pAuth.requiresConfirm && !confirmReasons.includes(pAuth.requiresConfirm)) confirmReasons.push(pAuth.requiresConfirm);
            affectedProjects.push(f.prefix);
            if (key === "quotaPolicy") {
              const ovBefore = builderReview1Overlap(before);
              const ovAfter = builderReview1Overlap(after);
              if (ovAfter.overlaps && !ovBefore.overlaps) overlaps.push({ scope: f.prefix, result: ovAfter });
            }
          } else {
            unchangedProjects.push(f.prefix);
          }
        }
        const trialChange = isTrialKey(key)
          ? `Shared trial setting ${key} changes for ${affectedProjects.length} inheriting project(s).`
          : null;
        const impact: SettingsImpact = { affectedProjects, unchangedProjects, displacedChoices, warnings, overlaps, trialChange };
        for (const o of overlaps) {
          confirmReasons.push(`${o.scope}: ${o.result.detail}`);
          if (o.result.suggestion) suggestions.push(o.result.suggestion);
        }
        const plan = isNativeInheritableKey(key)
          ? { nativePatch: { [key]: key === "machinePool" ? formatMachinePool(nextValue as string[]) : nextValue } }
          : { factoryDefaultsPatch: { [key]: nextValue } as Partial<FactoryDefaults> };
        if (confirmReasons.length > 0) {
          const token = computeConfirmToken({ revision, scope, change, impact });
          return { ok: true, impact, challenge: { token, reasons: confirmReasons, suggestions: [...new Set(suggestions)] }, plan };
        }
        return { ok: true, impact, plan };
      }

      // Project scope scalar edit or reset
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
        if (nextOverrides.values) {
          delete nextOverrides.values[key];
          if (Object.keys(nextOverrides.values).length === 0) delete nextOverrides.values;
        }
        if (isTrialKey(key) && !hasTrialOverride(nextOverrides) && nextOverrides.trialId !== undefined) {
          const prevTrialId = nextOverrides.trialId;
          delete nextOverrides.trialId;
          trialChange = `${factory.prefix} returns to the shared trial (its earlier private trial #${prevTrialId} history stays separate).`;
        } else if (key === "shadowPrs" && hasTrialOverride(nextOverrides)) {
          trialChange = `${factory.prefix} stays on its private trial; its remaining count resets to 0 (shared budget is not cloned).`;
        }
      }

      // Temporarily assign placeholder trialId when previewing private trial creation so resolution matches apply.
      const previewOverrides = needsPrivateTrial ? { ...nextOverrides, trialId: 999_999 } : nextOverrides;
      const afterFactory = { ...factory, settingsOverrides: previewOverrides };
      const after = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: afterFactory, legacyPaused: change.kind === "reset" && key === "prReviews" ? false : legacyPaused });

      const auth = checkTransitionAuthority({
        caller,
        key,
        prev: before.scalars[key],
        next: after.scalars[key],
        scope,
        effectiveShadowMode: after.scalars.shadowMode,
      });
      if (!auth.allowed) {
        return { ok: false, errors: [{ field: key, code: "terminal_only", message: auth.reason, command: auth.command }] };
      }

      if (key === "machinePool" && change.kind === "set") {
        const poolCheck = await validatePoolForFactories(nextValue as string[], [factory], false, state);
        if (poolCheck.errors.length > 0) return { ok: false, errors: poolCheck.errors };
        warnings.push(...poolCheck.warnings);
      }

      const changed = stableJson(before.scalars[key]) !== stableJson(after.scalars[key]) ||
        (change.kind === "reset" && before.sources[key] === "project") ||
        (change.kind === "set" && before.sources[key] !== "project");
      const overlaps: Array<{ scope: string; result: OverlapResult }> = [];
      const confirmReasons: string[] = [];
      const suggestions: string[] = [];
      if (auth.requiresConfirm) confirmReasons.push(auth.requiresConfirm);
      if (key === "quotaPolicy") {
        const ovBefore = builderReview1Overlap(before);
        const ovAfter = builderReview1Overlap(after);
        if (ovAfter.overlaps && !ovBefore.overlaps) {
          overlaps.push({ scope: factory.prefix, result: ovAfter });
          confirmReasons.push(`${factory.prefix}: ${ovAfter.detail}`);
          if (ovAfter.suggestion) suggestions.push(ovAfter.suggestion);
        }
      }
      const impact: SettingsImpact = {
        affectedProjects: changed ? [factory.prefix] : [],
        unchangedProjects: activeFactories.filter((f) => f.prefix !== factory.prefix || !changed).map((f) => f.prefix),
        displacedChoices,
        warnings,
        overlaps,
        trialChange,
      };
      const pauseKv: "set" | "delete" | undefined = key === "prReviews"
        ? (change.kind === "reset" ? "delete" : (nextValue === false ? "set" : "delete"))
        : undefined;
      const plan = {
        projectPatch: { prefix: factory.prefix, nextOverrides: cleanEmptyOverrides(nextOverrides), pauseKv, needsPrivateTrial },
      };
      if (confirmReasons.length > 0) {
        const token = computeConfirmToken({ revision, scope, change, impact });
        return { ok: true, impact, challenge: { token, reasons: confirmReasons, suggestions: [...new Set(suggestions)] }, plan };
      }
      return { ok: true, impact, plan };
    }

    // Role key
    if (isAgentKey(key)) {
      const role = key;
      if (scope.kind === "defaults") {
        if (change.kind !== "set") {
          return { ok: false, errors: [{ field: role, code: "cannot_reset_default", message: "Defaults cannot be reset to a parent scope." }] };
        }
        const val = change.value as Record<string, unknown>;
        if (!val || typeof val !== "object" || Array.isArray(val)) {
          return { ok: false, errors: [{ field: role, code: "invalid_value", message: `Expected a role object for ${role}.` }] };
        }
        const currentRole = currentSnapshot.resolved.roles[role];
        let nextExec: Exec;
        let nextEntries: ChainEntry[] | null;
        let nextShadowCustom = role === "shadow" ? state.roster.shadowCustomModel : null;

        if ("entries" in val && val.entries !== null && val.entries !== undefined) {
          const applied = applyChainWithRoster(role, currentRole.exec, currentRole.shadowCustomModel, currentRole.explicitEntries, val.entries);
          if (!applied.ok) return { ok: false, errors: [{ field: role, code: "invalid_chain", message: applied.error }] };
          nextExec = applied.exec;
          nextEntries = applied.entries;
          nextShadowCustom = applied.shadowCustomModel;
          displacedChoices.push(...applied.displaced);
        } else {
          const parsedRole = roleValueSchema.safeParse({
            providerId: val.providerId ?? currentRole.exec.providerId,
            model: val.model === undefined ? currentRole.exec.model : val.model,
            reasoningLevel: val.reasoningLevel === undefined ? currentRole.exec.reasoningLevel : val.reasoningLevel,
            entries: null,
            ...(role === "shadow" && val.shadowCustomModel !== undefined ? { shadowCustomModel: val.shadowCustomModel } : {}),
          });
          if (!parsedRole.success) {
            return { ok: false, errors: [{ field: role, code: "invalid_value", message: parsedRole.error.issues[0]?.message ?? "Invalid role settings." }] };
          }
          nextExec = {
            providerId: parsedRole.data.providerId,
            model: parsedRole.data.model,
            reasoningLevel: parsedRole.data.reasoningLevel,
          };
          nextEntries = null;
          if (role === "shadow" && "shadowCustomModel" in val) {
            nextShadowCustom = parsedRole.data.shadowCustomModel ?? null;
          } else if (role === "shadow" && nextExec.providerId !== currentRole.exec.providerId && currentRole.shadowCustomModel !== null) {
            displacedChoices.push(`${currentRole.exec.providerId}/${currentRole.shadowCustomModel} (custom shadow model)`);
            nextShadowCustom = null;
          }
        }

        // Preserve explicit provider/model override on first entry when caller sent both.
        if (typeof val.providerId === "string" && val.providerId.trim() !== "" && val.entries === null) {
          nextExec = {
            providerId: val.providerId.trim(),
            model: val.model === undefined ? (val.providerId.trim() === currentRole.exec.providerId ? currentRole.exec.model : null) : (val.model as string | null),
            reasoningLevel: val.reasoningLevel === undefined ? (val.providerId.trim() === currentRole.exec.providerId ? currentRole.exec.reasoningLevel : null) : (val.reasoningLevel as string | null),
          };
        }

        const catalogCheck = await validateRoleAgainstCatalog(role, nextExec, nextEntries);
        if (catalogCheck.errors.length > 0) return { ok: false, errors: catalogCheck.errors };
        warnings.push(...catalogCheck.warnings);

        const nextRoster: RosterSnapshot = {
          roles: { ...state.roster.roles, [role]: nextExec },
          shadowCustomModel: role === "shadow" ? nextShadowCustom : state.roster.shadowCustomModel,
        };
        const parsedChains = parseProviderChains(state.native.providerChains);
        const nextChains: Partial<Record<AgentKey, ChainEntry[]>> = { ...parsedChains.chains };
        if (nextEntries === null) delete nextChains[role];
        else nextChains[role] = nextEntries;
        const nextProviderChains = serializeProviderChains(nextChains);
        const nextNative = { ...state.native, providerChains: nextProviderChains };

        const affectedProjects: string[] = [];
        const unchangedProjects: string[] = [];
        const overlaps: Array<{ scope: string; result: OverlapResult }> = [];
        const afterDefaults = resolveEffectiveSettings({ native: nextNative, factoryDefaults: state.factoryDefaults, roster: nextRoster });
        if (role === "build" || role === "review1") {
          const ov = builderReview1Overlap(afterDefaults);
          if (ov.overlaps) overlaps.push({ scope: "Defaults", result: ov });
        }
        for (const f of activeFactories) {
          if (f.settingsOverrides?.roles?.[role] !== undefined) {
            unchangedProjects.push(f.prefix);
            continue;
          }
          affectedProjects.push(f.prefix);
          if (role === "build" || role === "review1") {
            const after = resolveEffectiveSettings({ native: nextNative, factoryDefaults: state.factoryDefaults, roster: nextRoster, factory: f, legacyPaused: state.legacyPausedByPrefix[f.prefix] === true });
            const ov = builderReview1Overlap(after);
            if (ov.overlaps) overlaps.push({ scope: f.prefix, result: ov });
          }
        }
        const trialChange = isTrialKey(role)
          ? `Shared trial role ${AGENT_LABELS[role]} changes for ${affectedProjects.length} inheriting project(s).`
          : null;
        const impact: SettingsImpact = { affectedProjects, unchangedProjects, displacedChoices, warnings, overlaps, trialChange };
        const plan = {
          rosterPatch: nextRoster,
          nativePatch: nextProviderChains !== state.native.providerChains ? { providerChains: nextProviderChains } : undefined,
        };
        if (overlaps.length > 0) {
          const token = computeConfirmToken({ revision, scope, change, impact });
          return {
            ok: true,
            impact,
            challenge: {
              token,
              reasons: overlaps.map((o) => `${o.scope}: ${o.result.detail}`),
              suggestions: [...new Set(overlaps.map((o) => o.result.suggestion).filter(Boolean))],
            },
            plan,
          };
        }
        return { ok: true, impact, plan };
      }

      // Project scope role override or reset
      const factory = state.factories.find((f) => f.prefix === scope.prefix)!;
      const legacyPaused = state.legacyPausedByPrefix[factory.prefix] === true;
      const before = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory, legacyPaused });
      const nextOverrides = cloneOverrides(adoptLegacyFactory(factory, legacyPaused, state.factoryDefaults));
      let needsPrivateTrial = false;
      let trialChange: string | null = null;

      if (change.kind === "reset") {
        if (nextOverrides.roles) {
          delete nextOverrides.roles[role];
          if (Object.keys(nextOverrides.roles).length === 0) delete nextOverrides.roles;
        }
        if (isTrialKey(role) && !hasTrialOverride(nextOverrides) && nextOverrides.trialId !== undefined) {
          const prevTrialId = nextOverrides.trialId;
          delete nextOverrides.trialId;
          trialChange = `${factory.prefix} returns to the shared trial (its earlier private trial #${prevTrialId} history stays separate).`;
        }
      } else {
        const val = change.value as Record<string, unknown>;
        if (!val || typeof val !== "object" || Array.isArray(val)) {
          return { ok: false, errors: [{ field: role, code: "invalid_value", message: `Expected a role object for ${role}.` }] };
        }
        const currentRole = before.roles[role];
        let nextExec: Exec;
        let nextEntries: ChainEntry[] | null;
        let nextShadowCustom = role === "shadow" ? currentRole.shadowCustomModel : null;

        if ("entries" in val && val.entries !== null && val.entries !== undefined) {
          const applied = applyChainWithRoster(role, currentRole.exec, currentRole.shadowCustomModel, currentRole.explicitEntries, val.entries);
          if (!applied.ok) return { ok: false, errors: [{ field: role, code: "invalid_chain", message: applied.error }] };
          nextExec = applied.exec;
          nextEntries = applied.entries;
          nextShadowCustom = applied.shadowCustomModel;
          displacedChoices.push(...applied.displaced);
        } else {
          const parsedRole = roleValueSchema.safeParse({
            providerId: val.providerId ?? currentRole.exec.providerId,
            model: val.model === undefined ? currentRole.exec.model : val.model,
            reasoningLevel: val.reasoningLevel === undefined ? currentRole.exec.reasoningLevel : val.reasoningLevel,
            entries: null,
            ...(role === "shadow" && val.shadowCustomModel !== undefined ? { shadowCustomModel: val.shadowCustomModel } : {}),
          });
          if (!parsedRole.success) {
            return { ok: false, errors: [{ field: role, code: "invalid_value", message: parsedRole.error.issues[0]?.message ?? "Invalid role settings." }] };
          }
          nextExec = {
            providerId: parsedRole.data.providerId,
            model: parsedRole.data.model,
            reasoningLevel: parsedRole.data.reasoningLevel,
          };
          nextEntries = null;
          if (role === "shadow" && "shadowCustomModel" in val) {
            nextShadowCustom = parsedRole.data.shadowCustomModel ?? null;
          } else if (role === "shadow" && nextExec.providerId !== currentRole.exec.providerId && currentRole.shadowCustomModel !== null) {
            displacedChoices.push(`${currentRole.exec.providerId}/${currentRole.shadowCustomModel} (custom shadow model)`);
            nextShadowCustom = null;
          }
        }
        const catalogCheck = await validateRoleAgainstCatalog(role, nextExec, nextEntries);
        if (catalogCheck.errors.length > 0) return { ok: false, errors: catalogCheck.errors };
        warnings.push(...catalogCheck.warnings);

        nextOverrides.roles = {
          ...(nextOverrides.roles ?? {}),
          [role]: {
            providerId: nextExec.providerId,
            model: nextExec.model,
            reasoningLevel: nextExec.reasoningLevel,
            entries: nextEntries,
            ...(role === "shadow" ? { shadowCustomModel: nextShadowCustom } : {}),
          },
        };
        if (isTrialKey(role) && nextOverrides.trialId === undefined) {
          needsPrivateTrial = true;
          trialChange = `${factory.prefix} switches from the shared trial to its own private trial (starting with 0 pull requests left; shared budget is not cloned).`;
        }
      }

      const previewOverrides = needsPrivateTrial ? { ...nextOverrides, trialId: 999_999 } : nextOverrides;
      const after = resolveEffectiveSettings({ native: state.native, factoryDefaults: state.factoryDefaults, roster: state.roster, factory: { ...factory, settingsOverrides: previewOverrides }, legacyPaused });
      const overlaps: Array<{ scope: string; result: OverlapResult }> = [];
      if (role === "build" || role === "review1") {
        const ov = builderReview1Overlap(after);
        if (ov.overlaps) overlaps.push({ scope: factory.prefix, result: ov });
      }
      const impact: SettingsImpact = {
        affectedProjects: [factory.prefix],
        unchangedProjects: activeFactories.filter((f) => f.prefix !== factory.prefix).map((f) => f.prefix),
        displacedChoices,
        warnings,
        overlaps,
        trialChange,
      };
      const plan = { projectPatch: { prefix: factory.prefix, nextOverrides: cleanEmptyOverrides(nextOverrides), needsPrivateTrial } };
      if (overlaps.length > 0) {
        const token = computeConfirmToken({ revision, scope, change, impact });
        return {
          ok: true,
          impact,
          challenge: {
            token,
            reasons: overlaps.map((o) => `${o.scope}: ${o.result.detail}`),
            suggestions: [...new Set(overlaps.map((o) => o.result.suggestion).filter(Boolean))],
          },
          plan,
        };
      }
      return { ok: true, impact, plan };
    }

    return { ok: false, errors: [{ field: String(key), code: "unknown_key", message: `Unknown setting "${String(key)}".` }] };
  }

  async function preview(snapshot: SettingsSnapshot, change: SettingsChange, caller: SettingsCaller): Promise<SettingsOutcome> {
    const state = await loadState();
    const fresh = buildSnapshotFromState(snapshot.scope, state);
    if (fresh.revision !== snapshot.revision) {
      return { kind: "conflict", latest: fresh };
    }
    const evaluated = await evaluateChange(snapshot.scope, change, caller, state, fresh.revision);
    if (!evaluated.ok) return { kind: "invalid", errors: evaluated.errors };
    return {
      kind: "preview",
      impact: evaluated.impact,
      ...(evaluated.challenge === undefined ? {} : { challenge: evaluated.challenge }),
    };
  }

  async function apply(
    snapshot: SettingsSnapshot,
    change: SettingsChange,
    caller: SettingsCaller,
    confirm?: string,
  ): Promise<SettingsOutcome> {
    return withWriteLock(async () => {
      const state = await loadState();
      const fresh = buildSnapshotFromState(snapshot.scope, state);
      if (fresh.revision !== snapshot.revision) {
        return { kind: "conflict", latest: fresh };
      }
      const evaluated = await evaluateChange(snapshot.scope, change, caller, state, fresh.revision);
      if (!evaluated.ok) return { kind: "invalid", errors: evaluated.errors };
      if (evaluated.challenge !== undefined && confirm !== evaluated.challenge.token) {
        return { kind: "preview", impact: evaluated.impact, challenge: evaluated.challenge };
      }

      const { plan } = evaluated;

      // Coupled roster + providerChains write with readback verification and rollback.
      if (plan.rosterPatch !== undefined && plan.nativePatch?.providerChains !== undefined) {
        const origRoster = state.roster;
        const origNative = state.native;
        const wroteRoster = await deps.writeRoster(plan.rosterPatch);
        const readbackRoster = await deps.readRoster();
        if (stableJson(readbackRoster) !== stableJson(plan.rosterPatch)) {
          throw new Error("FAILED: roster readback did not match written values (affected fields: agents).");
        }
        try {
          await deps.writeNative(plan.nativePatch);
          const readbackNative = toNativeSnapshot(await deps.readNativeRaw());
          if (readbackNative.providerChains !== plan.nativePatch.providerChains) {
            throw new Error("providerChains readback mismatch");
          }
          cachedRoster = wroteRoster;
          cachedNative = readbackNative;
        } catch (error) {
          // Restore original roster only if current roster still equals what we just wrote.
          const currentRoster = await deps.readRoster().catch(() => null);
          if (currentRoster !== null && stableJson(currentRoster) === stableJson(plan.rosterPatch)) {
            try {
              await deps.writeRoster(origRoster);
              cachedRoster = origRoster;
              cachedNative = origNative;
            } catch (restoreError) {
              throw new Error(`FAILED: providerChains write failed (${String(error)}) and roster rollback failed (${String(restoreError)}); affected fields: agents, providerChains.`);
            }
          } else {
            throw new Error(`FAILED: providerChains write failed (${String(error)}); skipped roster rollback because agents changed concurrently; affected fields: agents, providerChains.`);
          }
          throw new Error(`FAILED: providerChains write failed (${String(error)}); roster was restored; affected fields: providerChains.`);
        }
      } else {
        if (plan.rosterPatch !== undefined) {
          cachedRoster = await deps.writeRoster(plan.rosterPatch);
        }
        if (plan.nativePatch !== undefined) {
          cachedNative = toNativeSnapshot(await deps.writeNative(plan.nativePatch));
        }
      }

      if (plan.factoryDefaultsPatch !== undefined) {
        const nextDefaults = factoryDefaultsSchema.parse({ ...state.factoryDefaults, ...plan.factoryDefaultsPatch });
        await deps.writeKv(FACTORY_DEFAULTS_KV, nextDefaults);
        cachedFactoryDefaults = nextDefaults;
      }

      if (plan.projectPatch !== undefined) {
        const patch = plan.projectPatch;
        if (patch.needsPrivateTrial && patch.nextOverrides.trialId === undefined) {
          if (!deps.createTrial) throw new Error("Private trial storage is unavailable.");
          patch.nextOverrides.trialId = await deps.createTrial();
        }
        if (patch.pauseKv === "set") {
          await deps.writeKv(`${PR_WATCH_PAUSED_PREFIX}${patch.prefix}`, true);
          cachedLegacyPaused.set(patch.prefix, true);
        } else if (patch.pauseKv === "delete") {
          await deps.deleteKv(`${PR_WATCH_PAUSED_PREFIX}${patch.prefix}`);
          cachedLegacyPaused.set(patch.prefix, false);
        }
        const updated = await deps.mutateFactory(patch.prefix, (current) => {
          current.settingsOverrides = patch.nextOverrides;
          const resolved = resolveEffectiveSettings({
            native: cachedNative ?? state.native,
            factoryDefaults: cachedFactoryDefaults,
            roster: cachedRoster ?? state.roster,
            factory: current,
            legacyPaused: cachedLegacyPaused.get(current.prefix) === true,
          });
          syncFactoryRecordFields(current, resolved.scalars);
          return current;
        });
        indexFactorySync(updated);
      }

      // Sync inheritors synchronously so contributeInstructions sees new defaults before BOARD_CHANGED.
      const latestFactories = await deps.listFactories();
      if (snapshot.scope.kind === "defaults") {
        const syncPrefixes: string[] = [];
        for (const f of latestFactories) {
          const resolved = resolveEffectiveSettings({
            native: cachedNative ?? state.native,
            factoryDefaults: cachedFactoryDefaults,
            roster: cachedRoster ?? state.roster,
            factory: f,
            legacyPaused: cachedLegacyPaused.get(f.prefix) === true,
          });
          cachedEffective.set(f.prefix, resolved);
          if (plan.factoryDefaultsPatch !== undefined) {
            const needsSync = FACTORY_OWNED_DEFAULT_KEYS.some((k) => f[k] !== resolved.scalars[k]);
            if (needsSync) {
              await deps.mutateFactory(f.prefix, (current) => {
                syncFactoryRecordFields(current, resolved.scalars);
              });
            }
          }
          syncPrefixes.push(f.prefix);
        }
        deps.onFactoriesChanged(syncPrefixes, change.kind === "preset" ? "preset" : change.key);
      } else {
        refreshCacheSync(latestFactories);
        deps.onFactoriesChanged([snapshot.scope.prefix], change.kind === "preset" ? "preset" : change.key);
      }

      const nextState = await loadState();
      return {
        kind: "ok",
        snapshot: buildSnapshotFromState(snapshot.scope, nextState),
        impact: evaluated.impact,
      };
    });
  }

  /** Atomically claim one remaining shadow PR slot on its owner (shared native setting or project private override). */
  async function claimShadowSlot(prefix: string): Promise<{ claimed: boolean; trialId: number; scope: "shared" | "private"; remaining: number }> {
    return withWriteLock(async () => {
      const factory = await deps.findFactory(prefix);
      const eff = await effectiveFor(factory);
      if (eff.scalars.shadowPrs <= 0) {
        return { claimed: false, trialId: eff.trial.trialId, scope: eff.trial.scope, remaining: 0 };
      }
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
      const nextCount = Math.max(0, (await loadNative()).shadowPrs - 1);
      cachedNative = toNativeSnapshot(await deps.writeNative({ shadowPrs: nextCount }));
      refreshCacheSync(await deps.listFactories());
      return { claimed: true, trialId: 0, scope: "shared", remaining: nextCount };
    });
  }

  /** Refund one previously claimed shadow PR slot to the exact trial scope that owned it. */
  async function refundShadowSlot(prefix: string, trialId: number): Promise<void> {
    await withWriteLock(async () => {
      if (trialId > 0) {
        await deps.mutateFactory(prefix, (current) => {
          if (current.settingsOverrides?.trialId !== trialId) return;
          const ov = cloneOverrides(current.settingsOverrides);
          const cur = ov.values?.shadowPrs ?? 0;
          ov.values = { ...(ov.values ?? {}), shadowPrs: Math.min(50, cur + 1) };
          current.settingsOverrides = ov;
        });
        indexFactorySync(await deps.findFactory(prefix));
        return;
      }
      const cur = (await loadNative()).shadowPrs;
      cachedNative = toNativeSnapshot(await deps.writeNative({ shadowPrs: Math.min(50, cur + 1) }));
      refreshCacheSync(await deps.listFactories());
    });
  }

  return {
    read,
    preview,
    apply,
    effectiveFor,
    effectiveForSync,
    effectiveDefaults,
    initializeExistingFactories,
    handleNativeSettingsChange,
    indexFactorySync,
    removeFactorySync,
    claimShadowSlot,
    refundShadowSlot,
  };
}
