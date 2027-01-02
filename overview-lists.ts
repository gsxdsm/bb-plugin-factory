// What the Factory overview lists and says. Every count on the page is the length of a list built here,
// so a number and the list it opens can't disagree. Pure: no SDK, no I/O and no ambient clock.
import type { OverviewAgent, OverviewDay, OverviewFactory, OverviewMerge, OverviewNeed, OverviewNow, OverviewPace, OverviewPr, OverviewQuota, OverviewTask } from "./overview-rpc";
import { NEED_KINDS, OLD_PR_MS, STAGES, STAGE_LABELS, countWord, pileUp, plural, shortTime, type NeedKind, type Stage } from "./overview";

/** What the page shows right now: the factories the filter lets through, and the person's own day. */
export type Scope = {
  factories: readonly OverviewFactory[];
  machines: OverviewNow["machines"];
  now: number;
  /** Midnight on the person's clock. */
  today: number;
};

export type Target = { kind: "task"; taskId: string } | { kind: "thread"; threadId: string } | { kind: "url"; url: string };
export type Row = {
  id: string;
  prefix: string;
  /** The task's key, or the factory's when the row is about no single task. */
  label: string;
  title: string;
  detail: string;
  target: Target | null;
};

export type ListId = "working" | "needs" | "answers" | "prs" | "waitingPrs" | "merged" | "live" | "hold" | "open" | `stage:${Stage}` | `machine:${string}`;
/** Agents whose machine bb can't name. */
export const NO_MACHINE = "machine:" as const;

const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const since = (at: string | null, now: number) => (at === null || !Number.isFinite(Date.parse(at)) ? null : shortTime(now - Date.parse(at)));
const taskOr = (taskId: string | null, url: string): Target => (taskId === null ? { kind: "url", url } : { kind: "task", taskId });

export const isOldPr = (pr: Pick<OverviewPr, "openedAt">, now: number): boolean => now - Date.parse(pr.openedAt) > OLD_PR_MS;

export function needTarget(need: OverviewNeed): Target | null {
  if (need.kind === "question" || need.kind === "merge") {
    if (need.threadId !== null) return { kind: "thread", threadId: need.threadId };
    if (need.url !== null) return { kind: "url", url: need.url };
  }
  return need.taskId === null ? null : { kind: "task", taskId: need.taskId };
}

function agentRow(factory: OverviewFactory, agent: OverviewAgent, scope: Scope): Row {
  const machine = agent.machineId === null ? null : scope.machines.find((entry) => entry.id === agent.machineId)?.name ?? null;
  return {
    id: agent.threadId, prefix: factory.prefix, label: agent.taskKey ?? factory.prefix, title: agent.title ?? factory.name,
    detail: [agent.role, since(agent.startedAt, scope.now), machine].filter((part) => part !== null).join(", "),
    target: { kind: "thread", threadId: agent.threadId },
  };
}

export function mergeRow(prefix: string, merge: OverviewMerge): Row {
  return { id: `${prefix}#${merge.number}`, prefix, label: merge.taskKey, title: merge.title, detail: `#${merge.number}, ${clock(merge.at)}`, target: { kind: "url", url: merge.url } };
}

function taskRow(prefix: string, task: OverviewTask): Row {
  return { id: task.id, prefix, label: task.key, title: task.title, detail: task.note, target: { kind: "task", taskId: task.id } };
}

/** One list per factory, joined. Null when any of them can't be read: a partial total would look whole. */
function join<T>(factories: readonly OverviewFactory[], read: (factory: OverviewFactory) => readonly T[] | null): T[] | null {
  const parts = factories.map(read);
  return parts.some((part) => part === null) ? null : parts.flatMap((part) => part!);
}

const TASK_FILTERS: Record<"hold" | "open", (task: OverviewTask) => boolean> = { hold: (task) => task.hold !== null, open: () => true };

/** The tasks at one stop, those that need attention first. */
export function tasksAt(factory: OverviewFactory, stage: Stage): OverviewTask[] | null {
  const rank = (task: OverviewTask) => (task.bad ? 0 : task.need !== null ? 1 : task.on ? 2 : 3);
  return factory.tasks?.filter((task) => task.stage === stage).sort((a, b) => rank(a) - rank(b)) ?? null;
}

