// The Factory overview's rules: which stop a task is at, who a pull request waits on, what needs the
// person, and when a quota runs out. Pure, so the server and the page read the same facts the same way.
// No SDK calls, no I/O and no ambient clock.

export const OVERVIEW_VIEWS = ["needs", "line", "today", "numbers"] as const;
export type OverviewView = (typeof OVERVIEW_VIEWS)[number];

/** The stops a task passes before it merges. Merged and live are counted from pull requests. */
export const STAGES = ["backlog", "waiting", "building", "review", "qa", "merging"] as const;
export type Stage = (typeof STAGES)[number];

/** One factory with this many tasks at a stop that should keep moving has work piling up there. */
export const PILE_UP = 3;
/** Only these stops pile up: a long backlog is normal, and the Lead caps how many Builders run. */
const PILING_STAGES: readonly Stage[] = ["review", "qa", "merging"];
/** A pull request open for longer than this is shown as old. */
export const OLD_PR_MS = 12 * 60 * 60_000;
/** After Start, the Lead has this long to put an agent on the task before it asks for the person again. */
export const START_WAIT_MS = 2 * 60 * 60_000;
/** Too little of a limit's window has passed to say where its use is heading. */
const FORECAST_MIN_SHARE = 0.02;

// ---------- Pull requests ----------

export type PrFacts = {
  isDraft: boolean;
  /** Required reviewers whose verdict on the latest commit asks for changes. */
  sentBackBy: string[];
  qaFailed: boolean;
  /** Required reviewers with no verdict on the latest commit. */
  waitingReviewers: string[];
  /** Every one of those has already reviewed an earlier commit. */
  recheck: boolean;
  reviewsPaused: boolean;
  scanRunning: boolean;
  /** QA still has to pass before this can merge. */
  qaNeeded: boolean;
  qaWorking: boolean;
  /** QA has recorded a result on this pull request before. */
  qaRanBefore: boolean;
  builderWorking: boolean;
  /** Any reviewer or QA has recorded a result. */
  checkedBefore: boolean;
  needsMac: boolean;
  hold: Hold | null;
  /** Ready for the person: every check passed and the Lead may not merge it. */
  personMerges: boolean;
  /** The person chose Not now on its merge card for this commit. */
  notNow: boolean;
  leadMerges: boolean;
  /** Why the merge is held, when the factory knows. */
  mergeHeld: string | null;
};

export type Hold = {
  reason: string | null;
  /** The person asked to pause it, rather than an agent or the Lead marking it Blocked. */
  paused: boolean;
  at: string | null;
};

export type PrReading = {
  stage: Exclude<Stage, "backlog" | "waiting">;
  who: string;
  what: string;
  /** It can't move until the person acts. */
  you: boolean;
  /** An agent is at work on it now. */
  on: boolean;
  /** It was sent back. */
  bad: boolean;
};

const names = (list: readonly string[]): string => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

/** Where a pull request stands, without its hold. */
function prProgress(facts: PrFacts): PrReading {
  const at = (stage: PrReading["stage"], who: string, what: string, more: Partial<PrReading> = {}): PrReading => ({ stage, who, what, you: false, on: false, bad: false, ...more });
  const sentBackBy = [...facts.sentBackBy, ...(facts.qaFailed ? ["QA"] : [])];
  if (sentBackBy.length > 0) {
    return facts.builderWorking
      ? at("building", "Builder", `fixing what ${names(sentBackBy)} found`, { on: true, bad: true })
      : at("building", "Lead", `${names(sentBackBy)} sent it back, and no Builder is on it yet`, { bad: true });
  }
  if (facts.builderWorking) return at("building", "Builder", facts.checkedBefore ? "making changes" : "still building", { on: true });
  if (facts.needsMac) return at("building", "Lead", "it has to be finished on a Mac");
  if (facts.waitingReviewers.length > 0) {
    if (facts.reviewsPaused) return at("review", "Lead", "automatic reviews are paused for this factory");
    return at("review", names(facts.waitingReviewers), facts.recheck ? "checking the latest commit" : "reviewing", { on: true });
  }
  if (facts.scanRunning) return at("review", "Security scan", "still running", { on: true });
  if (facts.qaWorking) return at("qa", "QA", facts.qaRanBefore ? "checking the fixes" : "first check", { on: true });
  if (facts.qaNeeded) return at("qa", "Lead", "QA hasn't started yet");
  if (facts.personMerges) return facts.notNow ? at("merging", "You", "you chose Not now") : at("merging", "You", "ready to merge", { you: true });
  if (facts.mergeHeld !== null) return at("merging", "Merge checks", facts.mergeHeld);
  if (facts.leadMerges) return at("merging", "Lead", "ready to merge");
  return at("merging", "Factory", facts.isDraft ? "marking it ready" : "last checks before merging");
}

