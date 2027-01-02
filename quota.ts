// Pure quota normalization, freshness, shared-account pooling, and model-scope projection.
// No SDK calls, no I/O, no ambient clock, and no raw account identifiers, messages, labels or
// plan names in returned readings or diagnostics.

// Maximum time a shared background usageLimits read may run before aborting.
// Live readings take 2-4.5 s normally and spike higher under load; 15 s lets slow answers
// finish while ensuring abandoned reads never run without a limit.
export const QUOTA_USAGE_TIMEOUT_MS = 15_000;
// Maximum time a real start waits for an in-flight usageLimits read before falling back
// to a recent good reading (or unknown). Keeps starts near the previous 5 s wait.
export const QUOTA_START_WAIT_MS = 5_000;
export const QUOTA_CATALOG_TIMEOUT_MS = 2_000;
// Maximum age for a reading to be considered fresh (current).
export const QUOTA_MAX_AGE_MS = 30_000;
// Maximum age for reusing a last-good reading when a fresh read is slow, running, or failed.
// Capped at 10 minutes: long enough to bridge transient slowness across clustered agent starts,
// short enough to bound drift on 5-hour and weekly windows. Exhausted readings are never reused
// past their reset time, and recorded quota refusals veto older readings.
export const QUOTA_RECENT_MAX_AGE_MS = 10 * 60_000;

export type QuotaFreshness = "fresh" | "stale" | "unavailable";

export type QuotaReasonCode =
  | "ok"
  | "incomplete"
  | "exhausted"
  | "shared_exhausted"
  | "shared_incomplete"
  | "missing_usage"
  | "missing_provider"
  | "usage_error"
  | "usage_timeout"
  | "usage_failed"
  | "unsupported_usage"
  | "quota_refused"
  | "empty_windows"
  | "no_live_windows"
  | "stale_observation"
  | "future_observation"
  | "invalid_observation"
  | "not_installed"
  | "unauthenticated"
  | "expired"
  | "malformed_provider_entry";

export type QuotaWindowScope =
  | { readonly kind: "global" }
  | { readonly kind: "model"; readonly value: string };

export type NormalizedQuotaWindow = {
  readonly usedPercent: number;
  readonly resetsAtMs: number | null;
  readonly durationHours: number | null;
  readonly scope: QuotaWindowScope;
};

export type CatalogPair = {
  readonly id: string;
  readonly model: string;
};

export type CatalogProjectionEntry =
  | { readonly status: "ok"; readonly pairs: readonly CatalogPair[] }
  | { readonly status: "unavailable" };

export type HostUsageObservation = {
  readonly hostId: string;
  readonly startedAtMs: number | null;
  readonly status: "ok" | "timeout" | "error" | "missing";
  readonly usage?: unknown;
};

export type QuotaCandidateInput = {
  readonly hostId: string;
  readonly providerId: string;
  readonly model: string | null;
  readonly reasoningLevel?: string | null;
};

export type QuotaPool = {
  readonly id: number;
  readonly providerId: string;
  readonly shared: boolean;
  readonly hostIds: readonly string[];
};

export type QuotaReading = {
  readonly index: number;
  readonly hostId: string;
  readonly providerId: string;
  readonly model: string | null;
  readonly reasoningLevel: string | null;
  readonly observedAtMs: number | null;
  readonly freshness: QuotaFreshness;
  readonly reasons: readonly QuotaReasonCode[];
  readonly pool: QuotaPool;
  readonly state: "known" | "unknown";
  readonly remainingPercent: number | null;
  readonly hasIncompleteWindow: boolean;
  readonly windows: readonly NormalizedQuotaWindow[];
};

export type QuotaBatchInput = {
  readonly observations: readonly HostUsageObservation[];
  readonly candidates: readonly QuotaCandidateInput[];
  readonly catalogs: ReadonlyMap<string, CatalogProjectionEntry>;
  readonly nowMs: number;
  readonly maxAgeMs?: number;
};

export type QuotaBatchResult = {
  readonly nowMs: number;
  readonly maxAgeMs: number;
  readonly pools: readonly QuotaPool[];
  readonly readings: readonly QuotaReading[];
};

export function catalogKey(hostId: string, providerId: string): string {
  return JSON.stringify([hostId, providerId]);
}

export type ClaudeFamily = "opus" | "sonnet" | "haiku" | "fable";
type AntigravityGroup = "gemini" | "claude_gpt";

const CLAUDE_FAMILIES: readonly ClaudeFamily[] = ["opus", "sonnet", "haiku", "fable"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TZ_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-](\d{2}):(\d{2}))$/i;
const FIVE_HOUR_RE = /\b5\s*h(?:ours?)?\b/i;
const WEEKLY_RE = /\b(weekly|week|7\s*d(?:ays?)?)\b/i;
const FAMILY_VERSION_RE = /^(opus|sonnet|haiku|fable)(?:[\s._-]v?\d+(?:[\s._-]\d+)*)?$/;
const ANTIGRAVITY_GEMINI_LABEL_RE = /^gemini models\s*:/i;
const ANTIGRAVITY_CLAUDE_GPT_LABEL_RE = /^claude and gpt models\s*:/i;

/** Strictly parse a timezone-qualified ISO 8601 instant, rejecting calendar rollovers. */
export function parseResetMs(value: unknown): { ok: true; ms: number | null } | { ok: false } {
  if (value === null) return { ok: true, ms: null };
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  const match = TZ_ISO_RE.exec(trimmed);
  if (!match) return { ok: false };
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const tz = match[8];
  const tzHour = match[9] === undefined ? 0 : Number(match[9]);
  const tzMinute = match[10] === undefined ? 0 : Number(match[10]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return { ok: false };
  }
  if (tz.toUpperCase() !== "Z" && (tzHour > 23 || tzMinute > 59)) {
    return { ok: false };
  }
  // Verify calendar date didn't roll over (e.g. Feb 30 -> Mar 2).
  const utcCheck = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day ||
    utcCheck.getUTCHours() !== hour ||
    utcCheck.getUTCMinutes() !== minute ||
    utcCheck.getUTCSeconds() !== second
  ) {
    return { ok: false };
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? { ok: true, ms } : { ok: false };
}

export function isValidUsedPercent(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

/** Match existing routing.ts label recognition without guessing arbitrary windows. */
export function parseWindowDurationHours(label: unknown): number | null {
  if (typeof label !== "string") return null;
  if (FIVE_HOUR_RE.test(label)) return 5;
  if (WEEKLY_RE.test(label)) return 168;
  return null;
}

/** Validate and normalize accountEmail for request-local shared-account grouping. */
function normalizeAccountEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254 || !EMAIL_RE.test(trimmed)) return null;
  return trimmed;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Extract bounded-token Claude family evidence from a recognized Claude ID or display name.
 * Returns null if no recognized family applies, or "ambiguous" if multiple families appear.
 */
