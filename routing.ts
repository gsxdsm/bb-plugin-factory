import { z } from "zod";
import { AGENT_KEYS, type AgentKey } from "./roster";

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

const chainEntryObjectSchema = z.object({
  provider: z.string().trim().min(1).max(100),
  model: z.string().trim().min(1).max(200),
  reasoningLevel: z.string().trim().min(1).max(100).optional(),
  quotaSource: z.string().trim().min(1).max(100).optional(),
}).strict();

const chainEntrySchema = z.union([
  z.string().trim().min(1).max(100),
  chainEntryObjectSchema,
]);

const chainListSchema = z.array(chainEntrySchema).min(1).max(8);

function normalizeEntry(raw: z.infer<typeof chainEntrySchema>): ChainEntry {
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

function dedupeEntries(entries: ChainEntry[]): ChainEntry[] {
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

export function defaultChain(role: AgentKey, roster: string): ChainEntry[] {
  const defaults = ["build", "qa"].includes(role) ? ["codex", "claude-code", "acp-cursor"]
    : ["lead", "plan", "review1", "review2"].includes(role) ? ["claude-code", "codex", "acp-cursor"]
    : [roster];
  return dedupeEntries(defaults.map(provider => ({ provider })));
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
    const parsed = chainListSchema.safeParse(value);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.length ? ` at [${issue.path.join(".")}]` : "";
      warnings.push(`Invalid provider chain for "${key}"${where}: ${issue?.message ?? "invalid value"}; using defaults for "${key}".`);
      continue;
    }
    chains[key as AgentKey] = dedupeEntries(parsed.data.map(normalizeEntry));
  }
  return { chains, warnings };
}

export function chainFor(role: AgentKey, json: string, roster: string): ChainEntry[] {
  const { chains } = parseProviderChains(json);
  return chains[role] ?? defaultChain(role, roster);
}

type Window = { usedPercent: number; resetsAt: string | null; label: string };
export function quotaOK(policy: string, windows: Window[], now = Date.now()): boolean {
  const [floor, pace] = policy === "balanced" ? [20, 1.2] : policy === "save_quota" ? [30, 1.05]
    : policy === "critical_ops" ? [5, 1.5] : [0, Infinity];
  return windows.every(w => {
    const remaining = Date.parse(w.resetsAt ?? "") - now;
    if (remaining <= 0) return true;
    if (w.usedPercent >= 100 || 100 - w.usedPercent < floor) return false;
    // BB does not expose the start of arbitrary windows. Don't guess their pace.
    const hours = /\b5\s*h(?:ours?)?\b/i.test(w.label) ? 5 : /\b(weekly|week|7\s*d(?:ays?)?)\b/i.test(w.label) ? 168 : 0;
    if (!hours || !Number.isFinite(remaining) || remaining > hours * 3600000) return true;
    return w.usedPercent / 100 <= pace * Math.max(0.1, 1 - remaining / (hours * 3600000));
  });
}

// Percentages are comparable across plans; raw token budgets are not reported by BB.
export function headroom(windows: Window[], now = Date.now()): number {
  const live = windows.filter(w => !(Date.parse(w.resetsAt ?? "") <= now));
  return live.length ? 100 - Math.max(...live.map(w => w.usedPercent)) : -1;
}