/** Where a pull request stands and who it waits on. A hold wins over whoever would be next. */
export function readPr(facts: PrFacts): PrReading {
  const progress = prProgress(facts);
  if (facts.hold === null) return progress;
  return { ...progress, ...holdWords(facts.hold), you: false, on: false, bad: false };
}

function holdWords(hold: Hold): { who: string; what: string } {
  return hold.paused
    ? { who: "You", what: hold.reason === null ? "paused by you" : `paused by you: ${hold.reason}` }
    : { who: "Lead", what: hold.reason === null ? "on hold" : `on hold: ${hold.reason}` };
}

// ---------- Tasks ----------

/** What the person can do about a task or an agent. */
export const NEED_KINDS = ["question", "answer", "merge", "start", "report", "paused"] as const;
export type NeedKind = (typeof NEED_KINDS)[number];

export type TaskFacts = {
  status: "backlog" | "todo" | "in_progress" | "in_review" | "done" | "canceled";
  hold: Hold | null;
  /** Marked as coordination, or as the person's own work. */
  kind: "coordination" | "person" | null;
  /** The open pull request, if there is one. */
  pr: PrReading | null;
  merged: boolean;
  /** Every task it waited for has finished or been canceled. */
  cleared: { done: string[]; canceled: string[] } | null;
  /** When the person pressed Start. */
  startedAt: string | null;
  /** An Explorer's report nobody has decided on. */
  report: { recommendations: string[] } | null;
  /** Who suggested closing the task, if anyone did. */
  closeAdvice: string | null;
  /** Plan questions and design findings that only the person can answer. */
  questions: number;
  /** A plan a Builder could start on. */
  readyPlan: boolean;
  /** Roles at work on it now. */
  working: string[];
};

export type TaskReading = {
  stage: Stage | null;
  note: string;
  on: boolean;
  bad: boolean;
  need: Exclude<NeedKind, "question"> | null;
};

const ROLE_WORK: Record<string, { stage: Stage; note: string }> = {
  build: { stage: "building", note: "Being built" },
  design: { stage: "building", note: "Being designed" },
  qa: { stage: "qa", note: "In QA" },
  plan: { stage: "waiting", note: "Being planned" },
  designreview: { stage: "waiting", note: "The plan is being reviewed" },
  explore: { stage: "waiting", note: "Being explored" },
};

const RECOMMENDED: Record<string, string> = {
  build: "build it",
  plan: "plan it first",
  "explore more": "explore it more",
  close: "close it",
};

export function reportWords(recommendations: readonly string[]): string {
  if (recommendations.length > 1) return `${recommendations.length} reports are in`;
  const only = recommendations[0];
  return only === undefined ? "The report is in" : `Report says: ${RECOMMENDED[only] ?? only}`;
}

export function clearedWords({ done, canceled }: { done: readonly string[]; canceled: readonly string[] }): string {
  return [
    done.length > 0 ? `${names(done)} ${done.length === 1 ? "is" : "are"} finished.` : null,
    canceled.length > 0 ? `${names(canceled)} ${canceled.length === 1 ? "was" : "were"} canceled, so check it still makes sense.` : null,
  ].filter((part) => part !== null).join(" ");
}