function extractClaudeFamily(raw: string): ClaudeFamily | "ambiguous" | null {
  const norm = raw.trim().toLowerCase();
  if (!norm) return null;
  const tokens = norm.split(/[^a-z0-9]+/).filter(Boolean);
  const found = new Set<ClaudeFamily>();
  for (const token of tokens) {
    if ((CLAUDE_FAMILIES as readonly string[]).includes(token)) {
      found.add(token as ClaudeFamily);
    }
  }
  if (found.size > 1) return "ambiguous";
  if (found.size === 0) return null;
  const family = [...found][0]!;
  if (tokens.includes("claude")) return family;
  if (FAMILY_VERSION_RE.test(norm)) return family;
  return null;
}

function legacyClaudeLabelFamily(label: unknown): ClaudeFamily | null {
  if (typeof label !== "string") return null;
  const norm = label.trim().toLowerCase();
  if (norm === "weekly opus limit") return "opus";
  if (norm === "weekly sonnet limit") return "sonnet";
  return null;
}

/**
 * Extract Antigravity quota group evidence from a model ID or group name.
 * Returns null if no recognized group applies, or "ambiguous" if both groups appear.
 */
function extractAntigravityGroup(raw: string): AntigravityGroup | "ambiguous" | null {
  const norm = raw.trim().toLowerCase();
  if (!norm) return null;
  const tokens = norm.split(/[^a-z0-9]+/).filter(Boolean);
  const hasGemini = tokens.includes("gemini");
  const hasClaudeOrGpt = tokens.includes("claude") || tokens.includes("gpt") || extractClaudeFamily(norm) !== null;
  if (hasGemini && hasClaudeOrGpt) return "ambiguous";
  if (hasGemini) return "gemini";
  if (hasClaudeOrGpt) return "claude_gpt";
  return null;
}

function antigravityLabelGroup(label: unknown): AntigravityGroup | null {
  if (typeof label !== "string") return null;
  const norm = label.trim();
  if (ANTIGRAVITY_GEMINI_LABEL_RE.test(norm)) return "gemini";
  if (ANTIGRAVITY_CLAUDE_GPT_LABEL_RE.test(norm)) return "claude_gpt";
  return null;
}

function parseWindowScope(providerId: string, win: Record<string, unknown>): QuotaWindowScope {
  const hasModelProp = Object.prototype.hasOwnProperty.call(win, "model") && win.model !== undefined && win.model !== null;
  const legacyFamily = providerId === "claude-code" ? legacyClaudeLabelFamily(win.label) : null;
  const agLabelGroup = providerId === "acp-antigravity" ? antigravityLabelGroup(win.label) : null;
  if (providerId === "acp-antigravity" && agLabelGroup === null) return { kind: "global" };
  if (hasModelProp) {
    if (typeof win.model !== "string") return { kind: "global" };
    const normModel = win.model.trim().toLowerCase();
    if (!normModel) return { kind: "global" };
    if (legacyFamily !== null) {
      const modelFamily = extractClaudeFamily(normModel);
      if (modelFamily === "ambiguous" || (modelFamily !== null && modelFamily !== legacyFamily)) {
        return { kind: "global" };
      }
    }
    if (agLabelGroup !== null) {
      if (extractAntigravityGroup(normModel) !== agLabelGroup) {
        return { kind: "global" };
      }
    }
    return { kind: "model", value: normModel };
  }
  if (legacyFamily !== null) return { kind: "model", value: legacyFamily };
  if (agLabelGroup !== null) return { kind: "model", value: agLabelGroup === "gemini" ? "gemini" : "claude and gpt" };
  return { kind: "global" };
}

/** Deduplicate only identical normalized (id, model) pairs within a catalog. */
export function normalizeCatalogPairs(pairs: readonly CatalogPair[]): CatalogPair[] {
  const seen = new Set<string>();
  const out: CatalogPair[] = [];
  for (const pair of pairs) {
    const id = pair.id.trim().toLowerCase();
    const model = pair.model.trim().toLowerCase();
    if (!id || !model) continue;
    const key = JSON.stringify([id, model]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id, model });
  }
  return out;
}

type CatalogLookup = {
  matches: CatalogPair[];
  uniqueId: string | null;
};

function lookupInCatalog(queryNorm: string, entry: CatalogProjectionEntry | undefined): CatalogLookup | null {
  if (!entry || entry.status !== "ok") return null;
  const pairs = normalizeCatalogPairs(entry.pairs);
  const matches = pairs.filter(pair => pair.id === queryNorm || pair.model === queryNorm);
  return {
    matches,
    uniqueId: matches.length === 1 ? matches[0]!.id : null,
  };
}

function collectGroups<T extends string>(
  queryNorm: string,
  lookups: readonly (CatalogLookup | null)[],
  extract: (raw: string) => T | "ambiguous" | null,
): { groups: Set<T>; ambiguous: boolean } {
  const groups = new Set<T>();
  let ambiguous = false;
  const direct = extract(queryNorm);
  if (direct === "ambiguous") ambiguous = true;
  else if (direct !== null) groups.add(direct);
  for (const lookup of lookups) {
    if (!lookup) continue;
    for (const pair of lookup.matches) {
      for (const field of [pair.id, pair.model]) {
        const group = extract(field);
        if (group === "ambiguous") ambiguous = true;
        else if (group !== null) groups.add(group);
      }
    }
  }
  if (groups.size > 1) ambiguous = true;
  return { groups, ambiguous };
}

/**
 * Determine whether a window's scope may apply to the candidate's target model.
 * Conservative: returns true (retain constraint) unless the scope is provably disjoint.
 */
