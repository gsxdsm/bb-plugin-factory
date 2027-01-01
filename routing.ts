import { z } from "zod";
import { AGENT_KEYS, type AgentKey } from "./roster";

const chains = z.record(z.string(), z.array(z.string().trim().min(1)).min(1).max(8));

export function chainFor(role: AgentKey, json: string, roster: string): string[] {
  const overrides = chains.parse(JSON.parse(json || "{}"));
  for (const key of Object.keys(overrides)) {
    if (!AGENT_KEYS.some(r => r === key)) throw new Error("Unknown provider chain role: " + key);
  }
  const defaults = ["build", "qa"].includes(role) ? ["codex", "claude-code", "acp-cursor"]
    : ["lead", "plan", "review1", "review2"].includes(role) ? ["claude-code", "codex", "acp-cursor"]
    : [roster];
  return [...new Set(overrides[role] ?? defaults)];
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
