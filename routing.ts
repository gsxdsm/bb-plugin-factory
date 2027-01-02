import { z } from "zod";
import { AGENT_KEYS, type AgentKey } from "./roster";
import { normalizeLegacyWindows, quotaPolicyAllowsWindows, type NormalizedQuotaWindow } from "./quota";

export type ChainEntry = {
  provider: string;
  model?: string;
  reasoningLevel?: string;
  quotaSource?: string;
};

export type ParsedChains = {
  chains: Partial<Record<AgentKey, ChainEntry[]>>;
  warnings: string[];
};

const chainEntryStringSchema = z.string().trim().min(1).max(100);

const chainEntryObjectSchema = z.object({
  provider: z.string().trim().min(1).max(100),
  model: z.string().trim().min(1).max(200),
  reasoningLevel: z.string().trim().min(1).max(100).optional(),
  quotaSource: z.string().trim().min(1).max(100).optional(),
}).strict();

export const chainEntrySchema = z.union([chainEntryStringSchema, chainEntryObjectSchema]);

export function chainEntryId(provider: string, model?: string): string {
  return model ? `${provider}\0${model}` : provider;
}

export function normalizeChainEntry(raw: string | z.infer<typeof chainEntryObjectSchema>): ChainEntry {
  if (typeof raw === "string") return { provider: raw };
  return {
    provider: raw.provider,
    model: raw.model,
    ...(raw.reasoningLevel === undefined ? {} : { reasoningLevel: raw.reasoningLevel }),
    ...(raw.quotaSource === undefined ? {} : { quotaSource: raw.quotaSource }),
  };
}

function entryKey(entry: ChainEntry): string {
  return JSON.stringify([entry.provider, entry.model ?? null, entry.reasoningLevel ?? null, entry.quotaSource ?? null]);
}

export function dedupeChainEntries(entries: ChainEntry[]): ChainEntry[] {
  const seen = new Set<string>();
  const out: ChainEntry[] = [];
  for (const entry of entries) {
    const key = entryKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

export function validateChainEntries(raw: unknown): { ok: true; entries: ChainEntry[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 8) {
    return { ok: false, error: "expected an array of 1 to 8 entries" };
  }
  const entries: ChainEntry[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item === "string") {
      const parsed = chainEntryStringSchema.safeParse(item);
      if (!parsed.success) return { ok: false, error: formatIssue(String(i), parsed.error) };
      entries.push(normalizeChainEntry(parsed.data));
    } else if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const parsed = chainEntryObjectSchema.safeParse(item);
      if (!parsed.success) return { ok: false, error: formatIssue(String(i), parsed.error) };
      entries.push(normalizeChainEntry(parsed.data));
    } else {
      return { ok: false, error: `at [${i}]: expected a provider ID string or {provider, model, reasoningLevel?, quotaSource?} object` };
    }
  }
  return { ok: true, entries: dedupeChainEntries(entries) };
}

export function defaultChain(role: AgentKey, roster: string): ChainEntry[] {
  const defaults = ["build", "qa"].includes(role) ? ["codex", "claude-code", "acp-cursor"]
    : ["lead", "plan", "review1", "review2"].includes(role) ? ["claude-code", "codex", "acp-cursor"]
    : [roster];
  return dedupeChainEntries(defaults.map(provider => ({ provider })));
}

function formatIssue(prefix: string, error: z.ZodError): string {
  const issue = error.issues[0];
  const where = issue?.path.length ? `${prefix}.${issue.path.join(".")}` : prefix;
  return `at [${where}]: ${issue?.message ?? "invalid value"}`;
}

export function parseProviderChains(json: string): ParsedChains {
  const trimmed = (json || "").trim();
  if (!trimmed) return { chains: {}, warnings: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch (error) {
    return { chains: {}, warnings: [`Invalid providerChains JSON (${String(error)}); ignoring all role lists and using defaults.`] };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { chains: {}, warnings: ["Invalid providerChains: expected a JSON object mapping role names to lists; using defaults."] };
  }
  const chains: Partial<Record<AgentKey, ChainEntry[]>> = {};
  const warnings: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (!AGENT_KEYS.some(r => r === key)) {
      warnings.push(`Unknown provider chain role "${key}"; ignoring it.`);
      continue;
    }
    const validated = validateChainEntries(value);
    if (!validated.ok) {
      warnings.push(`Invalid provider chain for "${key}" ${validated.error}; using defaults for "${key}".`);
      continue;
    }
    chains[key as AgentKey] = validated.entries;
  }
  return { chains, warnings };
}

export function chainFor(role: AgentKey, json: string, roster: string): ChainEntry[] {
  const { chains } = parseProviderChains(json);
  return chains[role] ?? defaultChain(role, roster);
}

type Window = { usedPercent: number; resetsAt: string | null; label: string };
export function quotaOK(policy: string, windows: readonly Window[] | readonly NormalizedQuotaWindow[], now = Date.now()): boolean {
  if (windows.length === 0) return true;
  if (isNormalizedWindowList(windows)) return quotaPolicyAllowsWindows(policy, windows, now);
  const { valid } = normalizeLegacyWindows(windows, now);
  return quotaPolicyAllowsWindows(policy, valid, now);
}

// Percentages are comparable across plans; raw token budgets are not reported by BB.
export function headroom(windows: readonly Window[] | readonly NormalizedQuotaWindow[], now = Date.now()): number {
  if (windows.length === 0) return -1;
  if (isNormalizedWindowList(windows)) {
    const live = windows.filter(w => w.resetsAtMs === null || w.resetsAtMs > now);
    return live.length ? Math.max(0, 100 - Math.max(...live.map(w => w.usedPercent))) : -1;
  }
  const { valid, incomplete } = normalizeLegacyWindows(windows, now);
  if (valid.some(w => w.usedPercent >= 100)) return 0;
  if (incomplete || valid.length === 0) return -1;
  return Math.max(0, 100 - Math.max(...valid.map(w => w.usedPercent)));
}

function isNormalizedWindowList(
  windows: readonly Window[] | readonly NormalizedQuotaWindow[],
): windows is readonly NormalizedQuotaWindow[] {
  return windows.length > 0 && "resetsAtMs" in windows[0]!;
}