function scopeAppliesToTarget(
  providerId: string,
  scope: QuotaWindowScope,
  targetModel: string | null,
  reportingCatalog: CatalogProjectionEntry | undefined,
  candidateCatalog: CatalogProjectionEntry | undefined,
  sameHost: boolean,
): boolean {
  if (scope.kind === "global") return true;
  if (targetModel === null) return true;
  const normTarget = targetModel.trim().toLowerCase();
  if (!normTarget) return true;
  const normScope = scope.value;
  if (normScope === normTarget) return true;

  const extractGroup = providerId === "acp-antigravity" ? extractAntigravityGroup : extractClaudeFamily;
  const directScopeGroup = extractGroup(normScope);
  const directTargetGroup = extractGroup(normTarget);
  if (directScopeGroup === "ambiguous" || directTargetGroup === "ambiguous") return true;

  const repScope = lookupInCatalog(normScope, reportingCatalog);
  const candScope = sameHost ? repScope : lookupInCatalog(normScope, candidateCatalog);
  const repTarget = lookupInCatalog(normTarget, reportingCatalog);
  const candTarget = sameHost ? repTarget : lookupInCatalog(normTarget, candidateCatalog);

  const scopeGroup = collectGroups<string>(normScope, [repScope, candScope], extractGroup);
  const targetGroup = collectGroups<string>(normTarget, [repTarget, candTarget], extractGroup);

  if (scopeGroup.ambiguous || targetGroup.ambiguous) return true;

  // If any matched catalog pair links scope and target to the same normalized id or model, retain.
  const scopeMatchIds = new Set<string>();
  for (const lookup of [repScope, candScope]) {
    if (!lookup) continue;
    for (const pair of lookup.matches) {
      scopeMatchIds.add(pair.id);
      scopeMatchIds.add(pair.model);
    }
  }
  for (const lookup of [repTarget, candTarget]) {
    if (!lookup) continue;
    for (const pair of lookup.matches) {
      if (scopeMatchIds.has(pair.id) || scopeMatchIds.has(pair.model)) {
        return true;
      }
    }
  }

  const catalogsAgreeOn = (rep: CatalogLookup | null, cand: CatalogLookup | null): boolean =>
    rep !== null && cand !== null && rep.uniqueId !== null && cand.uniqueId !== null && rep.uniqueId === cand.uniqueId;

  // Unambiguous different families/groups exclude unless catalog-derived evidence is missing, non-unique, or conflicting.
  if (scopeGroup.groups.size === 1 && targetGroup.groups.size === 1) {
    const g1 = [...scopeGroup.groups][0]!;
    const g2 = [...targetGroup.groups][0]!;
    if (g1 === g2) return true;
    if (directScopeGroup === null && !catalogsAgreeOn(repScope, candScope)) return true;
    if (directTargetGroup === null && !catalogsAgreeOn(repTarget, candTarget)) return true;
    return false;
  }

  // Use the catalog-ID exclusion rule only when the scope has no recognized family/group.
  if (
    scopeGroup.groups.size === 0 &&
    catalogsAgreeOn(repScope, candScope) &&
    catalogsAgreeOn(repTarget, candTarget) &&
    repScope!.uniqueId !== repTarget!.uniqueId
  ) {
    return false;
  }

  return true;
}

type SourceWindow = {
  window: NormalizedQuotaWindow;
  sourceHostId: string;
};

type SourceIncomplete = {
  scope: QuotaWindowScope;
  sourceHostId: string;
};

type ParsedProviderReport = {
  hostId: string;
  observedAtMs: number;
  freshness: "fresh";
  kind: "ok" | "error" | "missing" | "credential_excluded" | "malformed";
  accountEmail: string | null;
  credentialStatus?: "not_installed" | "unauthenticated" | "expired";
  hasRawWindows: boolean;
  expiredCount: number;
  validWindows: SourceWindow[];
  incompleteWindows: SourceIncomplete[];
};

function parseProviderReport(
  hostId: string,
  observedAtMs: number,
  providerId: string,
  usageObj: unknown,
  nowMs: number,
): ParsedProviderReport {
  const base: ParsedProviderReport = {
    hostId,
    observedAtMs,
    freshness: "fresh",
    kind: "missing",
    accountEmail: null,
    hasRawWindows: false,
    expiredCount: 0,
    validWindows: [],
    incompleteWindows: [],
  };
  if (!isPlainRecord(usageObj)) return { ...base, kind: "malformed" };
  if (!Object.prototype.hasOwnProperty.call(usageObj, providerId) || usageObj[providerId] === undefined) {
    return base;
  }
  const entry = usageObj[providerId];
  if (!isPlainRecord(entry) || typeof entry.status !== "string") {
    return { ...base, kind: "malformed" };
  }
  if (entry.status === "not_installed" || entry.status === "unauthenticated" || entry.status === "expired") {
    return { ...base, kind: "credential_excluded", credentialStatus: entry.status };
  }
  if (entry.status === "error") {
    return {
      ...base,
      kind: "error",
      accountEmail: normalizeAccountEmail(entry.accountEmail),
    };
  }
  if (entry.status !== "ok") {
    return { ...base, kind: "malformed", accountEmail: normalizeAccountEmail(entry.accountEmail) };
  }
  const accountEmail = normalizeAccountEmail(entry.accountEmail);
  if (!Array.isArray(entry.windows)) {
    return { ...base, kind: "malformed", accountEmail };
  }
  const validWindows: SourceWindow[] = [];
  const incompleteWindows: SourceIncomplete[] = [];
  let expiredCount = 0;

  for (const rawWin of entry.windows) {
    if (!isPlainRecord(rawWin)) {
      incompleteWindows.push({ scope: { kind: "global" }, sourceHostId: hostId });
      continue;
    }
    const scope = parseWindowScope(providerId, rawWin);
    const reset = parseResetMs(rawWin.resetsAt);
    if (reset.ok && reset.ms !== null && reset.ms <= nowMs) {
      expiredCount += 1;
      continue;
    }
    const rawUsed = rawWin.usedPercent;
    if (!reset.ok || !isValidUsedPercent(rawUsed)) {
      incompleteWindows.push({ scope, sourceHostId: hostId });
      continue;
    }
    const usedPercent = rawUsed;
    const durationHours = parseWindowDurationHours(rawWin.label);
    validWindows.push({
      sourceHostId: hostId,
      window: {
        usedPercent,
        resetsAtMs: reset.ms,
        durationHours,
        scope,
      },
    });
  }

  return {
    hostId,
    observedAtMs,
    freshness: "fresh",
    kind: "ok",
    accountEmail,
    hasRawWindows: entry.windows.length > 0,
    expiredCount,
    validWindows,
    incompleteWindows,
  };
}

type FreshHostState = {
  hostId: string;
  startedAtMs: number | null;
  freshness: QuotaFreshness;
  unavailableReason: QuotaReasonCode | null;
  usage: unknown;
};

function evaluateHostObservation(obs: HostUsageObservation | undefined, nowMs: number, maxAgeMs: number): FreshHostState {
  if (!obs || obs.status === "missing") {
    return { hostId: obs?.hostId ?? "", startedAtMs: null, freshness: "unavailable", unavailableReason: "missing_usage", usage: undefined };
  }
  if (obs.status === "timeout") {
    return { hostId: obs.hostId, startedAtMs: null, freshness: "unavailable", unavailableReason: "usage_timeout", usage: undefined };
  }
  if (obs.status === "error") {
    return { hostId: obs.hostId, startedAtMs: null, freshness: "unavailable", unavailableReason: "usage_failed", usage: undefined };
  }
  if (obs.startedAtMs === null || !Number.isFinite(obs.startedAtMs) || !Number.isFinite(nowMs)) {
    return { hostId: obs.hostId, startedAtMs: null, freshness: "unavailable", unavailableReason: "invalid_observation", usage: undefined };
  }
  const age = nowMs - obs.startedAtMs;
  if (age < 0) {
    return { hostId: obs.hostId, startedAtMs: null, freshness: "stale", unavailableReason: "future_observation", usage: undefined };
  }
  if (age >= maxAgeMs) {
    return { hostId: obs.hostId, startedAtMs: null, freshness: "stale", unavailableReason: "stale_observation", usage: undefined };
  }
  return { hostId: obs.hostId, startedAtMs: obs.startedAtMs, freshness: "fresh", unavailableReason: null, usage: obs.usage };
}

