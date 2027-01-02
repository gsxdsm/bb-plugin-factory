export const LEAD_AGENT_GROUPS = ["needs_you", "working", "failed", "finished"] as const;
export type LeadAgentGroup = (typeof LEAD_AGENT_GROUPS)[number];

export const FINISHED_AGENTS_LIMIT = 50;

const GROUP_RANK: Record<LeadAgentGroup, number> = {
  needs_you: 0,
  working: 1,
  failed: 2,
  finished: 3,
};

export type LeadAgentRow = {
  threadId: string;
  role: string;
  taskKey: string | null;
  machineName: string | null;
  group: LeadAgentGroup;
  since: number | null;
};

/** Whether a factory agent role belongs in the Lead's Agents bar (excludes Leads and parentless helpers). */
export function isBarAgentRole(role: string, parentlessRoles: ReadonlySet<string>): boolean {
  return role !== "lead" && !parentlessRoles.has(role);
}

/** Normalize a millisecond timestamp, treating 0, non-finite, and non-numeric values as missing. */
export function normalizeTimestampMs(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Group an unarchived non-Lead factory agent for the Lead's Agents bar.
 * First match wins:
 * 1. pending interaction -> needs_you
 * 2. error -> finished (if replaced or its task is Done/Canceled), else failed
 * 3. idle -> finished
 * 4. anything else -> working
 */
export function classifyLeadAgentGroup(input: {
  hasPendingInteraction: boolean;
  status: string;
  replaced: boolean;
  taskDoneOrCanceled: boolean;
}): LeadAgentGroup {
  if (input.hasPendingInteraction) return "needs_you";
  if (input.status === "error") {
    return input.replaced || input.taskDoneOrCanceled ? "finished" : "failed";
  }
  if (input.status === "idle") return "finished";
  return "working";
}

function compareSince(a: number | null, b: number | null, direction: "asc" | "desc"): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return direction === "asc" ? a - b : b - a;
}

/**
 * Sort bar rows by group (needs_you, working, failed, finished).
 * Within needs_you: longest wait first (oldest `since` first).
 * Within working, failed, and finished: newest `since` first.
 * Missing `since` sorts last within its group.
 * Finished rows are capped at `finishedLimit`, with the remainder counted in `olderFinished`.
 */
export function sortAndLimitLeadAgents(
  rows: readonly LeadAgentRow[],
  finishedLimit: number = FINISHED_AGENTS_LIMIT,
): { agents: LeadAgentRow[]; olderFinished: number } {
  const sorted = [...rows].sort((a, b) => {
    const groupDiff = GROUP_RANK[a.group] - GROUP_RANK[b.group];
    if (groupDiff !== 0) return groupDiff;
    const direction = a.group === "needs_you" ? "asc" : "desc";
    const timeDiff = compareSince(a.since, b.since, direction);
    if (timeDiff !== 0) return timeDiff;
    return a.threadId.localeCompare(b.threadId);
  });

  const limit = Math.max(0, Math.floor(finishedLimit));
  const agents: LeadAgentRow[] = [];
  let finishedKept = 0;
  let olderFinished = 0;
  for (const row of sorted) {
    if (row.group === "finished") {
      if (finishedKept < limit) {
        agents.push(row);
        finishedKept += 1;
      } else {
        olderFinished += 1;
      }
    } else {
      agents.push(row);
    }
  }
  return { agents, olderFinished };
}
