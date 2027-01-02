import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// Run the plugin's bundler-style TypeScript imports using Node's type stripping.
registerHooks({ resolve(specifier, context, next) {
  return next(specifier.startsWith("./") && !/\.[a-z]+$/.test(specifier) ? `${specifier}.ts` : specifier, context);
} });
const { comparisons, dayKey, dayStart, lineHeadline, listTitle, mergesOf, needTarget, needsOf, parseDay, roleHours, rowsOf, unreadable, upcoming, waitingWords } = await import("./overview-lists.ts");
const { NOW, dayFixture, overviewFixture, quotaFixture } = await import("./overview-fixture.ts");

const HOUR = 60 * 60_000;
const scopeOf = (change = () => {}, only) => {
  const data = overviewFixture();
  change(data);
  return { factories: data.factories.filter((factory) => only === undefined || factory.prefix === only), machines: data.machines, now: NOW, today: dayStart(NOW) };
};
const COUNTED = ["working", "needs", "answers", "prs", "waitingPrs", "merged", "hold", "open", "stage:backlog", "stage:waiting", "stage:building", "stage:review", "stage:qa", "stage:merging"];

test("every list for all factories is the factories' own lists together", () => {
  for (const id of COUNTED) {
    const parts = ["SHOP", "DOCS", "GAME"].flatMap((prefix) => rowsOf(scopeOf(undefined, prefix), id).map((row) => row.id));
    const all = rowsOf(scopeOf(), id).map((row) => row.id);
    assert.equal(all.length, parts.length, id);
    if (id !== "needs" && id !== "answers") assert.deepEqual([...all].sort(), [...parts].sort(), id);
  }
});

test("every open task is at exactly one stop, and every agent on one machine", () => {
  const scope = scopeOf();
  const stops = COUNTED.filter((id) => id.startsWith("stage:")).flatMap((id) => rowsOf(scope, id));
  assert.equal(stops.length, rowsOf(scope, "open").length);
  const machines = ["machine:m1", "machine:m2", "machine:"].map((id) => rowsOf(scope, id).length);
  assert.deepEqual(machines, [5, 2, 1]);
  assert.equal(machines.reduce((a, b) => a + b), rowsOf(scope, "working").length);
});

test("an agent on a machine bb no longer lists still shows, as on an unknown machine", () => {
  const scope = scopeOf((data) => { data.machines = data.machines.filter((machine) => machine.id !== "m2"); });
  assert.equal(rowsOf(scope, "machine:").length, 3);
  assert.equal(listTitle(scope, "machine:", 3), "3 on an unknown machine");
});

test("one unreadable factory makes the total unreadable, never smaller", () => {
  const scope = scopeOf((data) => { data.factories[1].tasks = null; data.factories[1].agents = null; });
  assert.equal(rowsOf(scope, "working"), null);
  assert.equal(rowsOf(scope, "stage:qa"), null);
  assert.equal(rowsOf(scope, "hold"), null);
  assert.equal(rowsOf({ ...scope, factories: scope.factories.slice(0, 1) }, "working").length, 7);
  assert.match(unreadable(scope), /Help pages/);
  assert.equal(unreadable(scopeOf()), null);
  assert.equal(lineHeadline(scope).title, "Some tasks can't be read");
});

test("live counts only factories that record it, and is missing until one does", () => {
  assert.equal(rowsOf(scopeOf(), "live").length, 1, "the merge that went live yesterday isn't today's");
  assert.equal(rowsOf(scopeOf(undefined, "DOCS"), "live"), null);
});

test("merged today starts at this device's midnight", () => {
  const scope = scopeOf();
  assert.ok(mergesOf(scope, scope.today).every((merge) => merge.at >= scope.today));
  assert.equal(mergesOf(scope, scope.today).length, 11);
  assert.equal(mergesOf(scope, 0).length, 15);
  const at = scope.factories[0].merged[0].at;
  assert.equal(mergesOf({ ...scope, factories: [scope.factories[0]] }, at).length, 1, "one at the very start of the day counts");
});

