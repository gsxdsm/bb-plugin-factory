// The Factory overview's server calls. Kept small on purpose: one summary covers every factory, so a
// phone never loads the full boards.
import { z } from "zod";
import { NEED_KINDS, STAGES } from "./overview";

const DAY_MS = 24 * 60 * 60_000;
const instant = z.number().int().nonnegative();

const needSchema = z.object({
  kind: z.enum(NEED_KINDS),
  /** Null when the Lead asks: its question is about no single task. */
  taskKey: z.string().nullable(),
  taskId: z.string().nullable(),
  title: z.string(),
  detail: z.string(),
  threadId: z.string().nullable(),
  /** The pull request to merge, when its card isn't open in the Lead's chat. */
  url: z.string().nullable(),
});
export type OverviewNeed = z.infer<typeof needSchema>;

const overviewTaskSchema = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  stage: z.enum(STAGES),
  note: z.string(),
  /** An agent is at work on it now. */
  on: z.boolean(),
  /** It was sent back. */
  bad: z.boolean(),
  need: z.enum(NEED_KINDS).nullable(),
  /** On hold: its reason and who asked, from the factory's record or the task's Blocked comment. */
  hold: z.object({ reason: z.string().nullable(), paused: z.boolean(), at: z.string().nullable() }).nullable(),
  /** When its open pull request opened. */
  openedAt: z.string().nullable(),
});
export type OverviewTask = z.infer<typeof overviewTaskSchema>;

const overviewAgentSchema = z.object({
  threadId: z.string(),
  role: z.string(),
  taskKey: z.string().nullable(),
  title: z.string().nullable(),
  /** The machine's id, or null when bb can't say. */
  machineId: z.string().nullable(),
  /** Null for the Lead, which has no single start worth showing. */
  startedAt: z.string().nullable(),
});
export type OverviewAgent = z.infer<typeof overviewAgentSchema>;

/** working: a check is running or due; off: this pull request doesn't need it. */
export const CHECK_STATES = ["pass", "fail", "working", "none", "off"] as const;
export type CheckState = (typeof CHECK_STATES)[number];
const overviewPrSchema = z.object({
  number: z.number(),
  url: z.string(),
  taskKey: z.string(),
  taskId: z.string().nullable(),
  title: z.string(),
  openedAt: z.string(),
  who: z.string(),
  what: z.string(),
  bad: z.boolean(),
  hold: z.boolean(),
  checks: z.object({ review1: z.enum(CHECK_STATES), review2: z.enum(CHECK_STATES), security: z.enum(CHECK_STATES), qa: z.enum(CHECK_STATES) }),
});
export type OverviewPr = z.infer<typeof overviewPrSchema>;

const overviewMergeSchema = z.object({
  number: z.number(),
  url: z.string(),
  taskKey: z.string(),
  taskId: z.string().nullable(),
  title: z.string(),
  at: z.number(),
});
export type OverviewMerge = z.infer<typeof overviewMergeSchema>;

const measureSchema = z.object({ median: z.number().nullable(), sample: z.number() });
const paceSchema = z.object({
  prs: z.number(),
  rounds: measureSchema,
  readyMs: measureSchema,
  sentBack: z.object({ prs: z.number(), sample: z.number() }),
});
export type OverviewPace = z.infer<typeof paceSchema>;

const overviewFactorySchema = z.object({
  prefix: z.string(),
  name: z.string(),
  /** Its place among all factories by age, archived ones included, so archiving one doesn't recolor the rest. */
  slot: z.number(),
  hasLead: z.boolean(),
  nightlyCheck: z.boolean(),
  /** Null when Tasks can't be read. */
  tasks: z.array(overviewTaskSchema).nullable(),
  /** Null when bb's threads can't be read. */
  agents: z.array(overviewAgentSchema).nullable(),
  needs: z.array(needSchema),
  prs: z.array(overviewPrSchema),
  /** Merged since the time asked for, newest first. */
  merged: z.array(overviewMergeSchema),
  /** Went live since that time, newest first; null until the Lead has recorded one. */
  live: z.array(overviewMergeSchema).nullable(),
  totals: z.object({
    merged: z.number(),
    pace: paceSchema,
    tokensPerTask: measureSchema,
    /** QA's first run of holdout scenarios, or null with none. */
    scenarios: z.object({ passed: z.number(), judged: z.number() }).nullable(),
    /** Merged pull requests with a revert, a failed build or a report after merging; null when nothing was watched. */
    bugs: z.number().nullable(),
  }),
});
export type OverviewFactory = z.infer<typeof overviewFactorySchema>;

export const overviewNowSchema = z.object({
  at: z.number(),
  factories: z.array(overviewFactorySchema),
  machines: z.array(z.object({ id: z.string(), name: z.string(), used: z.number().nullable(), limit: z.number().nullable() })),
  /** When the next nightly check starts. */
  nightlyAt: z.number(),
});
export type OverviewNow = z.infer<typeof overviewNowSchema>;

const overviewDaySchema = z.object({
  factories: z.array(z.object({
    prefix: z.string(),
    merged: z.array(overviewMergeSchema),
    live: z.array(overviewMergeSchema).nullable(),
    /** Merged the day before. */
    mergedBefore: z.number(),
    pace: paceSchema,
    paceBefore: paceSchema,
    /** Time in finished turns, by role, inside the day. */
    hours: z.array(z.object({ role: z.string(), label: z.string(), ms: z.number() })),
  })),
});
export type OverviewDay = z.infer<typeof overviewDaySchema>;

const overviewQuotaSchema = z.object({
  at: z.number(),
  providers: z.array(z.object({
    id: z.string(),
    name: z.string(),
    /** Null when it can't be read. */
    remaining: z.number().nullable(),
    limit: z.string().nullable(),
    resetsAt: z.number().nullable(),
    state: z.enum(["used_up", "runs_out", "on_pace", "unknown", "unreadable", "signed_out"]),
    runsOutAt: z.number().nullable(),
  })),
});
export type OverviewQuota = z.infer<typeof overviewQuotaSchema>;

const taskKeySchema = z.string().trim().min(3).max(40);
export const overviewRpcEntries = {
  factory_overview: {
    /** since: how far back to list merges, at most two days. */
    input: z.object({ since: instant }),
    output: overviewNowSchema,
  },
  factory_overview_day: {
    /** A day on the person's own clock, and the start of the day before. A day can be 25 hours long. */
    input: z.object({ start: instant, end: instant, before: instant })
      .refine(({ start, end }) => end > start && end - start <= DAY_MS + 2 * 60 * 60_000, "end must be up to a day after start")
      .refine(({ start, before }) => before < start && start - before <= DAY_MS + 2 * 60 * 60_000, "before must be up to a day before start"),
    output: overviewDaySchema,
  },
  factory_overview_quota: { input: z.null(), output: overviewQuotaSchema },
  /** Tells the Lead to start a task whose blockers have finished. */
  task_start: { input: z.object({ taskKey: taskKeySchema }), output: z.object({ ok: z.literal(true) }) },
  /** Clears the Blocked mark of a task the person paused, and tells the Lead. */
  task_resume: { input: z.object({ taskKey: taskKeySchema }), output: z.object({ leadTold: z.boolean() }) },
  /** Takes an Explorer's report, or advice to close, off the person's list. */
  task_report_decided: { input: z.object({ taskKey: taskKeySchema }), output: z.object({ ok: z.literal(true) }) },
} as const;