function windowDedupKey(w: NormalizedQuotaWindow): string {
  return JSON.stringify([w.usedPercent, w.resetsAtMs, w.durationHours, w.scope.kind, w.scope.kind === "model" ? w.scope.value : ""]);
}

function pushUniqueReason(reasons: QuotaReasonCode[], code: QuotaReasonCode): void {
  if (!reasons.includes(code)) reasons.push(code);
}

/**
 * Pure batch normalization API.
 * Validates host observation age, groups fresh reports by exact (providerId, trimmed lowercased
 * accountEmail) within this batch only, evaluates model-scope applicability per reporting host
 * before collapsing identical normalized constraints, and never leaks raw identifiers or messages.
 */
export function normalizeQuotaBatch(input: QuotaBatchInput): QuotaBatchResult {
  const maxAgeMs = input.maxAgeMs ?? QUOTA_MAX_AGE_MS;
  const nowMs = input.nowMs;

  const hostStates = new Map<string, FreshHostState>();
  for (const obs of input.observations) {
    hostStates.set(obs.hostId, evaluateHostObservation(obs, nowMs, maxAgeMs));
  }

  // Gather parsed reports for every (hostId, providerId) appearing in fresh observations or candidates.
  const allProviders = new Set<string>(input.candidates.map(c => c.providerId));
  const reportByHostProvider = new Map<string, ParsedProviderReport>();
  const freshHostIds: string[] = [];
  for (const [hostId, state] of hostStates) {
    if (state.freshness !== "fresh" || state.startedAtMs === null) continue;
    freshHostIds.push(hostId);
    for (const providerId of allProviders) {
      reportByHostProvider.set(
        catalogKey(hostId, providerId),
        parseProviderReport(hostId, state.startedAtMs, providerId, state.usage, nowMs),
      );
    }
  }

  // Build ephemeral request-local pools keyed privately by (providerId, email) or anonymous (hostId, providerId).
  type InternalPool = {
    id: number;
    providerId: string;
    shared: boolean;
    hostSet: Set<string>;
    reports: ParsedProviderReport[];
  };
  const poolByGroupKey = new Map<string, InternalPool>();
  const internalPools: InternalPool[] = [];

  const getOrCreatePool = (groupKey: string, providerId: string, hostId: string, shared: boolean): InternalPool => {
    let pool = poolByGroupKey.get(groupKey);
    if (!pool) {
      pool = { id: internalPools.length, providerId, shared, hostSet: new Set<string>(), reports: [] };
      poolByGroupKey.set(groupKey, pool);
      internalPools.push(pool);
    }
    pool.hostSet.add(hostId);
    return pool;
  };

  // Register every fresh report with a valid email (excluding credential_excluded) into pools.
  const poolByHostProvider = new Map<string, InternalPool>();
  for (const hostId of freshHostIds) {
    for (const providerId of allProviders) {
      const hpKey = catalogKey(hostId, providerId);
      const report = reportByHostProvider.get(hpKey)!;
      if (report.kind === "credential_excluded") continue;
      if (report.accountEmail !== null) {
        const groupKey = `${providerId}\0email\0${report.accountEmail}`;
        const pool = getOrCreatePool(groupKey, providerId, hostId, true);
        pool.reports.push(report);
        poolByHostProvider.set(hpKey, pool);
      } else {
        const groupKey = `${providerId}\0anon\0${hostId}`;
        const pool = getOrCreatePool(groupKey, providerId, hostId, false);
        pool.reports.push(report);
        poolByHostProvider.set(hpKey, pool);
      }
    }
  }

  // Ensure every candidate's (hostId, providerId) has a pool object even if unavailable/stale/excluded.
  for (const candidate of input.candidates) {
    const hpKey = catalogKey(candidate.hostId, candidate.providerId);
    if (!poolByHostProvider.has(hpKey)) {
      const groupKey = `${candidate.providerId}\0anon\0${candidate.hostId}`;
      const pool = getOrCreatePool(groupKey, candidate.providerId, candidate.hostId, false);
      poolByHostProvider.set(hpKey, pool);
    }
  }

  const publicPoolById = new Map<number, QuotaPool>();
  const pools: QuotaPool[] = internalPools.map(p => {
    const pub: QuotaPool = Object.freeze({
      id: p.id,
      providerId: p.providerId,
      shared: p.shared && p.hostSet.size > 1,
      hostIds: Object.freeze([...p.hostSet]),
    });
    publicPoolById.set(p.id, pub);
    return pub;
  });

  const readings: QuotaReading[] = input.candidates.map((candidate, index) => {
    const hostState = hostStates.get(candidate.hostId) ?? evaluateHostObservation(undefined, nowMs, maxAgeMs);
    const hpKey = catalogKey(candidate.hostId, candidate.providerId);
    const internalPool = poolByHostProvider.get(hpKey)!;
    const pool = publicPoolById.get(internalPool.id)!;
    const base = {
      index,
      hostId: candidate.hostId,
      providerId: candidate.providerId,
      model: candidate.model,
      reasoningLevel: candidate.reasoningLevel ?? null,
      pool,
    };

    if (hostState.freshness !== "fresh" || hostState.startedAtMs === null) {
      return {
        ...base,
        observedAtMs: null,
        freshness: hostState.freshness,
        reasons: Object.freeze([hostState.unavailableReason ?? "missing_usage"]),
        state: "unknown",
        remainingPercent: null,
        hasIncompleteWindow: false,
        windows: Object.freeze([]),
      };
    }

    const ownReport = reportByHostProvider.get(hpKey)!;
    const reasons: QuotaReasonCode[] = [];
    if (ownReport.kind === "credential_excluded") {
      return {
        ...base,
        observedAtMs: ownReport.observedAtMs,
        freshness: "fresh",
        reasons: Object.freeze([ownReport.credentialStatus ?? "unauthenticated"]),
        state: "unknown",
        remainingPercent: null,
        hasIncompleteWindow: false,
        windows: Object.freeze([]),
      };
    }

    if (ownReport.kind === "missing") pushUniqueReason(reasons, "missing_provider");
    else if (ownReport.kind === "error") pushUniqueReason(reasons, "usage_error");
    else if (ownReport.kind === "malformed") pushUniqueReason(reasons, "malformed_provider_entry");

    const candidateCatalog = input.catalogs.get(hpKey);
    const applicableWindows: NormalizedQuotaWindow[] = [];
    const seenWindowKeys = new Set<string>();
    let ownHasUsableWindow = false;
    let ownHasIncomplete = false;
    let sharedHasExhaustion = false;
    let sharedHasIncomplete = false;
    let hasAnyIncomplete = false;
    let hasOwnExhaustion = false;

    for (const report of internalPool.reports) {
      if (report.kind !== "ok") continue;
      const isOwn = report.hostId === candidate.hostId;
      const reportingCatalog = input.catalogs.get(catalogKey(report.hostId, candidate.providerId));
      const sameHost = report.hostId === candidate.hostId;

      // Evaluate applicability per source window BEFORE collapsing identical normalized constraints.
      for (const sw of report.validWindows) {
        if (!scopeAppliesToTarget(candidate.providerId, sw.window.scope, candidate.model, reportingCatalog, candidateCatalog, sameHost)) {
          continue;
        }
        if (isOwn) ownHasUsableWindow = true;
        if (sw.window.usedPercent >= 100) {
          if (isOwn) hasOwnExhaustion = true;
          else sharedHasExhaustion = true;
        }
        const key = windowDedupKey(sw.window);
        if (!seenWindowKeys.has(key)) {
          seenWindowKeys.add(key);
          applicableWindows.push(sw.window);
        }
      }

      for (const inc of report.incompleteWindows) {
        if (!scopeAppliesToTarget(candidate.providerId, inc.scope, candidate.model, reportingCatalog, candidateCatalog, sameHost)) {
          continue;
        }
        hasAnyIncomplete = true;
        if (isOwn) ownHasIncomplete = true;
        else sharedHasIncomplete = true;
      }
    }

    const ownHasData = ownReport.kind === "ok" && (ownHasUsableWindow || ownHasIncomplete);
    const anyExhaustion = hasOwnExhaustion || sharedHasExhaustion;

    if (anyExhaustion) {
      pushUniqueReason(reasons, hasOwnExhaustion ? "exhausted" : "shared_exhausted");
      if (ownHasIncomplete) pushUniqueReason(reasons, "incomplete");
      else if (sharedHasIncomplete) pushUniqueReason(reasons, "shared_incomplete");
      return {
        ...base,
        observedAtMs: ownReport.observedAtMs,
        freshness: "fresh",
        reasons: Object.freeze(reasons),
        state: "known",
        remainingPercent: 0,
        hasIncompleteWindow: hasAnyIncomplete,
        windows: Object.freeze(applicableWindows),
      };
    }

    if (ownHasIncomplete || (ownHasData && sharedHasIncomplete)) {
      if (ownHasIncomplete) pushUniqueReason(reasons, "incomplete");
      if (sharedHasIncomplete) pushUniqueReason(reasons, "shared_incomplete");
      return {
        ...base,
        observedAtMs: ownReport.observedAtMs,
        freshness: "fresh",
        reasons: Object.freeze(reasons),
        state: "unknown",
        remainingPercent: null,
        hasIncompleteWindow: true,
        windows: Object.freeze(applicableWindows),
      };
    }

    // A host with only error/empty/missing data stays unknown even if associated with a usable peer,
    // while retaining the peer's valid active constraints for quotaOK.
    if (!ownHasData) {
      if (ownReport.kind === "ok") {
        if (ownReport.expiredCount > 0) pushUniqueReason(reasons, "no_live_windows");
        else if (!ownReport.hasRawWindows) pushUniqueReason(reasons, "empty_windows");
        else pushUniqueReason(reasons, "no_live_windows");
      }
      if (sharedHasIncomplete) pushUniqueReason(reasons, "shared_incomplete");
      return {
        ...base,
        observedAtMs: ownReport.observedAtMs,
        freshness: "fresh",
        reasons: Object.freeze(reasons),
        state: "unknown",
        remainingPercent: null,
        hasIncompleteWindow: hasAnyIncomplete,
        windows: Object.freeze(applicableWindows),
      };
    }

    // Complete usable reading (own + any applicable peer windows).
    const maxUsed = Math.max(...applicableWindows.map(w => w.usedPercent));
    const remainingPercent = Math.max(0, 100 - maxUsed);
    pushUniqueReason(reasons, "ok");
    return {
      ...base,
      observedAtMs: ownReport.observedAtMs,
      freshness: "fresh",
      reasons: Object.freeze(reasons),
      state: "known",
      remainingPercent: remainingPercent === 0 ? 0 : remainingPercent,
      hasIncompleteWindow: false,
      windows: Object.freeze(applicableWindows),
    };
  });

  return {
    nowMs,
    maxAgeMs,
    pools: Object.freeze(pools),
    readings: Object.freeze(readings),
  };
}

