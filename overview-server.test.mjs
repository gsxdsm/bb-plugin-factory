import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createFakePluginHost, makeThreadResponse } from '@get-bb/plugin-sdk/testing';

// Run the plugin's bundler-style TypeScript imports using Node's type stripping.
registerHooks({ resolve(specifier, context, next) {
  return next(specifier.startsWith('./') && !/\.[a-z]+$/.test(specifier) ? `${specifier}.ts` : specifier, context);
} });
const { default: plugin } = await import('./server.ts');
const { createFactoryStorage } = await import('./factory-storage.ts');

const HOUR = 60 * 60_000;
const ago = (hours) => new Date(Date.now() - hours * HOUR).toISOString();
const SHA = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

const task = (number, status, over = {}) => ({ id: `id-${number}`, key: `APP-${number}`, projectId: 'tracker', title: `Task ${number}`, description: '', status, priority: 'none', position: 0, labelIds: [], createdAt: '', updatedAt: '', ...over });
const agent = (threadId, role, number, over = {}) => ({ threadId, role, taskKey: number === null ? null : `APP-${number}`, providerId: 'codex', createdAt: ago(1), pr: null, ...over });
const review = (role, verdict = 'approve', sha = SHA) => ({ role, threadId: `thr_${role}`, sha, verdict, at: ago(1) });
const pr = (number, over = {}) => ({
  number: 100 + number, url: `https://example.org/${100 + number}`, taskKey: `APP-${number}`, branch: `b${number}`, headSha: SHA, isDraft: false, state: 'open', deep: false,
  reviews: [review('review1'), review('security')], scans: [], readyRequested: true, openedAt: ago(5), approvedNotifiedSha: SHA, ...over,
});