/** Open pull requests that wait on someone other than the person. */
function waitsOnOthers(factory: OverviewFactory, pr: OverviewPr): boolean {
  return !factory.needs.some((need) => need.taskKey === pr.taskKey && need.kind !== "question");
}

export function needsOf(scope: Scope): (OverviewNeed & { prefix: string })[] {
  return NEED_KINDS.flatMap((kind) => scope.factories.flatMap((factory) => factory.needs.filter((need) => need.kind === kind).map((need) => ({ ...need, prefix: factory.prefix }))));
}

export function prsOf(scope: Scope, waiting = false): (OverviewPr & { prefix: string })[] {
  return scope.factories
    .flatMap((factory) => factory.prs.filter((pr) => !waiting || waitsOnOthers(factory, pr)).map((pr) => ({ ...pr, prefix: factory.prefix })))
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt));
}

export function mergesOf(scope: Scope, from: number): (OverviewMerge & { prefix: string })[] {
  return scope.factories.flatMap((factory) => factory.merged.filter((merge) => merge.at >= from).map((merge) => ({ ...merge, prefix: factory.prefix }))).sort((a, b) => b.at - a.at);
}

/** The list behind a number, or null when it can't be read. Live is also null until a Lead has recorded one. */
export function rowsOf(scope: Scope, id: ListId): Row[] | null {
  const { factories, now } = scope;
  if (id === "working" || id.startsWith("machine:")) {
    const machine = id === "working" ? null : id.slice("machine:".length);
    const known = new Set(scope.machines.map((entry) => entry.id));
    return join(factories, (factory) => factory.agents
      ?.filter((agent) => machine === null || (machine === "" ? agent.machineId === null || !known.has(agent.machineId) : agent.machineId === machine))
      .map((agent) => agentRow(factory, agent, scope)) ?? null);
  }
  if (id === "needs" || id === "answers") {
    return needsOf(scope).filter((need) => id === "needs" || need.kind === "question" || need.kind === "answer").map((need, index) => ({
      id: `${need.kind}:${need.taskKey ?? need.threadId}:${index}`, prefix: need.prefix, label: need.taskKey ?? need.prefix, title: need.title, detail: need.detail, target: needTarget(need),
    }));
  }
  if (id === "prs" || id === "waitingPrs") {
    return prsOf(scope, id === "waitingPrs").map((pr) => ({
      id: `${pr.prefix}#${pr.number}`, prefix: pr.prefix, label: pr.taskKey, title: pr.title, detail: `#${pr.number}, open ${since(pr.openedAt, now) ?? "?"}. ${pr.who}: ${pr.what}`, target: taskOr(pr.taskId, pr.url),
    }));
  }
  if (id === "merged") return mergesOf(scope, scope.today).map((merge) => mergeRow(merge.prefix, merge));
  if (id === "live") {
    const recorded = factories.filter((factory) => factory.live !== null);
    if (recorded.length === 0) return null;
    return recorded.flatMap((factory) => factory.live!.filter((entry) => entry.at >= scope.today).map((entry) => ({ entry, row: mergeRow(factory.prefix, entry) })))
      .sort((a, b) => b.entry.at - a.entry.at).map(({ row }) => row);
  }
  if (id === "hold" || id === "open") {
    return join(factories, (factory) => factory.tasks?.filter(TASK_FILTERS[id]).map((task) => ({
      ...taskRow(factory.prefix, task), ...(id === "hold" ? { detail: task.hold!.reason ?? (task.hold!.paused ? "Paused by you" : "On hold") } : {}),
    })) ?? null);
  }
  const stage = id.slice("stage:".length) as Stage;
  return join(factories, (factory) => tasksAt(factory, stage)?.map((task) => taskRow(factory.prefix, task)) ?? null);
}