test("needs come in one order, and each leads somewhere", () => {
  const needs = needsOf(scopeOf());
  assert.deepEqual(needs.map((need) => need.kind), ["question", "answer", "merge", "start", "report", "paused"]);
  assert.deepEqual(needs.map(needTarget).map((target) => target.kind), ["thread", "task", "url", "task", "task", "task"]);
  const card = { ...needs[2], threadId: "thr_lead" };
  assert.deepEqual(needTarget(card), { kind: "thread", threadId: "thr_lead" }, "an open merge card comes before the pull request");
});

test("a pull request the person holds up isn't also waiting on someone else", () => {
  const labels = rowsOf(scopeOf(), "waitingPrs").map((row) => row.label);
  assert.ok(!labels.includes("SHOP-13"));
  assert.ok(labels.includes("DOCS-3"));
});

test("sentences follow the counts", () => {
  assert.equal(waitingWords(scopeOf()), "2 questions and 1 merge are waiting for you.");
  assert.equal(waitingWords(scopeOf(undefined, "DOCS")), "No questions and no merges are waiting for you.");
  assert.deepEqual(lineHeadline(scopeOf()), { title: "Work is piling up at QA", detail: "3 Online shop tasks are there now. The oldest pull request has been open for 14h. One task was sent back." });
  assert.deepEqual(lineHeadline(scopeOf(undefined, "DOCS")), { title: "Nothing is stuck", detail: "1 being built, 1 in review and 1 merging." });
  assert.equal(lineHeadline(scopeOf(undefined, "GAME")).title, "Everything is paused");
  assert.equal(lineHeadline(scopeOf((data) => { data.factories[2].tasks = []; }, "GAME")).title, "Nothing is moving");
});

test("a comparison says better only when the number went down", () => {
  const lines = comparisons(dayFixture().factories);
  const of = (prefix, label) => lines.find((line) => line.prefix === prefix && line.label === label);
  assert.deepEqual(of("SHOP", "Review rounds"), { prefix: "SHOP", label: "Review rounds", before: "4.5", after: "2", change: "better" });
  assert.equal(of("DOCS", "Review rounds").change, "same");
  assert.equal(of("DOCS", "Sent back at least once").change, "worse");
  assert.equal(lines.some((line) => line.prefix === "GAME"), false, "no pull request on either day");
  const gone = dayFixture().factories.slice(0, 1);
  gone[0].pace.rounds.median = null;
  assert.deepEqual([comparisons(gone)[0].after, comparisons(gone)[0].change], ["–", null]);
});

test("hours add up across factories, longest first", () => {
  assert.deepEqual(roleHours(dayFixture().factories).map((role) => [role.label, role.ms / HOUR]), [["Builder", 29], ["QA", 28], ["Lead", 13], ["Reviewer 1", 0.4]]);
});

test("coming up lists dated things in order, then holds", () => {
  const events = upcoming(scopeOf(), quotaFixture(), NOW + 16 * HOUR);
  assert.deepEqual(events.map((event) => event.text), ["Nightly check of Online shop and Help pages", "Grok quota resets", "Claude quota resets", "Codex quota resets", "DOCS-3: the new logo isn't ready", "GAME-7: Waiting for the artwork"]);
  assert.deepEqual(upcoming(scopeOf(undefined, "GAME"), null, NOW).map((event) => event.at), [null]);
});

test("days are counted by date, and a link can't open today or later as a past day", () => {
  const march = new Date(2027, 2, 14, 12).getTime();
  assert.equal(new Date(dayStart(march, 1)).getHours(), 0);
  assert.equal(dayKey(dayStart(NOW, -1)), "2027-01-08");
  assert.equal(parseDay("2027-01-08", NOW), dayStart(NOW, -1));
  for (const key of ["2027-01-09", "2027-01-10", "2027-02-31", "yesterday", "2027-1-8", null]) assert.equal(parseDay(key, NOW), null, String(key));
});