/** Which stop a task is at, and what it needs from the person. A finished task is at none. */
export function readTask(facts: TaskFacts, now: number): TaskReading {
  const at = (stage: Stage, note: string, more: Partial<TaskReading> = {}): TaskReading => ({ stage, note, on: false, bad: false, need: null, ...more });
  if (facts.status === "done" || facts.status === "canceled" || (facts.merged && facts.pr === null)) return { stage: null, note: "", on: false, bad: false, need: null };
  const need = facts.hold !== null ? (facts.hold.paused ? "paused" as const : null) : facts.questions > 0 ? "answer" as const : null;
  if (facts.pr !== null) {
    return at(facts.pr.stage, `${facts.pr.who}: ${facts.pr.what}`, { on: facts.pr.on, bad: facts.pr.bad, need: need ?? (facts.pr.you ? "merge" : null) });
  }
  if (facts.hold !== null) {
    const { paused, reason } = facts.hold;
    return at("waiting", paused ? reason ?? "Paused by you" : reason === null ? "On hold" : `On hold: ${reason}`, { need });
  }
  if (facts.questions > 0) return at("waiting", `${facts.questions} ${facts.questions === 1 ? "question" : "questions"} for you in the plan`, { need });
  for (const role of ["build", "design", "qa", "plan", "explore", "designreview"]) {
    if (facts.working.includes(role)) return at(ROLE_WORK[role]!.stage, ROLE_WORK[role]!.note, { on: true });
  }
  if (facts.cleared !== null) {
    const started = facts.startedAt === null ? Number.NaN : Date.parse(facts.startedAt);
    if (now - started < START_WAIT_MS) return at("waiting", "You said go. The Lead starts it next");
    const again = Number.isFinite(started) ? "You said go, but nothing has started. " : "";
    return at("waiting", `${again}${clearedWords(facts.cleared)}`, { need: "start" });
  }
  if (facts.report !== null) return at("waiting", reportWords(facts.report.recommendations), { need: "report" });
  if (facts.closeAdvice !== null) return at("waiting", `The ${facts.closeAdvice} suggests closing it`, { need: "report" });
  if (facts.readyPlan) return at("waiting", "Needs a Builder");
  if (facts.status === "backlog" || facts.status === "todo") return at("backlog", facts.status === "todo" ? "To do" : "In the backlog");
  return at("building", facts.kind === "person" ? "Yours to finish" : facts.kind === "coordination" ? "Coordinated by the Lead" : "No agent on it");
}

/** Whether a report still waits for the person: nobody has said so, changed its track, or put a Planner or Builder on it since. */
export function reportUndecided(args: { reportedAt: string; decided: boolean; track: string | null; workersStartedAt: readonly string[] }): boolean {
  if (args.decided) return false;
  // A report comes from the explore track, so any other track is the decision.
  if (args.track !== null && args.track !== "explore") return false;
  const reported = Date.parse(args.reportedAt);
  return !args.workersStartedAt.some((at) => Date.parse(at) > reported);
}

// ---------- Headlines ----------

const NUMBER_WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
/** A count as a sentence starts it: a word up to ten, then digits. */
export function countWord(count: number): string {
  return NUMBER_WORDS[count] ?? String(count);
}
export const plural = (count: number, one: string, many = `${one}s`): string => (count === 1 ? one : many);

export const STAGE_LABELS: Record<Stage, string> = { backlog: "Backlog", waiting: "Waiting to start", building: "Building", review: "Review", qa: "QA", merging: "Merging" };

export type PileUp = { stage: Stage; prefix: string; name: string; count: number };
/** The stop with the most tasks of one factory, when it's enough to say work is piling up there. */
export function pileUp(factories: readonly { prefix: string; name: string; tasks: readonly { stage: Stage }[] }[]): PileUp | null {
  let worst: PileUp | null = null;
  for (const factory of factories) {
    for (const stage of PILING_STAGES) {
      const count = factory.tasks.filter((task) => task.stage === stage).length;
      if (count >= PILE_UP && count > (worst?.count ?? 0)) worst = { stage, prefix: factory.prefix, name: factory.name, count };
    }
  }
  return worst;
}