const STAGE_TITLES: Record<Stage, string> = { backlog: "in the backlog", waiting: "waiting to start", building: "being built", review: "in review", qa: "in QA", merging: "merging" };
export function listTitle(scope: Scope, id: ListId, count: number): string {
  if (id.startsWith("stage:")) return `${count} ${STAGE_TITLES[id.slice("stage:".length) as Stage]}`;
  if (id.startsWith("machine:")) {
    const name = scope.machines.find((entry) => entry.id === id.slice("machine:".length))?.name;
    return name === undefined ? `${count} on an unknown machine` : `${count} on ${name}`;
  }
  switch (id) {
    case "working": return `${count} working`;
    case "needs": return `${count} ${plural(count, "needs", "need")} you`;
    case "answers": return `${count} ${plural(count, "needs", "need")} an answer`;
    case "prs": return `${count} open ${plural(count, "pull request")}`;
    case "waitingPrs": return `${count} waiting on someone else`;
    case "merged": return `${count} merged today`;
    case "live": return `${count} went live today`;
    case "hold": return `${count} on hold`;
    default: return `${count} open ${plural(count, "task")}`;
  }
}

// ---------- Sentences ----------

/** "SF's tasks can't be read right now", or null when everything could be. */
export function unreadable(scope: Scope): string | null {
  const tasks = scope.factories.filter((factory) => factory.tasks === null).map((factory) => factory.name);
  const agents = scope.factories.filter((factory) => factory.agents === null).map((factory) => factory.name);
  const parts = [
    tasks.length > 0 ? `the tasks of ${tasks.join(", ")}` : null,
    agents.length > 0 ? `the agents of ${agents.join(", ")}` : null,
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : `bb can't read ${parts.join(" or ")} right now, so lists may be incomplete.`;
}

export const pileOf = (scope: Scope) => pileUp(scope.factories.map((factory) => ({ prefix: factory.prefix, name: factory.name, tasks: factory.tasks ?? [] })));

/** Everything that has left the backlog is paused by the person. */
function allPaused(scope: Scope): boolean {
  const moving = scope.factories.flatMap((factory) => factory.tasks ?? []).filter((task) => task.stage !== "backlog");
  return moving.length > 0 && moving.every((task) => task.need === "paused");
}

export function waitingWords(scope: Scope): string {
  const needs = needsOf(scope);
  const questions = needs.filter((need) => need.kind === "question" || need.kind === "answer").length;
  const merges = needs.filter((need) => need.kind === "merge").length;
  if (questions === 0 && merges === 0) return "No questions and no merges are waiting for you.";
  const parts = [questions === 0 ? null : `${questions} ${plural(questions, "question")}`, merges === 0 ? null : `${merges} ${plural(merges, "merge")}`].filter((part) => part !== null);
  return `${parts.join(" and ")} ${questions + merges === 1 ? "is" : "are"} waiting for you.`;
}

export function lineHeadline(scope: Scope): { title: string; detail: string } {
  if (scope.factories.some((factory) => factory.tasks === null)) return { title: "Some tasks can't be read", detail: "The line shows the tasks bb could read." };
  const pile = pileOf(scope);
  if (pile !== null) {
    const factory = scope.factories.find((entry) => entry.prefix === pile.prefix)!;
    const opened = tasksAt(factory, pile.stage)!.flatMap((task) => (task.openedAt === null ? [] : [Date.parse(task.openedAt)]));
    const bad = scope.factories.flatMap((entry) => entry.tasks ?? []).filter((task) => task.bad).length;
    return {
      title: `Work is piling up at ${STAGE_LABELS[pile.stage]}`,
      detail: [
        `${pile.count} ${pile.name} tasks are there now.`,
        opened.length > 0 ? `The oldest pull request has been open for ${shortTime(scope.now - Math.min(...opened))}.` : null,
        bad > 0 ? `${countWord(bad)} ${plural(bad, "task was", "tasks were")} sent back.` : null,
      ].filter((part) => part !== null).join(" "),
    };
  }
  if (allPaused(scope)) return { title: "Everything is paused", detail: "You asked to stop work on every task that had started." };
  const count = (stage: Stage) => rowsOf(scope, `stage:${stage}`)?.length ?? 0;
  const moving = STAGES.filter((stage) => stage !== "backlog" && stage !== "waiting").map((stage) => [stage, count(stage)] as const).filter(([, tasks]) => tasks > 0);
  if (moving.length === 0) return { title: "Nothing is moving", detail: count("waiting") > 0 ? "Tasks are waiting to start, and none is being worked on." : "No task has left the backlog." };
  const words = moving.map(([stage, tasks]) => `${tasks} ${STAGE_TITLES[stage]}`);
  return { title: "Nothing is stuck", detail: `${words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`}.` };
}

export type Comparison = { prefix: string; label: string; before: string; after: string; change: "better" | "worse" | "same" | null };
/** How each factory's pull requests went on two days. Lower is better on every line. */
export function comparisons(factories: OverviewDay["factories"]): Comparison[] {
  const percent = ({ prs, sample }: OverviewPace["sentBack"]) => (sample === 0 ? null : Math.round((prs / sample) * 100));
  const lines: [string, (pace: OverviewPace) => number | null, (value: number) => string][] = [
    ["Review rounds", (pace) => pace.rounds.median, (value) => String(Math.round(value * 10) / 10)],
    ["Opened to ready", (pace) => pace.readyMs.median, shortTime],
    ["Sent back at least once", (pace) => percent(pace.sentBack), (value) => `${value}%`],
  ];
  return lines.flatMap(([label, read, words]) => factories.flatMap((factory) => {
    const before = read(factory.paceBefore), after = read(factory.pace);
    if (before === null && after === null) return [];
    const [shownBefore, shownAfter] = [before === null ? "–" : words(before), after === null ? "–" : words(after)];
    const change = before === null || after === null ? null : shownBefore === shownAfter ? "same" as const : after < before ? "better" as const : "worse" as const;
    return [{ prefix: factory.prefix, label, before: shownBefore, after: shownAfter, change }];
  }));
}

export function roleHours(factories: OverviewDay["factories"]): { label: string; ms: number }[] {
  const totals = new Map<string, { label: string; ms: number }>();
  for (const { role, label, ms } of factories.flatMap((factory) => factory.hours)) totals.set(role, { label, ms: (totals.get(role)?.ms ?? 0) + ms });
  return [...totals.values()].filter((entry) => entry.ms > 0).sort((a, b) => b.ms - a.ms);
}

export type Upcoming = { at: number | null; text: string; prefix: string | null; target: Target | null };
/** What's next: dated things in order, then holds, whose reasons are free text and carry no date. */
export function upcoming(scope: Scope, quota: OverviewQuota | null, nightlyAt: number): Upcoming[] {
  const resets = (quota?.providers ?? []).filter((provider) => provider.resetsAt !== null && provider.resetsAt > scope.now)
    .map((provider) => ({ at: provider.resetsAt, text: `${provider.name} quota resets`, prefix: null, target: null }));
  const checked = scope.factories.filter((factory) => factory.nightlyCheck);
  const nightly = checked.length === 0 ? [] : [{ at: nightlyAt, text: checked.length === scope.factories.length && checked.length > 1 ? "Nightly check of all factories" : `Nightly check of ${checked.map((factory) => factory.name).join(" and ")}`, prefix: null, target: null }];
  const holds = (rowsOf({ ...scope, factories: scope.factories.filter((factory) => factory.tasks !== null) }, "hold") ?? [])
    .map((row) => ({ at: null, text: `${row.label}: ${row.detail}`, prefix: row.prefix, target: row.target }));
  return [...[...resets, ...nightly].sort((a, b) => a.at! - b.at!), ...holds];
}

// ---------- Days ----------

/** Midnight on this device's clock. A day can be 23 or 25 hours long, so days are counted by date. */
export function dayStart(at: number, offset = 0): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime();
}
export function dayKey(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
/** Midnight of a day in a link, or null for today, a later day or no real day. */
export function parseDay(key: string | null, now: number): number | null {
  const match = key === null ? null : /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (match === null) return null;
  const at = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
  return dayKey(at) === key && at < dayStart(now) ? at : null;
}

export const NEED_GROUPS: Record<NeedKind, { title: string; note: string }> = {
  question: { title: "Answer", note: "An agent is waiting for you" },
  answer: { title: "Decide", note: "The plan has questions only you can answer" },
  merge: { title: "Merge", note: "Every check passed" },
  start: { title: "Say go", note: "What these waited for is done" },
  report: { title: "Pick the next step", note: "The report is in" },
  paused: { title: "Paused by you", note: "" },
};
