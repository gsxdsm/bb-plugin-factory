// Made-up factories for the overview's tests: one busy, one quieter, one paused.
import type { OverviewDay, OverviewFactory, OverviewMerge, OverviewNow, OverviewPace, OverviewPr, OverviewQuota, OverviewTask } from "./overview-rpc";

const HOUR = 60 * 60_000;
/** A Saturday morning on this device's clock. */
export const NOW = new Date(2027, 0, 9, 10, 30).getTime();
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

const TITLES = ["Let people save a basket for later", "Show the delivery date before checkout", "Speed up search on slow phones", "Keep a draft when the app closes", "Explain why a card was declined", "Warn before an address is deleted", "Group returns by order", "Send one email per order", "Translate the size guide", "Round prices the same way everywhere"];
const title = (number: number) => TITLES[number % TITLES.length]!;
const task = (prefix: string, number: number, more: Partial<OverviewTask>): OverviewTask => ({ id: `${prefix}-id-${number}`, key: `${prefix}-${number}`, title: title(number), stage: "backlog", note: "In the backlog", on: false, bad: false, need: null, hold: null, openedAt: null, ...more });
const pr = (prefix: string, taskNumber: number, hours: number, more: Partial<OverviewPr>): OverviewPr => ({
  number: 100 + taskNumber, url: `https://github.com/example/${prefix.toLowerCase()}/pull/${100 + taskNumber}`, taskKey: `${prefix}-${taskNumber}`, taskId: `${prefix}-id-${taskNumber}`, title: title(taskNumber), openedAt: ago(hours),
  who: "QA", what: "first check", bad: false, hold: false, checks: { review1: "pass", review2: "pass", security: "pass", qa: "working" }, ...more,
});
const merge = (prefix: string, number: number, hours: number): OverviewMerge => ({ number: 300 + number, url: `https://github.com/example/${prefix.toLowerCase()}/pull/${300 + number}`, taskKey: `${prefix}-${number}`, taskId: `${prefix}-id-${number}`, title: title(number), at: NOW - hours * HOUR });
const pace = (prs: number, rounds: number | null, minutes: number | null, sentBack: number): OverviewPace => ({ prs, rounds: { median: rounds, sample: prs }, readyMs: { median: minutes === null ? null : minutes * 60_000, sample: prs }, sentBack: { prs: sentBack, sample: prs } });
const agent = (id: string, role: string, taskKey: string | null, hours: number | null, machineId: string | null = "m1") => ({ threadId: `thr_${id}`, role, taskKey, title: taskKey === null ? null : title(Number(taskKey.split("-")[1])), machineId, startedAt: hours === null ? null : ago(hours) });
const backlog = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => task(prefix, 50 + index, {}));