/** Policy floor and pace check over normalized active constraints. */
export function quotaPolicyAllowsWindows(policy: string, windows: readonly NormalizedQuotaWindow[], nowMs: number): boolean {
  const [floor, pace] = policy === "balanced" ? [20, 1.2]
    : policy === "save_quota" ? [30, 1.05]
    : policy === "critical_ops" ? [5, 1.5]
    : [0, Infinity];
  return windows.every(w => {
    if (w.resetsAtMs !== null) {
      const remaining = w.resetsAtMs - nowMs;
      if (remaining <= 0) return true;
      if (w.usedPercent >= 100 || 100 - w.usedPercent < floor) return false;
      if (w.durationHours === null) return true;
      const durationMs = w.durationHours * 3_600_000;
      if (!Number.isFinite(remaining) || remaining > durationMs) return true;
      return w.usedPercent / 100 <= pace * Math.max(0.1, 1 - remaining / durationMs);
    }
    if (w.usedPercent >= 100 || 100 - w.usedPercent < floor) return false;
    return true;
  });
}

/**
 * Convert legacy raw windows (usedPercent, resetsAt, label) into normalized constraints
 * for callers such as routing.ts's quotaOK and headroom helpers.
 */
export function normalizeLegacyWindows(
  windows: readonly { usedPercent: number; resetsAt: string | null; label: string }[],
  nowMs: number,
): { valid: NormalizedQuotaWindow[]; incomplete: boolean } {
  const valid: NormalizedQuotaWindow[] = [];
  let incomplete = false;
  for (const w of windows) {
    const reset = parseResetMs(w.resetsAt);
    if (reset.ok && reset.ms !== null && reset.ms <= nowMs) continue;
    if (!reset.ok || !isValidUsedPercent(w.usedPercent)) {
      incomplete = true;
      continue;
    }
    valid.push({
      usedPercent: w.usedPercent,
      resetsAtMs: reset.ms,
      durationHours: parseWindowDurationHours(w.label),
      scope: { kind: "global" },
    });
  }
  return { valid, incomplete };
}

