import assert from 'node:assert/strict';
import { test } from 'node:test';
const { START_WAIT_MS, countWord, factorySentence, forecastQuota, mergesByHour, pileUp, readPr, readTask, reportUndecided, shortTime, tightestWindow } = await import('./overview.ts');

const HOUR = 60 * 60_000;
const NOW = Date.parse('2026-11-05T12:00:00.000Z');
const ago = (hours) => new Date(NOW - hours * HOUR).toISOString();

const pr = (over = {}) => readPr({
  isDraft: false, sentBackBy: [], qaFailed: false, waitingReviewers: [], recheck: false, reviewsPaused: false, scanRunning: false,
  qaNeeded: false, qaWorking: false, qaRanBefore: false, builderWorking: false, checkedBefore: false, needsMac: false, hold: null,
  personMerges: false, notNow: false, leadMerges: false, mergeHeld: null, ...over,
});
const task = (over = {}) => readTask({
  status: 'in_progress', hold: null, kind: null, pr: null, merged: false, cleared: null, startedAt: null, report: null, closeAdvice: null,
  questions: 0, readyPlan: false, working: [], ...over,
}, NOW);

test('a pull request is at the stop of whoever it waits on', () => {
  for (const [facts, stage, who, what] of [
    [{ builderWorking: true }, 'building', 'Builder', 'still building'],
    [{ builderWorking: true, checkedBefore: true }, 'building', 'Builder', 'making changes'],
    [{ needsMac: true }, 'building', 'Lead', 'it has to be finished on a Mac'],
    [{ waitingReviewers: ['Reviewer 1', 'Security'] }, 'review', 'Reviewer 1 and Security', 'reviewing'],
    [{ waitingReviewers: ['Security'], recheck: true }, 'review', 'Security', 'checking the latest commit'],
    [{ waitingReviewers: ['Security'], reviewsPaused: true }, 'review', 'Lead', 'automatic reviews are paused for this factory'],
    [{ scanRunning: true }, 'review', 'Security scan', 'still running'],
    [{ qaWorking: true, qaNeeded: true }, 'qa', 'QA', 'first check'],
    [{ qaWorking: true, qaNeeded: true, qaRanBefore: true }, 'qa', 'QA', 'checking the fixes'],
    [{ qaNeeded: true }, 'qa', 'Lead', "QA hasn't started yet"],
    [{ leadMerges: true }, 'merging', 'Lead', 'ready to merge'],
    [{ leadMerges: true, mergeHeld: 'CI is still running' }, 'merging', 'Merge checks', 'CI is still running'],
    [{ isDraft: true }, 'merging', 'Factory', 'marking it ready'],
  ]) {
    const reading = pr(facts);
    assert.deepEqual([reading.stage, reading.who, reading.what, reading.you], [stage, who, what, false], JSON.stringify(facts));
  }
});

test('a pull request that was sent back is being built again, and says when nobody is on it', () => {
  const fixing = pr({ sentBackBy: ['Security'], qaFailed: true, builderWorking: true });
  assert.deepEqual([fixing.stage, fixing.who, fixing.what, fixing.bad], ['building', 'Builder', 'fixing what Security and QA found', true]);
  const idle = pr({ qaFailed: true });
  assert.deepEqual([idle.who, idle.what, idle.on], ['Lead', 'QA sent it back, and no Builder is on it yet', false]);
});

test('only a merge that is the person\'s to make, and that they have not put off, needs them', () => {
  assert.equal(pr({ personMerges: true }).you, true);
  const later = pr({ personMerges: true, notNow: true });
  assert.deepEqual([later.who, later.you], ['You', false]);
});

test('a hold keeps the stop but says who can lift it', () => {
  const paused = pr({ leadMerges: true, hold: { reason: 'after the backup', paused: true, at: null } });
  assert.deepEqual([paused.stage, paused.who, paused.what, paused.on], ['merging', 'You', 'paused by you: after the backup', false]);
  const held = pr({ leadMerges: true, hold: { reason: 'needs a key', paused: false, at: null } });
  assert.deepEqual([held.who, held.what], ['Lead', 'on hold: needs a key']);
});