const shop: OverviewFactory = {
  prefix: "SHOP", name: "Online shop", slot: 0, hasLead: true, nightlyCheck: true,
  tasks: [
    ...backlog("SHOP", 12),
    task("SHOP", 1, { stage: "waiting", note: "SHOP-9 is finished.", need: "start" }),
    task("SHOP", 2, { stage: "waiting", note: "Report says: build it", need: "report" }),
    task("SHOP", 3, { stage: "waiting", note: "2 questions for you in the plan", need: "answer" }),
    task("SHOP", 4, { stage: "waiting", note: "Needs a Builder" }),
    task("SHOP", 5, { stage: "waiting", note: "Being planned", on: true }),
    task("SHOP", 6, { stage: "building", note: "Builder: fixing what QA found", on: true, bad: true, openedAt: ago(15) }),
    task("SHOP", 7, { stage: "building", note: "Being built", on: true }),
    task("SHOP", 10, { stage: "qa", note: "QA: checking the fixes", on: true, openedAt: ago(14) }),
    task("SHOP", 11, { stage: "qa", note: "QA: first check", on: true, openedAt: ago(4) }),
    task("SHOP", 12, { stage: "qa", note: "QA: first check", on: true, openedAt: ago(1) }),
    task("SHOP", 13, { stage: "merging", note: "You: ready to merge", need: "merge", openedAt: ago(2) }),
  ],
  agents: [agent("a", "Builder", "SHOP-6", 0.4), agent("b", "Builder", "SHOP-7", 0.2), agent("c", "QA", "SHOP-10", 2.4), agent("d", "QA", "SHOP-11", 1), agent("e", "QA", "SHOP-12", 0.6, "m2"), agent("f", "Planner", "SHOP-5", 0.1, null), agent("g", "Lead", null, null, "m2")],
  needs: [
    { kind: "question", taskKey: null, taskId: null, title: "Online shop's Lead", detail: "Lead asks: Should returns work without an account?", threadId: "thr_lead", url: null },
    { kind: "answer", taskKey: "SHOP-3", taskId: "SHOP-id-3", title: title(3), detail: "2 questions for you in the plan", threadId: null, url: null },
    { kind: "merge", taskKey: "SHOP-13", taskId: "SHOP-id-13", title: title(13), detail: "Pull request #113 passed every check.", threadId: null, url: "https://github.com/example/shop/pull/113" },
    { kind: "start", taskKey: "SHOP-1", taskId: "SHOP-id-1", title: title(1), detail: "SHOP-9 is finished.", threadId: null, url: null },
    { kind: "report", taskKey: "SHOP-2", taskId: "SHOP-id-2", title: title(2), detail: "Report says: build it", threadId: null, url: null },
  ],
  prs: [
    pr("SHOP", 6, 15, { who: "Builder", what: "fixing what QA found", bad: true, checks: { review1: "pass", review2: "pass", security: "pass", qa: "fail" } }),
    pr("SHOP", 10, 14, { what: "checking the fixes" }), pr("SHOP", 11, 4, {}), pr("SHOP", 12, 1, { checks: { review1: "pass", review2: "off", security: "pass", qa: "working" } }),
    pr("SHOP", 13, 2, { who: "You", what: "ready to merge", checks: { review1: "pass", review2: "pass", security: "pass", qa: "pass" } }),
  ],
  merged: [0.5, 1, 1.4, 2, 2.1, 2.3, 3.2, 9.9, 11, 13, 20].map((hours, index) => merge("SHOP", 20 + index, hours)),
  live: [merge("SHOP", 20, 0.3), merge("SHOP", 27, 12)],
  totals: { merged: 41, pace: pace(46, 2, 24, 30), tokensPerTask: { median: 1_140_000, sample: 41 }, scenarios: { passed: 170, judged: 191 }, bugs: 1 },
};
const docs: OverviewFactory = {
  prefix: "DOCS", name: "Help pages", slot: 1, hasLead: true, nightlyCheck: true,
  tasks: [
    ...backlog("DOCS", 4),
    task("DOCS", 1, { stage: "building", note: "No agent on it" }),
    task("DOCS", 2, { stage: "review", note: "Reviewer 1: reviewing", on: true, openedAt: ago(0.5) }),
    task("DOCS", 3, { stage: "merging", note: "Lead: on hold: the new logo isn't ready", hold: { reason: "the new logo isn't ready", paused: false, at: ago(5) }, openedAt: ago(30) }),
  ],
  agents: [agent("h", "Reviewer 1", "DOCS-2", 0.3)],
  needs: [],
  prs: [pr("DOCS", 3, 30, { who: "Lead", what: "on hold: the new logo isn't ready", hold: true, checks: { review1: "pass", review2: "off", security: "pass", qa: "pass" } }), pr("DOCS", 2, 0.5, { who: "Reviewer 1", what: "reviewing", checks: { review1: "working", review2: "off", security: "none", qa: "none" } })],
  merged: [0.7, 1.2, 8, 17].map((hours, index) => merge("DOCS", 20 + index, hours)),
  live: null,
  totals: { merged: 19, pace: pace(21, 1.5, 80, 9), tokensPerTask: { median: 430_000, sample: 19 }, scenarios: null, bugs: null },
};
const game: OverviewFactory = {
  prefix: "GAME", name: "Weekend game", slot: 2, hasLead: true, nightlyCheck: false,
  tasks: [...backlog("GAME", 2), task("GAME", 7, { stage: "waiting", note: "Waiting for the artwork", need: "paused", hold: { reason: "Waiting for the artwork", paused: true, at: ago(20) } })],
  agents: [], prs: [], merged: [], live: null,
  needs: [{ kind: "paused", taskKey: "GAME-7", taskId: "GAME-id-7", title: title(7), detail: "Waiting for the artwork", threadId: null, url: null }],
  totals: { merged: 0, pace: pace(0, null, null, 0), tokensPerTask: { median: null, sample: 0 }, scenarios: null, bugs: null },
};

export const overviewFixture = (): OverviewNow => structuredClone({
  at: NOW, factories: [shop, docs, game], nightlyAt: new Date(2027, 0, 10, 3).getTime(),
  machines: [{ id: "m1", name: "Studio", used: 12, limit: 28 }, { id: "m2", name: "Cabinet", used: 3, limit: 8 }],
});
export const dayFixture = (): OverviewDay => structuredClone({
  factories: [
    { prefix: "SHOP", merged: shop.merged.filter((entry) => entry.at >= new Date(2027, 0, 9).getTime()), live: [], mergedBefore: 17, pace: pace(9, 2, 17, 5), paceBefore: pace(14, 4.5, 93, 12), hours: [{ role: "qa", label: "QA", ms: 26 * HOUR }, { role: "build", label: "Builder", ms: 20 * HOUR }, { role: "lead", label: "Lead", ms: 13 * HOUR }, { role: "review1", label: "Reviewer 1", ms: 0.4 * HOUR }] },
    { prefix: "DOCS", merged: docs.merged.filter((entry) => entry.at >= new Date(2027, 0, 9).getTime()), live: null, mergedBefore: 3, pace: pace(3, 2, 22, 2), paceBefore: pace(5, 2, 24, 3), hours: [{ role: "build", label: "Builder", ms: 9 * HOUR }, { role: "qa", label: "QA", ms: 2 * HOUR }] },
    { prefix: "GAME", merged: [], live: null, mergedBefore: 0, pace: pace(0, null, null, 0), paceBefore: pace(0, null, null, 0), hours: [] },
  ],
});
export const quotaFixture = (): OverviewQuota => structuredClone({
  at: NOW,
  providers: [
    { id: "p1", name: "Claude", remaining: 70, limit: "Weekly limit", resetsAt: NOW + 95 * HOUR, state: "on_pace", runsOutAt: null },
    { id: "p2", name: "Codex", remaining: 58, limit: "Weekly limit", resetsAt: NOW + 130 * HOUR, state: "runs_out", runsOutAt: NOW + 50 * HOUR },
    { id: "p3", name: "Grok", remaining: 0, limit: "Weekly limit", resetsAt: NOW + 58 * HOUR, state: "used_up", runsOutAt: null },
    { id: "p4", name: "Gemini", remaining: null, limit: null, resetsAt: null, state: "unreadable", runsOutAt: null },
  ],
});