const UNSUPPORTED_USAGE_RE =
  /can['’]t show (?:your )?plan['’]?s usage|does(?:n['’]t| not) (?:report|support) (?:plan )?usage|usage (?:is )?not (?:supported|available) (?:for|on|here)|no usage (?:endpoint|reporting)|run \/usage inside/i;
const SIGNED_OUT_USAGE_RE =
  /not (?:signed|logged) in|signed out|logged out|unauthenticated|auth(?:entication)? (?:required|expired|failed)|login required|please log ?in/i;

/**
 * Classify a provider's error message into a redacted reason code without ever exposing raw text.
 */
export function classifyUsageErrorMessage(message: unknown): "unauthenticated" | "unsupported_usage" | "usage_error" {
  if (typeof message !== "string" || !message.trim()) return "usage_error";
  if (SIGNED_OUT_USAGE_RE.test(message)) return "unauthenticated";
  if (UNSUPPORTED_USAGE_RE.test(message)) return "unsupported_usage";
  return "usage_error";
}

/** Compact age label for start logs and messages (e.g. "45s", "2m", "1h"). */
export function formatQuotaAgeShort(ageMs: number | null | undefined): string {
  if (ageMs === null || ageMs === undefined || !Number.isFinite(ageMs) || ageMs < 0) return "unknown age";
  const secs = Math.floor(ageMs / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export type CachedProviderUsage = {
  readonly providerId: string;
  readonly startedAtMs: number;
  readonly completedAtMs: number;
  readonly entry: Record<string, unknown>;
  readonly hasExhaustedWindow: boolean;
  readonly exhaustedResetAtMs: number | null;
};

export type QuotaRefusalRecord = {
  readonly hostId: string | null;
  readonly providerId: string;
  readonly refusedAtMs: number;
  readonly resetsAtMs: number | null;
};

export type ResolvedQuotaReading = QuotaReading & {
  readonly ageMs: number | null;
  readonly reused: boolean;
  readonly checking: boolean;
  readonly liveReason: QuotaReasonCode | null;
  readonly canRetry: boolean;
  readonly refused: boolean;
  readonly expiredExhausted: boolean;
  /** Last good reading (< recentMaxAgeMs, not expired-exhausted, not refused) kept visible on a fresh provider error. */
  readonly lastGood?: {
    readonly observedAtMs: number;
    readonly ageMs: number;
    readonly remainingPercent: number | null;
    readonly windows: readonly NormalizedQuotaWindow[];
  } | null;
};

export type ResolveQuotaBatchInput = {
  readonly liveObservations: readonly HostUsageObservation[];
  readonly checkingHosts?: ReadonlySet<string>;
  readonly cachedByHost?: ReadonlyMap<string, ReadonlyMap<string, CachedProviderUsage>>;
  readonly refusals?: readonly QuotaRefusalRecord[];
  readonly candidates: readonly QuotaCandidateInput[];
  readonly catalogs: ReadonlyMap<string, CatalogProjectionEntry>;
  readonly nowMs: number;
  readonly freshMaxAgeMs?: number;
  readonly recentMaxAgeMs?: number;
};

export type ResolveQuotaBatchResult = {
  readonly nowMs: number;
  readonly freshMaxAgeMs: number;
  readonly recentMaxAgeMs: number;
  readonly pools: readonly QuotaPool[];
  readonly readings: readonly ResolvedQuotaReading[];
};

/**
 * Inspect a raw provider entry and extract its exhausted-window reset metadata if it has at least
 * one valid live window suitable for in-memory caching as a last-good reading.
 */
function inspectGoodProviderEntry(
  rawEntry: unknown,
  nowMs: number,
): { entry: Record<string, unknown>; hasExhaustedWindow: boolean; exhaustedResetAtMs: number | null } | null {
  if (!isPlainRecord(rawEntry) || rawEntry.status !== "ok" || !Array.isArray(rawEntry.windows)) return null;
  let validLiveCount = 0;
  let hasExhaustedWindow = false;
  let exhaustedResetAtMs: number | null = null;
  for (const rawWin of rawEntry.windows) {
    if (!isPlainRecord(rawWin)) continue;
    const reset = parseResetMs(rawWin.resetsAt);
    if (!reset.ok) continue;
    if (reset.ms !== null && reset.ms <= nowMs) continue;
    if (!isValidUsedPercent(rawWin.usedPercent)) continue;
    validLiveCount += 1;
    if (rawWin.usedPercent >= 100) {
      hasExhaustedWindow = true;
      if (reset.ms !== null && (exhaustedResetAtMs === null || reset.ms < exhaustedResetAtMs)) {
        exhaustedResetAtMs = reset.ms;
      }
    }
  }
  if (validLiveCount === 0) return null;
  return { entry: rawEntry, hasExhaustedWindow, exhaustedResetAtMs };
}

/**
 * Update a host's in-memory per-provider good-reading cache from a completed observation.
 * Returns provider IDs whose new good reading superseded earlier refusals.
 */
export function updateCachedProviderEntries(
  cache: Map<string, CachedProviderUsage>,
  obs: HostUsageObservation,
  completedAtMs: number,
  nowMs: number,
): { updatedProviders: string[]; clearedProviders: string[]; observedAtMs: number | null } {
  const updatedProviders: string[] = [];
  const clearedProviders: string[] = [];
  if (obs.status !== "ok" || obs.startedAtMs === null || !Number.isFinite(obs.startedAtMs) || !isPlainRecord(obs.usage)) {
    return { updatedProviders, clearedProviders, observedAtMs: null };
  }
  for (const [providerId, rawEntry] of Object.entries(obs.usage)) {
    if (!isPlainRecord(rawEntry) || typeof rawEntry.status !== "string") continue;
    if (rawEntry.status === "not_installed" || rawEntry.status === "unauthenticated" || rawEntry.status === "expired") {
      if (cache.delete(providerId)) clearedProviders.push(providerId);
      continue;
    }
    if (rawEntry.status === "error") {
      if (classifyUsageErrorMessage(rawEntry.message) === "unauthenticated") {
        if (cache.delete(providerId)) clearedProviders.push(providerId);
      }
      continue;
    }
    if (rawEntry.status !== "ok") continue;
    const good = inspectGoodProviderEntry(rawEntry, nowMs);
    if (!good) continue;
    const existing = cache.get(providerId);
    if (existing && obs.startedAtMs < existing.startedAtMs) continue;
    cache.set(providerId, {
      providerId,
      startedAtMs: obs.startedAtMs,
      completedAtMs,
      entry: good.entry,
      hasExhaustedWindow: good.hasExhaustedWindow,
      exhaustedResetAtMs: good.exhaustedResetAtMs,
    });
    updatedProviders.push(providerId);
  }
  return { updatedProviders, clearedProviders, observedAtMs: obs.startedAtMs };
}

/** True when a refusal is still active and newer than or equal to the candidate reading timestamp. */
export function isQuotaRefusalActive(
  refusal: QuotaRefusalRecord,
  hostId: string,
  providerId: string,
  readingStartedAtMs: number | null,
  nowMs: number,
  recentMaxAgeMs = QUOTA_RECENT_MAX_AGE_MS,
): boolean {
  if (refusal.providerId !== providerId) return false;
  if (refusal.hostId !== null && refusal.hostId !== hostId) return false;
  const stillActive = refusal.resetsAtMs !== null
    ? nowMs < refusal.resetsAtMs
    : (Number.isFinite(refusal.refusedAtMs) && nowMs >= refusal.refusedAtMs && nowMs - refusal.refusedAtMs < recentMaxAgeMs);
  if (!stillActive) return false;
  if (readingStartedAtMs === null) return true;
  return readingStartedAtMs <= refusal.refusedAtMs;
}

/** Drop expired quota refusals from an in-memory map. */
export function pruneQuotaRefusals(
  refusals: Map<string, QuotaRefusalRecord>,
  nowMs: number,
  recentMaxAgeMs = QUOTA_RECENT_MAX_AGE_MS,
): void {
  for (const [key, r] of refusals) {
    const stillActive = r.resetsAtMs !== null
      ? nowMs < r.resetsAtMs
      : (Number.isFinite(r.refusedAtMs) && nowMs >= r.refusedAtMs && nowMs - r.refusedAtMs < recentMaxAgeMs);
    if (!stillActive) refusals.delete(key);
  }
}

function hasActiveRefusalFor(
  refusals: readonly QuotaRefusalRecord[],
  hostId: string,
  providerId: string,
  readingStartedAtMs: number | null,
  nowMs: number,
  recentMaxAgeMs: number,
): boolean {
  return refusals.some((r) => isQuotaRefusalActive(r, hostId, providerId, readingStartedAtMs, nowMs, recentMaxAgeMs));
}

/**
 * Single shared quota-reading rule used by both real agent starts (`route()`) and the settings
 * page preview (`settings_now` / `settings_quota`).
 *
 * - Prefers fresh live readings (< freshMaxAgeMs, default 30 s) and pools shared fresh accounts.
 * - Classifies signed-out and unsupported providers distinctly with canRetry = false.
 * - When a live read is slow, running, failed, or stale, reuses the last good reading for that
 *   provider if it is within recentMaxAgeMs (default 10 min), has not passed an exhausted 0%
 *   window's reset time, and is not vetoed by a newer quota refusal.
 * - Never returns raw account emails, plan names, or error messages.
 */
export function resolveQuotaBatch(input: ResolveQuotaBatchInput): ResolveQuotaBatchResult {
  const freshMaxAgeMs = input.freshMaxAgeMs ?? QUOTA_MAX_AGE_MS;
  const recentMaxAgeMs = input.recentMaxAgeMs ?? QUOTA_RECENT_MAX_AGE_MS;
  const nowMs = input.nowMs;
  const checkingHosts = input.checkingHosts ?? new Set<string>();
  const cachedByHost = input.cachedByHost;
  const refusals = input.refusals ?? [];

  const liveByHost = new Map<string, HostUsageObservation>();
  for (const obs of input.liveObservations) liveByHost.set(obs.hostId, obs);

  // Collect fresh exhausted shared emails so a reused reading never masks a fresh shared exhaustion.
  const freshExhaustedEmails = new Set<string>();
  for (const obs of input.liveObservations) {
    const state = evaluateHostObservation(obs, nowMs, freshMaxAgeMs);
    if (state.freshness !== "fresh" || !isPlainRecord(state.usage)) continue;
    for (const [providerId, rawEntry] of Object.entries(state.usage)) {
      if (!isPlainRecord(rawEntry) || rawEntry.status !== "ok" || !Array.isArray(rawEntry.windows)) continue;
      const email = normalizeAccountEmail(rawEntry.accountEmail);
      if (email === null) continue;
      for (const rawWin of rawEntry.windows) {
        if (!isPlainRecord(rawWin)) continue;
        const reset = parseResetMs(rawWin.resetsAt);
        if (reset.ok && reset.ms !== null && reset.ms <= nowMs) continue;
        if (isValidUsedPercent(rawWin.usedPercent) && rawWin.usedPercent >= 100) {
          freshExhaustedEmails.add(`${providerId}\0${email}`);
          break;
        }
      }
    }
  }

  // Run the standard fresh batch normalization (preserves exact shared-account pooling semantics).
  const freshBatch = normalizeQuotaBatch({
    observations: input.liveObservations,
    candidates: input.candidates,
    catalogs: input.catalogs,
    nowMs,
    maxAgeMs: freshMaxAgeMs,
  });

  const readings: ResolvedQuotaReading[] = input.candidates.map((candidate, index) => {
    const base = freshBatch.readings[index]!;
    const liveObs = liveByHost.get(candidate.hostId);
    const liveState = evaluateHostObservation(liveObs, nowMs, freshMaxAgeMs);
    const isChecking = checkingHosts.has(candidate.hostId);
    const cached = cachedByHost?.get(candidate.hostId)?.get(candidate.providerId) ?? null;

    const tryCachedFallback = (liveReason: QuotaReasonCode, liveRetryable: boolean): ResolvedQuotaReading => {
      if (cached !== null && Number.isFinite(cached.startedAtMs)) {
        const ageMs = nowMs - cached.startedAtMs;
        if (ageMs >= 0 && ageMs < recentMaxAgeMs) {
          if (cached.hasExhaustedWindow && cached.exhaustedResetAtMs !== null && nowMs >= cached.exhaustedResetAtMs) {
            return {
              ...base,
              observedAtMs: cached.startedAtMs,
              freshness: "stale",
              reasons: Object.freeze([liveReason, "no_live_windows"] as QuotaReasonCode[]),
              state: "unknown",
              remainingPercent: null,
              hasIncompleteWindow: false,
              windows: Object.freeze([]),
              ageMs,
              reused: false,
              checking: isChecking,
              liveReason,
              canRetry: isChecking ? false : liveRetryable,
              refused: false,
              expiredExhausted: true,
            };
          }
          if (hasActiveRefusalFor(refusals, candidate.hostId, candidate.providerId, cached.startedAtMs, nowMs, recentMaxAgeMs)) {
            return {
              ...base,
              observedAtMs: cached.startedAtMs,
              freshness: "stale",
              reasons: Object.freeze(["quota_refused", liveReason] as QuotaReasonCode[]),
              state: "unknown",
              remainingPercent: null,
              hasIncompleteWindow: false,
              windows: Object.freeze([]),
              ageMs,
              reused: false,
              checking: isChecking,
              liveReason,
              canRetry: isChecking ? false : liveRetryable,
              refused: true,
              expiredExhausted: false,
            };
          }
          const singleBatch = normalizeQuotaBatch({
            observations: [
              {
                hostId: candidate.hostId,
                startedAtMs: cached.startedAtMs,
                status: "ok",
                usage: { [candidate.providerId]: cached.entry },
              },
            ],
            candidates: [candidate],
            catalogs: input.catalogs,
            nowMs,
            maxAgeMs: recentMaxAgeMs,
          });
          const cachedReading = singleBatch.readings[0]!;
          const cachedEmail = normalizeAccountEmail(cached.entry.accountEmail);
          const sharedVeto = cachedEmail !== null && freshExhaustedEmails.has(`${candidate.providerId}\0${cachedEmail}`);
          const reasons: QuotaReasonCode[] = [...cachedReading.reasons];
          if (sharedVeto) pushUniqueReason(reasons, "shared_exhausted");
          if (!reasons.includes(liveReason)) reasons.push(liveReason);
          return {
            ...cachedReading,
            index,
            pool: base.pool,
            freshness: ageMs < freshMaxAgeMs ? "fresh" : "stale",
            reasons: Object.freeze(reasons),
            state: sharedVeto ? "known" : cachedReading.state,
            remainingPercent: sharedVeto ? 0 : cachedReading.remainingPercent,
            ageMs,
            reused: true,
            checking: isChecking,
            liveReason,
            canRetry: isChecking ? false : liveRetryable,
            refused: false,
            expiredExhausted: false,
          };
        }
      }
      if (liveState.freshness === "fresh") {
        // Preserve peer constraints and shared-account exhaustion vetoes from normalizeQuotaBatch.
        return {
          ...base,
          ageMs: base.observedAtMs !== null ? Math.max(0, nowMs - base.observedAtMs) : Math.max(0, nowMs - (liveState.startedAtMs ?? nowMs)),
          reused: false,
          checking: isChecking,
          liveReason,
          canRetry: isChecking ? false : liveRetryable,
          refused: false,
          expiredExhausted: false,
        };
      }
      return {
        ...base,
        observedAtMs: null,
        freshness: liveState.freshness,
        reasons: Object.freeze([liveReason] as QuotaReasonCode[]),
        state: "unknown",
        remainingPercent: null,
        hasIncompleteWindow: false,
        windows: Object.freeze([]),
        ageMs: null,
        reused: false,
        checking: isChecking,
        liveReason,
        canRetry: isChecking ? false : liveRetryable,
        refused: false,
        expiredExhausted: false,
      };
    };

    // Case 1: Host observation is NOT fresh (checking, timeout, error, missing, stale, future, invalid).
    if (liveState.freshness !== "fresh" || liveState.startedAtMs === null) {
      const liveReason: QuotaReasonCode = liveState.unavailableReason ?? "missing_usage";
      const liveRetryable = liveReason !== "missing_usage" || !isChecking;
      return tryCachedFallback(liveReason, liveRetryable);
    }

    // Case 2: Host observation IS fresh — inspect this provider's raw entry.
    const usageObj = liveState.usage;
    const rawEntry = isPlainRecord(usageObj) && Object.prototype.hasOwnProperty.call(usageObj, candidate.providerId)
      ? usageObj[candidate.providerId]
      : undefined;

    if (isPlainRecord(rawEntry) && typeof rawEntry.status === "string") {
      if (rawEntry.status === "not_installed" || rawEntry.status === "unauthenticated" || rawEntry.status === "expired") {
        return {
          ...base,
          ageMs: Math.max(0, nowMs - liveState.startedAtMs),
          reused: false,
          checking: false,
          liveReason: null,
          canRetry: false,
          refused: false,
          expiredExhausted: false,
        };
      }
      if (rawEntry.status === "error") {
        const cls = classifyUsageErrorMessage(rawEntry.message);
        if (cls === "unauthenticated") {
          return {
            ...base,
            observedAtMs: liveState.startedAtMs,
            freshness: "fresh",
            reasons: Object.freeze(["unauthenticated"] as QuotaReasonCode[]),
            state: "unknown",
            remainingPercent: null,
            hasIncompleteWindow: false,
            windows: Object.freeze([]),
            ageMs: Math.max(0, nowMs - liveState.startedAtMs),
            reused: false,
            checking: false,
            liveReason: "unauthenticated",
            canRetry: false,
            refused: false,
            expiredExhausted: false,
          };
        }
        if (cls === "unsupported_usage") {
          return {
            ...base,
            observedAtMs: liveState.startedAtMs,
            freshness: "fresh",
            reasons: Object.freeze(["unsupported_usage"] as QuotaReasonCode[]),
            state: "unknown",
            remainingPercent: null,
            hasIncompleteWindow: false,
            windows: Object.freeze([]),
            ageMs: Math.max(0, nowMs - liveState.startedAtMs),
            reused: false,
            checking: false,
            liveReason: "unsupported_usage",
            canRetry: false,
            refused: false,
            expiredExhausted: false,
          };
        }
        return (() => {
          // A fresh provider-level error stays unknown for routing (matching both starts and preview)
          // while exposing any valid last-good reading so the Quota UI keeps it visible with its age.
          const fallback = tryCachedFallback("usage_error", true);
          const lastGood = fallback.reused && fallback.observedAtMs !== null && fallback.ageMs !== null
            ? {
                observedAtMs: fallback.observedAtMs,
                ageMs: fallback.ageMs,
                remainingPercent: fallback.remainingPercent,
                windows: fallback.windows,
              }
            : null;
          return {
            ...base,
            ageMs: base.observedAtMs !== null ? Math.max(0, nowMs - base.observedAtMs) : Math.max(0, nowMs - liveState.startedAtMs),
            reused: false,
            checking: false,
            liveReason: "usage_error" as QuotaReasonCode,
            canRetry: true,
            refused: fallback.refused,
            expiredExhausted: fallback.expiredExhausted,
            lastGood,
          };
        })();
      }
      if (rawEntry.status === "ok" && Array.isArray(rawEntry.windows) && rawEntry.windows.length === 0) {
        return {
          ...base,
          ageMs: Math.max(0, nowMs - liveState.startedAtMs),
          reused: false,
          checking: false,
          liveReason: null,
          canRetry: false,
          refused: false,
          expiredExhausted: false,
        };
      }
      // Fresh read started BEFORE a recorded quota refusal cannot override the refusal as having quota.
      if (
        base.state === "known" &&
        base.remainingPercent !== null &&
        base.remainingPercent > 0 &&
        hasActiveRefusalFor(refusals, candidate.hostId, candidate.providerId, liveState.startedAtMs, nowMs, recentMaxAgeMs)
      ) {
        return {
          ...base,
          reasons: Object.freeze(["quota_refused"] as QuotaReasonCode[]),
          state: "unknown",
          remainingPercent: null,
          windows: Object.freeze([]),
          ageMs: Math.max(0, nowMs - liveState.startedAtMs),
          reused: false,
          checking: false,
          liveReason: "quota_refused",
          canRetry: true,
          refused: true,
          expiredExhausted: false,
        };
      }
      if (base.reasons.includes("malformed_provider_entry")) {
        return tryCachedFallback("malformed_provider_entry", true);
      }
    }

    const canRetry = base.reasons.some(
      (r) => r === "no_live_windows" || r === "incomplete" || r === "usage_error" || r === "malformed_provider_entry",
    );
    return {
      ...base,
      ageMs: base.observedAtMs !== null ? Math.max(0, nowMs - base.observedAtMs) : Math.max(0, nowMs - liveState.startedAtMs),
      reused: false,
      checking: false,
      liveReason: null,
      canRetry,
      refused: false,
      expiredExhausted: false,
    };
  });

  return {
    nowMs,
    freshMaxAgeMs,
    recentMaxAgeMs,
    pools: freshBatch.pools,
    readings: Object.freeze(readings),
  };
}