test('tasks without a pull request: each fact puts a task at one stop', () => {
  const cleared = { done: ['APP-1', 'APP-2'], canceled: [] };
  for (const [facts, stage, need, note] of [
    [{ status: 'backlog' }, 'backlog', null, 'In the backlog'],
    [{ status: 'todo' }, 'backlog', null, 'To do'],
    [{ status: 'done' }, null, null, ''],
    [{ status: 'canceled' }, null, null, ''],
    [{ status: 'in_review', merged: true }, null, null, ''],
    [{ working: ['build'] }, 'building', null, 'Being built'],
    [{ working: ['qa', 'build'] }, 'building', null, 'Being built'],
    [{ working: ['qa'] }, 'qa', null, 'In QA'],
    [{ status: 'todo', working: ['plan'] }, 'waiting', null, 'Being planned'],
    [{ status: 'todo', cleared }, 'waiting', 'start', 'APP-1 and APP-2 are finished.'],
    [{ status: 'todo', cleared: { done: [], canceled: ['APP-3'] } }, 'waiting', 'start', 'APP-3 was canceled, so check it still makes sense.'],
    [{ status: 'todo', cleared, working: ['plan'] }, 'waiting', null, 'Being planned'],
    [{ report: { recommendations: ['plan'] } }, 'waiting', 'report', 'Report says: plan it first'],
    [{ report: { recommendations: ['build', 'close'] } }, 'waiting', 'report', '2 reports are in'],
    [{ closeAdvice: 'Planner' }, 'waiting', 'report', 'The Planner suggests closing it'],
    [{ questions: 2, readyPlan: true }, 'waiting', 'answer', '2 questions for you in the plan'],
    [{ readyPlan: true }, 'waiting', null, 'Needs a Builder'],
    [{ hold: { reason: null, paused: true, at: null }, working: ['build'] }, 'waiting', 'paused', 'Paused by you'],
    [{ hold: { reason: 'quota', paused: false, at: null }, questions: 1 }, 'waiting', null, 'On hold: quota'],
    [{}, 'building', null, 'No agent on it'],
    [{ kind: 'person' }, 'building', null, 'Yours to finish'],
  ]) {
    const reading = task(facts);
    assert.deepEqual([reading.stage, reading.need, reading.note], [stage, need, note], JSON.stringify(facts));
  }
});

test('an open pull request decides the stop, and a merge for the person is a need', () => {
  assert.deepEqual(task({ status: 'in_review', merged: false, pr: pr({ personMerges: true }), readyPlan: true }), { stage: 'merging', note: 'You: ready to merge', on: false, bad: false, need: 'merge' });
  assert.equal(task({ status: 'in_review', pr: pr({ personMerges: true, hold: { reason: null, paused: true, at: null } }), hold: { reason: null, paused: true, at: null } }).need, 'paused');
});

test('after Start the task leaves the list, and comes back if nothing starts', () => {
  const cleared = { done: ['APP-1'], canceled: [] };
  const fresh = task({ status: 'todo', cleared, startedAt: new Date(NOW - START_WAIT_MS + 1000).toISOString() });
  assert.deepEqual([fresh.need, fresh.note], [null, 'You said go. The Lead starts it next']);
  const late = task({ status: 'todo', cleared, startedAt: new Date(NOW - START_WAIT_MS).toISOString() });
  assert.deepEqual([late.need, late.note], ['start', 'You said go, but nothing has started. APP-1 is finished.']);
});

test('a report waits until someone decides: by hand, with a new track, or by starting a Planner or Builder after it', () => {
  const args = { reportedAt: ago(5), decided: false, track: 'explore', workersStartedAt: [] };
  assert.equal(reportUndecided(args), true);
  assert.equal(reportUndecided({ ...args, track: null }), true, 'tracks off');
  assert.equal(reportUndecided({ ...args, decided: true }), false);
  assert.equal(reportUndecided({ ...args, track: 'plan' }), false);
  assert.equal(reportUndecided({ ...args, workersStartedAt: [ago(4)] }), false);
  assert.equal(reportUndecided({ ...args, workersStartedAt: [ago(6)] }), true, 'an agent from before the report decides nothing');
});

test('work piles up at three tasks of one factory, and never in the backlog', () => {
  const at = (stage, count) => Array.from({ length: count }, () => ({ stage }));
  assert.equal(pileUp([{ prefix: 'A', name: 'A', tasks: at('qa', 2) }, { prefix: 'B', name: 'B', tasks: at('qa', 2) }]), null, 'two factories with two each');
  assert.equal(pileUp([{ prefix: 'A', name: 'A', tasks: [...at('backlog', 30), ...at('waiting', 9), ...at('building', 9)] }]), null);
  assert.deepEqual(pileUp([{ prefix: 'A', name: 'A', tasks: at('qa', 3) }, { prefix: 'B', name: 'Bee', tasks: at('review', 4) }]), { stage: 'review', prefix: 'B', name: 'Bee', count: 4 });
});