/** A factory named APP, with the tasks, threads and comments a test can change as it goes. */
async function fixture(t, { tasks = [], threads = [], comments = {}, initial = {}, more = [], settings = {}, running = [], limits = [], usage, providerStates, fail = {} } = {}) {
  const state = { tasks, threads, comments, fail, sent: [], notices: [], posted: [] };
  const { bb, harness } = createFakePluginHost({
    pluginId: 'desvio', settings: { superviseAgents: true, ...settings },
    sdk: {
      hosts: { list: async () => [{ id: 'host_a', name: 'Studio', status: 'connected', lifecycle: { phase: 'ready' } }, { id: 'host_b', name: 'Cloud', status: 'connected', lifecycle: { phase: 'ready' } }] },
      projects: { get: async () => ({ name: 'App', gitRemoteUrl: null, sources: [{ hostId: 'host_a', isDefault: true, path: '/app' }] }) },
      providers: { models: async () => ({ modelLoadError: null, models: [], selectedOnlyModels: [] }) },
      system: {
        usageLimits: async () => { if (usage === undefined) throw new Error('no usage'); return usage; },
        providerStates: async () => ({ providers: providerStates ?? [] }),
      },
      threads: {
        get: async ({ threadId }) => makeThreadResponse({ id: threadId }),
        list: async ({ offset = 0, projectId, threadIds }) => {
          if (state.fail.threads) throw new Error('bb unavailable');
          return offset > 0 || projectId !== 'proj_app' ? [] : state.threads.filter((thread) => threadIds === undefined || threadIds.includes(thread.id)).map(({ asks, ...thread }) => ({ ...makeThreadResponse({ status: 'active', environmentHostId: 'host_a', ...thread }), hasPendingInteraction: asks !== undefined }));
        },
        listRunning: async () => running,
        send: async (args) => { if (state.fail.send) throw new Error('offline'); state.sent.push(args); return {}; },
        events: { list: async ({ threadId }) => {
          const asks = state.threads.find((thread) => thread.id === threadId)?.asks;
          return asks === undefined ? [] : [{ seq: 1, type: 'system/interaction/lifecycle', createdAt: Date.now(), data: { interaction: { id: 'i', status: 'pending', payload: { title: asks } } } }];
        } },
      },
      plugins: { callRpc: async ({ pluginId, method, input }) => {
        if (pluginId === 'concurrency-limit') return { hosts: limits };
        if (pluginId === 'push-notifications') { state.notices.push(input); return {}; }
        if (method === 'listTasks') { if (state.fail.tasks) throw new Error('tasks unavailable'); return { tasks: input.projectId === 'tracker' ? state.tasks : [] }; }
        if (method === 'getTaskByKey') return { task: state.tasks.find((entry) => entry.key === input.taskKey) ?? null };
        if (method === 'getTask') return { task: state.tasks.find((entry) => entry.id === input.taskId) ?? null };
        if (method === 'listComments') return { comments: (state.comments[input.taskId] ?? []).map((body, index) => ({ id: `c${index}`, kind: 'agent', authorName: 'Lead', threadId: null, body, createdAt: ago(10 - index) })) };
        if (method === 'createComment') { state.posted.push(input); return { comment: { id: 'c', kind: 'system', authorName: 'Factory', threadId: null, body: input.body, createdAt: '' } }; }
        if (method === 'updateTask') {
          const entry = state.tasks.find((candidate) => candidate.id === input.taskId);
          entry.labelIds = input.labelIds;
          return { ok: true, task: entry };
        }
        throw new Error(`Unexpected call: ${pluginId} ${method}`);
      } },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  await bb.storage.kv.set('agents-migrated', true);
  const factory = { prefix: 'APP', name: 'App', bbProjectId: 'proj_app', trackerProjectId: 'tracker', blockedLabelId: 'blocked', leadThreadId: 'thr_lead', createdAt: ago(100), prs: [], plans: [], repo: 'owner/app', archivedAt: null, agents: [], ...initial };
  for (const record of [factory, ...more.map((over) => ({ ...factory, agents: [], prs: [], trackerProjectId: 'other', bbProjectId: 'proj_other', ...over }))]) await bb.storage.kv.set(`factory:${record.prefix}`, record);
  await plugin(bb);
  const rpc = (method, input) => harness.behavior.callRpc(method, input);
  const overview = async () => rpc('factory_overview', { since: Date.now() - 24 * HOUR });
  const app = async () => (await overview()).factories.find((entry) => entry.prefix === 'APP');
  const cli = (args, threadId) => harness.behavior.runCli(args, threadId === undefined ? undefined : { threadId });
  return { bb, harness, state, rpc, overview, app, cli, marks: () => createFactoryStorage(bb.storage, (value) => value).marks('APP') };
}
const row = (factory, number) => factory.tasks.find((entry) => entry.key === `APP-${number}`);
const needs = (factory) => factory.needs.map((need) => [need.kind, need.taskKey]);

test('one summary covers every factory that is not archived, oldest first, with each task at one stop', async (t) => {
  const { overview } = await fixture(t, {
    tasks: [task(1, 'backlog'), task(2, 'in_progress'), task(3, 'in_review'), task(4, 'done'), task(5, 'canceled'), task(6, 'todo', { description: 'Depends on: APP-4' })],
    threads: [{ id: 'thr_b2' }, { id: 'thr_idle', status: 'idle' }, { id: 'thr_stranger' }, { id: 'thr_writer' }],
    initial: { agents: [agent('thr_b2', 'build', 2), agent('thr_idle', 'plan', 1), agent('thr_writer', 'scenarios', 2)], prs: [pr(3)] },
    more: [{ prefix: 'NEW', name: 'Newer', createdAt: ago(1) }, { prefix: 'GONE', name: 'Gone', archivedAt: ago(1) }, { prefix: 'OLD', name: 'Older', createdAt: ago(500) }],
  });
  const { factories } = await overview();
  assert.deepEqual(factories.map((entry) => entry.prefix), ['OLD', 'APP', 'NEW']);
  const app = factories[1];
  assert.deepEqual(app.tasks.map((entry) => [entry.key, entry.stage]), [['APP-1', 'backlog'], ['APP-2', 'building'], ['APP-3', 'merging'], ['APP-6', 'waiting']]);
  assert.deepEqual(app.agents.map((entry) => [entry.threadId, entry.role, entry.machineId]), [['thr_b2', 'Builder', 'host_a']], 'never the Scenario writer, whose thread holds the scenarios');
  assert.deepEqual(needs(app), [['merge', 'APP-3'], ['start', 'APP-6']]);
  assert.ok(JSON.stringify(factories).length < 6000, 'a summary stays small');
});

test('what cannot be read is null, not zero, and the rest still loads', async (t) => {
  const { state, app, overview } = await fixture(t, { tasks: [task(3, 'in_review')], initial: { agents: [agent('thr_b', 'build', 3)], prs: [pr(3)] } });
  state.fail = { tasks: true, threads: true };
  const broken = await app();
  assert.equal(broken.tasks, null);
  assert.equal(broken.agents, null);
  assert.deepEqual(broken.prs.map((entry) => entry.title), ['Pull request #103']);
  assert.deepEqual((await overview()).machines, [{ id: 'host_a', name: 'Studio', used: 0, limit: null }]);
});

test('a pull request says who it waits on and how each check stands', async (t) => {
  const { app } = await fixture(t, {
    tasks: [1, 2, 3, 4].map((number) => task(number, 'in_review')),
    threads: [{ id: 'thr_qa' }, { id: 'thr_build' }],
    initial: {
      evidenceContract: true,
      agents: [agent('thr_qa', 'qa', 2), agent('thr_build', 'build', 3)],
      prs: [
        pr(1, { deep: true, isDraft: true, openedAt: ago(9), reviews: [review('review1'), review('review2', 'approve', OLD)] }),
        pr(2, { isDraft: true, openedAt: ago(8) }),
        pr(3, { isDraft: true, openedAt: ago(7), qa: { verdict: 'fail', threadId: 'thr_q', sha: SHA.slice(0, 7), at: ago(1) } }),
        pr(4, { openedAt: ago(6), qa: { verdict: 'pass', threadId: 'thr_q', sha: SHA, at: ago(1) } }),
      ],
    },
  });
  const { prs } = await app();
  assert.deepEqual(prs.map((entry) => [entry.taskKey, entry.who, entry.what]), [
    ['APP-1', 'Reviewer 2 and Security', 'reviewing'],
    ['APP-2', 'QA', 'first check'],
    ['APP-3', 'Builder', 'fixing what QA found'],
    ['APP-4', 'You', 'ready to merge'],
  ], 'oldest first');
  assert.deepEqual(prs.map((entry) => entry.checks), [
    { review1: 'pass', review2: 'working', security: 'none', qa: 'none' },
    { review1: 'pass', review2: 'off', security: 'pass', qa: 'working' },
    { review1: 'pass', review2: 'off', security: 'pass', qa: 'fail' },
    { review1: 'pass', review2: 'off', security: 'pass', qa: 'pass' },
  ]);
});

test('questions come from waiting agents, and are not counted as work', async (t) => {
  const { app } = await fixture(t, {
    tasks: [task(1, 'in_progress')],
    threads: [{ id: 'thr_lead', asks: 'Which color?' }, { id: 'thr_b1', asks: 'Keep the old name?' }],
    initial: { agents: [agent('thr_lead', 'lead', null), agent('thr_b1', 'build', 1)] },
  });
  const factory = await app();
  assert.deepEqual(factory.agents, []);
  assert.deepEqual(factory.needs.map(({ kind, taskKey, detail, threadId }) => [kind, taskKey, detail, threadId]), [
    ['question', null, 'Lead asks: Which color?', 'thr_lead'],
    ['question', 'APP-1', 'Builder asks: Keep the old name?', 'thr_b1'],
  ]);
});

test('Start tells the Lead once, and the task leaves the list until it is clear nothing started', async (t) => {
  const fx = await fixture(t, { tasks: [task(1, 'done'), task(2, 'todo', { description: 'Depends on: APP-1' }), task(3, 'todo'), task(4, 'todo', { description: 'Depends on: APP-3' })] });
  assert.deepEqual(needs(await fx.app()), [['start', 'APP-2']]);
  const both = await Promise.allSettled([fx.rpc('task_start', { taskKey: 'APP-2' }), fx.rpc('task_start', { taskKey: 'app-2' })]);
  assert.deepEqual(both.map((result) => result.status), ['fulfilled', 'rejected'], 'a double tap sends one message');
  assert.match(both[1].reason.message, /already has your go/);
  assert.equal(fx.state.sent.length, 1);
  assert.equal(fx.state.sent[0].threadId, 'thr_lead');
  assert.match(fx.state.sent[0].input[0].text, /^\[factory\] Start was pressed on the Factory page for APP-2 .*usual track, plan, design, QA and review steps all apply/);
  assert.equal(fx.state.notices.length, 1, 'the person hears about it, in case an agent made the call');
  assert.deepEqual(needs(await fx.app()), []);
  assert.equal(row(await fx.app(), 2).note, 'You said go. The Lead starts it next');
  for (const key of ['APP-3', 'APP-4', 'APP-1']) await assert.rejects(fx.rpc('task_start', { taskKey: key }), /isn't waiting for a go/, key);
  fx.bb.storage.database().prepare("UPDATE factory_marks SET at = ? WHERE kind = 'start'").run(ago(3));
  assert.deepEqual(needs(await fx.app()), [['start', 'APP-2']]);
  await fx.rpc('task_start', { taskKey: 'APP-2' });
  assert.equal(fx.state.sent.length, 2);
});

test('Start changes nothing when the Lead cannot be reached, there is none, or another plugin asks', async (t) => {
  const tasks = () => [task(1, 'done'), task(2, 'todo', { description: 'Depends on: APP-1' })];
  const fx = await fixture(t, { tasks: tasks(), fail: { send: true } });
  await assert.rejects(fx.rpc('task_start', { taskKey: 'APP-2' }), /couldn't be reached/);
  assert.deepEqual(needs(await fx.app()), [['start', 'APP-2']], 'still on the list');
  await assert.rejects(fx.harness.behavior.callRpc('task_start', { taskKey: 'APP-2' }, { experimental_caller: { kind: 'plugin', pluginId: 'other' } }), /Only the Factory page/);
  const leadless = await fixture(t, { tasks: tasks(), initial: { leadThreadId: null } });
  await assert.rejects(leadless.rpc('task_start', { taskKey: 'APP-2' }), /has no Lead/);
});

test('a pause is the person\'s: only the Lead or they record it, an agent\'s block keeps it, and Resume ends it', async (t) => {
  const fx = await fixture(t, { tasks: [task(1, 'in_progress'), task(2, 'in_progress')], initial: { agents: [agent('thr_lead', 'lead', null), agent('thr_b1', 'build', 1)] } });
  assert.notEqual((await fx.cli(['block', 'APP-1', '--reason', 'wait', '--paused'], 'thr_b1')).exitCode, 0);
  assert.equal((await fx.cli(['block', 'APP-1', '--reason', 'After the   trip', '--paused'], 'thr_lead')).exitCode, 0);
  assert.equal((await fx.cli(['block', 'APP-1', '--reason', 'no quota'], 'thr_b1')).exitCode, 0);
  assert.equal((await fx.cli(['block', 'APP-2', '--reason', 'needs a key'], 'thr_lead')).exitCode, 0);
  const factory = await fx.app();
  assert.deepEqual(factory.needs.map((need) => [need.kind, need.taskKey, need.detail]), [['paused', 'APP-1', 'After the trip']]);
  assert.equal(row(factory, 2).note, 'On hold: needs a key');
  await assert.rejects(fx.rpc('task_resume', { taskKey: 'APP-2' }), /isn't paused/);
  assert.deepEqual(await fx.rpc('task_resume', { taskKey: 'APP-1' }), { leadTold: true });
  assert.deepEqual(fx.state.tasks[0].labelIds, []);
  assert.match(fx.state.sent.at(-1).input[0].text, /Resume was pressed on the Factory page for APP-1/);
  assert.deepEqual(needs(await fx.app()), []);
  // A later block by an agent isn't the person's old pause.
  await fx.cli(['block', 'APP-1', '--reason', 'no quota'], 'thr_b1');
  assert.deepEqual([needs(await fx.app()), row(await fx.app(), 1).note], [[], 'On hold: no quota']);
});

test('Resume says when the Lead could not be told', async (t) => {
  const fx = await fixture(t, { tasks: [task(1, 'in_progress')] });
  await fx.cli(['block', 'APP-1', '--reason', 'later', '--paused']);
  fx.state.fail = { send: true };
  assert.deepEqual(await fx.rpc('task_resume', { taskKey: 'APP-1' }), { leadTold: false });
  assert.deepEqual(fx.state.tasks[0].labelIds, []);
});

test('moving a card to Blocked is the person\'s pause, and a block from before this was recorded shows its comment', async (t) => {
  const fx = await fixture(t, { tasks: [task(1, 'todo'), task(2, 'todo', { labelIds: ['blocked'] })], comments: { 'id-2': ['**Blocked:** first', '**Blocked:** the newer reason', 'Unrelated'] } });
  assert.equal(row(await fx.app(), 2).note, 'On hold: the newer reason');
  await fx.rpc('task_move', { prefix: 'APP', taskId: 'id-1', column: 'blocked' });
  assert.deepEqual(needs(await fx.app()), [['paused', 'APP-1']]);
  await fx.rpc('task_move', { prefix: 'APP', taskId: 'id-1', column: 'todo' });
  assert.deepEqual(needs(await fx.app()), []);
  assert.deepEqual(fx.marks(), []);
});

const exploration = (number, over = {}) => ({ taskKey: `APP-${number}`, threadId: `thr_e${number}`, round: `r${number}`, candidate: 1, of: 1, approach: null, startedAt: ago(5), timeboxMinutes: 45, ownWorktree: true, reportCommentId: 'c1', recommendation: 'build', reportedAt: ago(4), ...over });
test('a report leaves the list once decided: by hand, by a new track, or by a Builder after it', async (t) => {
  const fx = await fixture(t, {
    tasks: [1, 2, 3, 4, 5].map((number) => task(number, 'in_progress')),
    initial: {
      tracksEnabled: true, tracks: { 'APP-1': 'explore', 'APP-2': 'direct', 'APP-3': 'explore', 'APP-4': 'explore' },
      explorations: [exploration(1), exploration(2), exploration(3), exploration(4, { reportCommentId: null, reportedAt: null, recommendation: null })],
      agents: [agent('thr_b3', 'build', 3, { createdAt: ago(2) })],
      closeAdvice: { 'APP-5': { role: 'plan', threadId: 'thr_p', commentId: 'c9', at: ago(1) } },
    },
  });
  const before = await fx.app();
  assert.deepEqual(before.needs.map((need) => [need.kind, need.taskKey, need.detail]), [['report', 'APP-1', 'Report says: build it'], ['report', 'APP-5', 'The Planner suggests closing it']]);
  await fx.rpc('task_report_decided', { taskKey: 'APP-1' });
  await fx.rpc('task_report_decided', { taskKey: 'APP-5' });
  assert.deepEqual(needs(await fx.app()), []);
  await assert.rejects(fx.rpc('task_report_decided', { taskKey: 'APP-4' }), /no report/);
  assert.equal(fx.state.sent.length, 0, 'hiding a report tells no agent anything');
});

test('went live: the Lead records merged tasks with the commit, and all of them or none', async (t) => {
  const fx = await fixture(t, {
    tasks: [1, 2, 3].map((number) => task(number, 'done')),
    initial: { agents: [agent('thr_lead', 'lead', null), agent('thr_b1', 'build', 1)], prs: [pr(1, { state: 'merged', mergedAt: ago(2) }), pr(2, { state: 'merged', mergedAt: ago(1) }), pr(3)] },
  });
  const empty = await fx.app();
  assert.equal(empty.live, null, 'nothing recorded is not the same as nothing live');
  assert.deepEqual(empty.merged.map((entry) => entry.taskKey), ['APP-2', 'APP-1']);
  for (const [args, threadId] of [[['live', 'APP-1', '--sha', 'abc1234'], 'thr_b1'], [['live', 'APP-1', '--sha', 'main'], 'thr_lead'], [['live', 'APP-1', 'APP-3', '--sha', 'abc1234'], 'thr_lead']]) {
    assert.notEqual((await fx.cli(args, threadId)).exitCode, 0, args.join(' '));
  }
  assert.deepEqual(fx.marks(), []);
  const recorded = await fx.cli(['live', 'APP-1,APP-2', '--sha', 'abc1234'], 'thr_lead');
  assert.equal(recorded.stdout, 'Recorded as live: APP-1 (PR #101), APP-2 (PR #102).');
  assert.deepEqual((await fx.app()).live.map((entry) => entry.taskKey).sort(), ['APP-1', 'APP-2']);
});

test('went live: recording a task again keeps its first day and commit', async (t) => {
  const first = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: first });
  const fx = await fixture(t, {
    tasks: [1, 2].map((number) => task(number, 'done')),
    initial: { prs: [pr(1, { state: 'merged', mergedAt: ago(2) }), pr(2, { state: 'merged', mergedAt: ago(1) })] },
  });
  const day = async (from) => (await fx.rpc('factory_overview_day', { start: from - HOUR, end: from + HOUR, before: from - 25 * HOUR })).factories[0].live.map((entry) => [entry.taskKey, entry.at]);
  await fx.cli(['live', 'APP-1', '--sha', 'abc1234'], 'thr_lead');
  assert.deepEqual(await day(first), [['APP-1', first]]);

  const next = first + 24 * HOUR;
  t.mock.timers.setTime(next);
  const again = await fx.cli(['live', 'APP-1', 'APP-2', '--sha', 'def5678'], 'thr_lead');
  assert.equal(again.exitCode, 0);
  assert.equal(again.stdout, `Recorded as live: APP-2 (PR #102).\nAlready recorded, so left as it was: APP-1 (PR #101, ${new Date(first).toISOString()}, commit abc1234).`);
  assert.deepEqual(await day(first), [['APP-1', first]], 'the first day keeps its list');
  assert.deepEqual(await day(next), [['APP-2', next]], 'and the next day counts only what is new');
  assert.equal(fx.marks().find((mark) => mark.ref === '101').payload.sha, 'abc1234');

  const repeat = await fx.cli(['live', 'APP-1', '--sha', 'def5678'], 'thr_lead');
  assert.equal(repeat.exitCode, 0, 'repeating the command is safe');
  assert.match(repeat.stdout, /^Already recorded, so left as it was: APP-1/);
});

test('went live: a record left by an earlier factory does not stop a new one', async (t) => {
  const fx = await fixture(t, { tasks: [task(1, 'done')], initial: { prs: [pr(1, { state: 'merged', mergedAt: ago(2) })] } });
  createFactoryStorage(fx.bb.storage, (value) => value).putMark('APP', 'live', '101', { taskKey: 'APP-1', sha: 'abc1234' }, ago(200));
  assert.equal((await fx.cli(['live', 'APP-1', '--sha', 'def5678'], 'thr_lead')).stdout, 'Recorded as live: APP-1 (PR #101).');
  assert.deepEqual((await fx.app()).live.map((entry) => entry.taskKey), ['APP-1']);
});

test('a day counts its own merges and hours, and compares with the day before', async (t) => {
  const start = Date.now() - 24 * HOUR;
  const at = (hours) => new Date(start + hours * HOUR).toISOString();
  const fx = await fixture(t, { tasks: [task(1, 'done')], initial: { prs: [
    pr(1, { state: 'merged', openedAt: at(1), mergedAt: at(2), readyAt: at(1.5) }),
    pr(2, { state: 'merged', openedAt: at(-3), mergedAt: at(-2), readyAt: at(-1) }),
    pr(3, { state: 'merged', openedAt: at(-60), mergedAt: at(-50) }),
  ] } });
  const storage = createFactoryStorage(fx.bb.storage, (value) => value);
  const turn = (endSeq, role, from, to) => ({ threadId: 'thr_x', endSeq, prefix: 'APP', taskKey: 'APP-1', role, providerId: 'codex', model: null, reasoning: null, outcome: 'completed', error: null, startedAt: start + from * HOUR, endedAt: start + to * HOUR, tokensTotal: null, tokensCached: null, tokensOutput: null });
  storage.appendRuns('thr_x', [turn(1, 'build', -1, 2), turn(2, 'qa', 3, 4), turn(3, 'qa', -5, -4)], { lastSeq: 3, usageSeq: 0, tokensTotal: 0, tokensCached: 0, tokensOutput: 0 });
  const day = (await fx.rpc('factory_overview_day', { start, end: start + 23 * HOUR, before: start - 24 * HOUR })).factories[0];
  assert.deepEqual(day.merged.map((entry) => [entry.taskKey, entry.title]), [['APP-1', 'Task 1']]);
  assert.equal(day.mergedBefore, 1);
  assert.deepEqual(day.hours, [{ role: 'build', label: 'Builder', ms: 2 * HOUR }, { role: 'qa', label: 'QA', ms: HOUR }], 'a turn across midnight counts only its part of the day');
  assert.equal(Math.round(day.pace.readyMs.median / 60_000), 30);
  assert.equal(Math.round(day.paceBefore.readyMs.median / 60_000), 120);
  await assert.rejects(fx.rpc('factory_overview_day', { start, end: start, before: start - HOUR }));
  await assert.rejects(fx.rpc('factory_overview_day', { start, end: start + 72 * HOUR, before: start - HOUR }));
});

test('machines show the places in use and the limit, and say when neither can be read', async (t) => {
  const { overview } = await fixture(t, {
    tasks: [task(1, 'in_progress')], threads: [{ id: 'thr_b1', environmentHostId: 'host_b' }], initial: { agents: [agent('thr_b1', 'build', 1)] },
    running: [{ id: 'thr_b1', hostId: 'host_b' }, { id: 'thr_other', hostId: 'host_b' }], limits: [{ id: 'host_b', effectiveLimit: 8 }],
  });
  assert.deepEqual((await overview()).machines, [{ id: 'host_a', name: 'Studio', used: 0, limit: null }, { id: 'host_b', name: 'Cloud', used: 2, limit: 8 }]);
});

test('quota: the limit that stops work first, when it runs out, and what cannot be read', async (t) => {
  const now = Date.now();
  const window = (label, usedPercent, hours) => ({ label, usedPercent, resetsAt: new Date(now + hours * HOUR).toISOString() });
  const { rpc } = await fixture(t, {
    usage: { codex: { status: 'ok', accountEmail: 'a@example.org', windows: [window('Weekly limit', 60, 84), window('5 hour limit', 10, 4)] } },
    providerStates: [{ providerId: 'codex', displayName: 'Codex', status: 'ready' }, { providerId: 'claude-code', displayName: 'Claude Code', status: 'unauthenticated' }],
  });
  const { providers } = await rpc('factory_overview_quota', null);
  const codex = providers.find((entry) => entry.name === 'Codex');
  assert.deepEqual([codex?.remaining, codex?.limit, codex?.state], [40, 'weekly limit', 'runs_out'], JSON.stringify(providers));
  assert.equal(Math.round((codex.runsOutAt - now) / HOUR), 56);
  const claude = providers.find((entry) => entry.name === 'Claude Code');
  assert.deepEqual([claude?.remaining, claude?.state], [null, 'signed_out']);
  assert.doesNotMatch(JSON.stringify(providers), /example\.org/, 'no account names');
});

test('the task dialog loads one task without the board', async (t) => {
  const { rpc } = await fixture(t, { tasks: [task(1, 'in_progress'), task(2, 'todo')], threads: [{ id: 'thr_b1' }, { id: 'thr_w' }], initial: { agents: [agent('thr_b1', 'build', 1), agent('thr_w', 'scenarios', 1), agent('thr_b2', 'build', 2)] } });
  const card = await rpc('factory_task', { taskId: 'id-1' });
  assert.deepEqual([card.prefix, card.task.key, card.agents.map((entry) => entry.threadId), card.liveThreads.map((entry) => entry.id)], ['APP', 'APP-1', ['thr_b1'], ['thr_b1']]);
});

test('deleting a factory deletes its marks, and marks older than a factory are not its own', async (t) => {
  const fx = await fixture(t, { tasks: [task(1, 'todo', { labelIds: ['blocked'] })] });
  const storage = createFactoryStorage(fx.bb.storage, (value) => value);
  storage.putMark('APP', 'hold', 'APP-1', { reason: 'from an earlier factory', paused: true }, ago(200));
  assert.deepEqual(needs(await fx.app()), []);
  await storage.remove('APP');
  assert.deepEqual(storage.marks('APP'), []);
});