/** One sentence on how a factory is doing, from its counts alone. */
export function factorySentence(facts: { hasLead: boolean; working: number | null; tasks: readonly { stage: Stage; bad: boolean; need: string | null }[] | null }): string {
  if (facts.tasks === null) return "Its tasks can't be read right now.";
  if (!facts.hasLead) return "It has no Lead yet. Start one on its board.";
  const moving = facts.tasks.filter((task) => task.stage !== "backlog");
  const pile = pileUp([{ prefix: "", name: "", tasks: facts.tasks }]);
  const bad = facts.tasks.filter((task) => task.bad).length;
  const sentBack = bad === 0 ? "" : ` ${countWord(bad)} ${plural(bad, "was", "were")} sent back.`;
  if (pile !== null) return `${STAGE_LABELS[pile.stage]} is the slow spot: ${pile.count} tasks are there.${sentBack}`;
  if (moving.length > 0 && moving.every((task) => task.need === "paused")) return `Paused. You asked to stop work on ${moving.length === 1 ? "its one task" : `its ${moving.length} tasks`}.`;
  if (bad > 0) return sentBack.trim();
  if (moving.length === 0) return facts.tasks.length === 0 ? "Nothing is open." : "Nothing is moving. Its open tasks are all in the backlog.";
  return facts.working === 0 ? "Nobody is working right now." : "Nothing is stuck.";
}

// ---------- Quota ----------

export type QuotaWindow = { usedPercent: number; resetsAtMs: number | null; durationHours: number | null };
export type QuotaForecast = { state: "used_up" | "runs_out" | "on_pace" | "unknown"; runsOutAtMs: number | null };

/** When a limit runs out if its use goes on at the speed it's had since it last reset. */
export function forecastQuota(window: QuotaWindow, now: number): QuotaForecast {
  if (window.usedPercent >= 100) return { state: "used_up", runsOutAtMs: null };
  if (window.resetsAtMs === null || window.durationHours === null) return { state: "unknown", runsOutAtMs: null };
  const length = window.durationHours * 60 * 60_000;
  const elapsed = length - (window.resetsAtMs - now);
  if (window.resetsAtMs <= now || elapsed < length * FORECAST_MIN_SHARE) return { state: "unknown", runsOutAtMs: null };
  if (window.usedPercent <= 0) return { state: "on_pace", runsOutAtMs: null };
  const runsOutAtMs = now + ((100 - window.usedPercent) * elapsed) / window.usedPercent;
  return runsOutAtMs < window.resetsAtMs ? { state: "runs_out", runsOutAtMs } : { state: "on_pace", runsOutAtMs: null };
}

/** The limit that stops work first: one used up, then the one that runs out soonest, then the most used. */
export function tightestWindow<T extends QuotaWindow>(windows: readonly T[], now: number): { window: T; forecast: QuotaForecast } | null {
  const read = windows.map((window) => ({ window, forecast: forecastQuota(window, now) }));
  const usedUp = read.filter((entry) => entry.forecast.state === "used_up");
  // With several used up, work starts again only once the last of them resets.
  if (usedUp.length > 0) return usedUp.reduce((a, b) => ((b.window.resetsAtMs ?? Number.POSITIVE_INFINITY) > (a.window.resetsAtMs ?? Number.POSITIVE_INFINITY) ? b : a));
  const running = read.filter((entry) => entry.forecast.state === "runs_out");
  if (running.length > 0) return running.reduce((a, b) => (b.forecast.runsOutAtMs! < a.forecast.runsOutAtMs! ? b : a));
  return read.length === 0 ? null : read.reduce((a, b) => (b.window.usedPercent > a.window.usedPercent ? b : a));
}

// ---------- Time ----------

const HOUR_MS = 60 * 60_000;
/** Merges per hour, oldest first, over `hours` hours from `start`. Hours are real ones, so a clock change can't skew them. */
export function mergesByHour(merges: readonly { at: number; prefix: string }[], start: number, hours: number): { start: number; counts: Record<string, number>; total: number }[] {
  const buckets = Array.from({ length: hours }, (_, index) => ({ start: start + index * HOUR_MS, counts: {} as Record<string, number>, total: 0 }));
  for (const merge of merges) {
    const bucket = buckets[Math.floor((merge.at - start) / HOUR_MS)];
    if (bucket === undefined) continue;
    bucket.counts[merge.prefix] = (bucket.counts[merge.prefix] ?? 0) + 1;
    bucket.total += 1;
  }
  return buckets;
}

/** A length of time in one or two units, such as "15h" or "2d 3h". */
export function shortTime(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 10) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  if (hours < 48) return `${hours}h`;
  return hours % 24 === 0 ? `${Math.floor(hours / 24)}d` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}