test('a factory\'s sentence comes from its counts, and says so when they can\'t be read', () => {
  const row = (stage, over = {}) => ({ stage, bad: false, need: null, ...over });
  const say = (tasks, over = {}) => factorySentence({ hasLead: true, working: 1, tasks, ...over });
  assert.match(say(null), /can't be read/);
  assert.match(say([], { hasLead: false }), /no Lead/);
  assert.equal(say([]), 'Nothing is open.');
  assert.match(say([row('backlog')]), /all in the backlog/);
  assert.equal(say([row('backlog'), row('waiting', { need: 'paused' })]), 'Paused. You asked to stop work on its one task.');
  assert.equal(say([row('qa'), row('qa'), row('qa'), row('building', { bad: true })]), 'QA is the slow spot: 3 tasks are there. One was sent back.');
  assert.equal(say([row('building', { bad: true }), row('building', { bad: true })]), 'Two were sent back.');
  assert.equal(say([row('building')]), 'Nothing is stuck.');
  assert.equal(say([row('building')], { working: 0 }), 'Nobody is working right now.');
});

test('a quota runs out early only when its use so far would finish it before it resets', () => {
  const weekly = (usedPercent, hoursLeft) => ({ usedPercent, resetsAtMs: NOW + hoursLeft * HOUR, durationHours: 168 });
  // Half the week gone, 60% used: the other 40% lasts 56 of the 84 hours left.
  const early = forecastQuota(weekly(60, 84), NOW);
  assert.equal(early.state, 'runs_out');
  assert.equal(Math.round((early.runsOutAtMs - NOW) / HOUR), 56);
  assert.equal(forecastQuota(weekly(50, 84), NOW).state, 'on_pace');
  assert.equal(forecastQuota(weekly(0, 84), NOW).state, 'on_pace');
  assert.equal(forecastQuota(weekly(100, 84), NOW).state, 'used_up');
  assert.equal(forecastQuota(weekly(5, 167), NOW).state, 'unknown', 'an hour into the week says nothing yet');
  assert.equal(forecastQuota({ usedPercent: 40, resetsAtMs: null, durationHours: 168 }, NOW).state, 'unknown');
  assert.equal(forecastQuota({ usedPercent: 40, resetsAtMs: NOW + HOUR, durationHours: null }, NOW).state, 'unknown');
  assert.equal(forecastQuota(weekly(40, -1), NOW).state, 'unknown', 'a reset already passed');
});

test('the limit shown is the one that stops work first', () => {
  const calm = { usedPercent: 70, resetsAtMs: NOW + 10 * HOUR, durationHours: 168 };
  const racing = { usedPercent: 50, resetsAtMs: NOW + 4 * HOUR, durationHours: 5 };
  const spent = { usedPercent: 100, resetsAtMs: NOW + 2 * HOUR, durationHours: 5 };
  const spentLonger = { usedPercent: 100, resetsAtMs: NOW + 50 * HOUR, durationHours: 168 };
  assert.equal(tightestWindow([], NOW), null);
  assert.equal(tightestWindow([racing, calm], NOW).window, racing);
  assert.equal(tightestWindow([racing, calm, spent], NOW).window, spent);
  assert.equal(tightestWindow([spent, spentLonger], NOW).window, spentLonger, 'work waits for the last reset');
  assert.equal(tightestWindow([{ ...calm, usedPercent: 10 }, calm], NOW).window, calm);
});

test('merges land in the hour they happened, and outside the range in none', () => {
  const start = NOW - 3 * HOUR;
  const hours = mergesByHour([{ at: start, prefix: 'A' }, { at: start + HOUR - 1, prefix: 'B' }, { at: NOW - 1, prefix: 'A' }, { at: start - 1, prefix: 'A' }, { at: NOW, prefix: 'A' }], start, 3);
  assert.deepEqual(hours.map((hour) => hour.total), [2, 0, 1]);
  assert.deepEqual(hours[0].counts, { A: 1, B: 1 });
});

test('counts and lengths of time read as words', () => {
  assert.deepEqual([countWord(0), countWord(9), countWord(12)], ['No', 'Nine', '12']);
  assert.deepEqual([0, 5 / 60, 1, 2.5, 15, 47.5, 48, 51].map((hours) => shortTime(hours * HOUR)), ['now', '5m', '1h', '2h 30m', '15h', '47h', '2d', '2d 3h']);
});
