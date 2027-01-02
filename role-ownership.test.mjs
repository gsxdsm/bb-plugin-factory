import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('./') && !/\.[a-z]+$/.test(specifier)) {
    return next(`${specifier}.ts`, context);
  }
  return next(specifier, context);
} });

const { defaultChain } = await import('./routing.ts');
const {
  buildDraftApplyPayload,
  draftChoice,
  editRoleDraft,
  openRoleDraft,
  packRoleDraft,
  row,
} = await import('./role-ownership.ts');

const c = 'codex';
const a = 'claude-code';
const g = 'acp-antigravity';
const x = 'acp-cursor';
const models = { [c]: ['gpt-5', 'gpt-5-max'], [a]: ['opus', 'sonnet'], [g]: ['gemini-4'], [x]: ['cursor-model'] };
const providers = Object.keys(models);
const pin = row(c, 'gpt-5-max', 'high');
const opus = row(a, 'opus', 'high');
const obj = { provider: c, model: 'gpt-5' };
const builtin = [c, a, x];

const tuple = (r) => [r.provider, r.model, r.reasoningLevel, r.quotaSource, r.custom];
const eq = (p, q) => p.every((v, i) => v === q[i]);
function decode(s) {
  const r = s.role;
  return (s.entries ?? (s.off ? [r.provider] : s.builtin)).map((e) =>
    typeof e === 'string'
      ? (e === r.provider ? tuple(r) : [e, null, null, null, null])
      : [e.provider, e.model, e.reasoningLevel ?? null, e.quotaSource ?? null, null]);
}

function* edits(d) {
  const n = d.rows.length;
  if (n < 8) for (const p of providers) yield ['add', n, p];
  for (let i = d.active ? -1 : 0; i < n; i++) {
    const r = i < 0 ? d.active : d.rows[i];
    if (i >= 0) {
      yield ['remove', i];
      if (i > 0) yield ['move', i, i - 1];
      if (i + 1 < n) yield ['move', i, i + 1];
      for (const s of [null, r.provider, 'other-source']) {
        if (s !== r.quotaSource) yield ['quotaSource', i, s];
      }
    }
    for (const p of providers) if (p !== r.provider) yield ['provider', i, p];
    for (const m of models[r.provider] ?? ['model']) if (m !== r.model) yield ['model', i, m];
    for (const l of [null, 'low', 'high']) if (l !== r.reasoningLevel) yield ['reasoningLevel', i, l];
    yield ['default', i];
  }
}

function expectedRowsForPack(d) {
  const clearMovedFirstCustom = d.active === null && d.base.rows[0]?.custom != null;
  return clearMovedFirstCustom
    ? d.rows.map((r, i) => (i > 0 && r.custom !== null ? { ...r, custom: null } : r))
    : d.rows;
}

function checkDraft(d, depth) {
  const expectedRows = expectedRowsForPack(d);
  const res = packRoleDraft(d);
  if (!res.ok) {
    assert.ok(Number.isInteger(res.index));
    assert.ok(typeof res.error === 'string' && res.error.length > 0);
    if (expectedRows.length && expectedRows.length <= 8) {
      const role = !d.base.off && eq(tuple(expectedRows[0]), tuple(d.base.rows[0]).map((v, i) => (i === 3 ? expectedRows[0].quotaSource : v)))
        ? d.base.role
        : (d.active ?? expectedRows[0]);
      const possible = expectedRows.every((r) => {
        const bare = r.provider === role.provider
          ? [role.provider, role.model, role.reasoningLevel, null, role.custom]
          : [r.provider, null, null, null, null];
        const capacity = Number(eq(tuple(r), bare)) + Number(r.model !== null && r.custom === null);
        return expectedRows.filter((t) => eq(tuple(r), tuple(t))).length <= capacity;
      });
      assert.ok(!possible, `false refusal at depth ${depth}: ${res.error}`);
    }
    return false;
  }
  const s = res.stored;
  const got = decode(s);
  assert.equal(got.length, expectedRows.length);
  for (let i = 0; i < got.length; i++) assert.ok(eq(got[i], tuple(expectedRows[i])));
  const run = s.off ? tuple(s.role) : got[0];
  assert.ok(eq(run, tuple(d.active ?? expectedRows[0]).map((v, i) => (s.off && i === 3 ? null : v))));
  if (depth === 0) assert.deepEqual(s.entries, d.base.entries);
  if (d.base.entries === null) {
    const nextBuiltin = d.base.agentRole
      ? defaultChain(d.base.agentRole, s.role.provider).map((e) => e.provider)
      : d.base.builtin;
    const nullGot = decode({ role: s.role, entries: null, builtin: nextBuiltin, off: s.off });
    const nullRun = s.off ? tuple(s.role) : nullGot[0];
    const nullFits = nullGot.length === expectedRows.length
      && nullGot.every((g, i) => eq(g, tuple(expectedRows[i])))
      && eq(nullRun, tuple(d.active ?? expectedRows[0]).map((v, i) => (s.off && i === 3 ? null : v)));
    if (nullFits) {
      assert.equal(s.entries, null, `expected entries to remain null at depth ${depth} (role=${d.base.agentRole ?? 'generic'})`);
    }
  }
  return true;
}

function exactUndo(op, draft) {
  const [kind, i, value] = op;
  if (kind === 'move') return ['move', value, i];
  if (kind === 'add') return ['remove', i];
  const before = i < 0 ? draft.active : draft.rows[i];
  if (!before) return null;
  if (kind === 'provider') {
    return before.model === null && before.reasoningLevel === null && before.quotaSource === null && before.custom === null
      ? ['provider', i, before.provider]
      : null;
  }
  if (kind === 'model' || kind === 'reasoningLevel' || kind === 'quotaSource' || kind === 'custom') {
    return [kind, i, before[kind]];
  }
  return null;
}

// Fast bounded generator from Planner's check-rows.mjs: initial states × depths 0..2 (~1-2s).
test('role-ownership generator: open -> edit -> pack matches independent decoder and feasibility check (depth 0..2)', () => {
  const fixtures = [
    [row('pi', 'glm'), [{ provider: 'pi', model: 'glm', quotaSource: 'spent-src' }, c], builtin, undefined],
    [pin, [c, obj], builtin, undefined], [pin, [obj, c], builtin, undefined], [pin, [obj, a], builtin, undefined],
    [pin, [c, a], builtin, undefined], [pin, null, builtin, 'build'],
    [pin, [{ ...obj, model: pin.model }, a], builtin, undefined], [pin, [{ ...obj, reasoningLevel: 'low', quotaSource: c }, a], builtin, undefined],
    [opus, [a, c], builtin, undefined], [opus, [c, a], builtin, undefined], [opus, null, [a, c, x], 'lead'],
    [opus, builtin, builtin, undefined],
    [row(c, null, 'high'), null, builtin, 'build'], [row(c, null, 'high'), [c, a], builtin, undefined],
    [row(a, null, 'high'), [c, a, x], builtin, undefined], [row(c), builtin, builtin, undefined],
    [row(g, 'gemini-4', 'low'), [c, a], builtin, undefined],
    [row(a, 'opus', 'high', null, 'custom-sec-v1'), [a, c], [a], 'shadow'],
    [row(a, 'opus', 'high', null, 'custom-sec-v1'), [c, a], [a], 'shadow'],
    [row(c, 'gpt-5'), null, [c], 'designreview'],
    [row(a, 'opus'), null, [a], 'scenarios'],
    [row(a, 'opus'), null, [a], 'explore'],
    [pin, [c, a, x, 'acp-opencode', 'acp-omp', 'p6', 'p7', 'p8'], builtin, undefined],
  ];
  let saved = 0;
  let rejected = 0;
  for (const [role, entries, roleBuiltin, agentRole] of fixtures) {
    for (const off of [false, true]) {
      const start = openRoleDraft({ role, entries, builtin: roleBuiltin, off, ...(agentRole ? { agentRole } : {}) });
      // Round 6 invariant: every invertible edit followed by its exact undo restores every row, active, and packed state.
      for (const op of edits(start)) {
        const undo = exactUndo(op, start);
        if (!undo) continue;
        const undone = editRoleDraft(editRoleDraft(start, op), undo);
        assert.deepEqual(undone.rows.map(tuple), start.rows.map(tuple), `undo changed rows for ${JSON.stringify(op)} (off=${off})`);
        assert.deepEqual(undone.active ? tuple(undone.active) : null, start.active ? tuple(start.active) : null, `undo changed active for ${JSON.stringify(op)} (off=${off})`);
        const repacked = packRoleDraft(undone);
        assert.equal(repacked.ok, true, `undo failed pack for ${JSON.stringify(op)}`);
        assert.deepEqual(repacked.stored.role, start.base.role);
        assert.deepEqual(repacked.stored.entries, start.base.entries);
      }
      let frontier = [start];
      for (let depth = 0; depth <= 2; depth++) {
        const next = new Map();
        for (const draft of frontier) {
          if (checkDraft(draft, depth)) saved += 1;
          else rejected += 1;
          if (depth === 2) continue;
          for (const op of edits(draft)) {
            const t = editRoleDraft(draft, op);
            const k = JSON.stringify([t.active, t.rows]);
            if (!next.has(k)) next.set(k, t);
          }
        }
        frontier = next.values();
      }
    }
  }
  assert.ok(saved > 1000 && rejected > 1000, `expected broad coverage, got saved=${saved} rejected=${rejected}`);
});

test('role-ownership literal review cases (rounds 2-4): reorder, inactive edits, off first-choice, shadow custom, move-then-edit, source preservation', () => {
  const scenario = (role, entries, off, ...ops) => {
    let d = openRoleDraft({ role, entries, builtin, off });
    for (const op of ops) d = editRoleDraft(d, op);
    return packRoleDraft(d);
  };
  const up = ['move', 1, 0];
  const max = { provider: c, model: 'gpt-5-max', reasoningLevel: 'high' };

  for (const off of [false, true]) {
    // R1-1 (round 4): move object same-provider up preserves gpt-5-max
    const reorder = scenario(pin, [c, obj], off, up);
    assert.equal(reorder.ok, true);
    assert.deepEqual(reorder.stored.entries, [obj, max]);
    assert.equal(reorder.stored.role.model, 'gpt-5');

    // Adding a bare default codex beside pinned object refuses clearly naming row 3
    const addDup = scenario(pin, [obj, a], off, ['add', 2, c]);
    assert.equal(addDup.ok, false);
    assert.equal(addDup.index, 2);

    // R1-4 (round 4), R5-2 & R6-1: Shadow editing reasoning keeps custom-sec-v1;
    // moving off first place clears on pack; moving up then back down restores custom-sec-v1;
    // lower-row custom model survives adding / adding+removing a row.
    const shadow = row(a, 'opus', 'high', null, 'custom-sec-v1');
    const shEdit = scenario(shadow, [a, c], off, ['reasoningLevel', 0, 'low']);
    assert.equal(shEdit.ok, true);
    assert.deepEqual(shEdit.stored.role, { ...shadow, reasoningLevel: 'low' });
    const shMove = scenario(shadow, [a, c], off, up);
    assert.equal(shMove.ok, true);
    assert.deepEqual(shMove.stored.role, row(c));
    assert.deepEqual(decode(shMove.stored)[1], [a, 'opus', 'high', null, null]);
    const shBounce = scenario(shadow, [a, c], off, up, ['move', 0, 1]);
    assert.equal(shBounce.ok, true);
    assert.deepEqual(shBounce.stored.role, shadow);
    assert.deepEqual(shBounce.stored.entries, [a, c]);
    const shAdd = scenario(shadow, [c, a], off, ['add', 2, x]);
    assert.equal(shAdd.ok, true);
    assert.deepEqual(shAdd.stored.role, shadow);
    assert.deepEqual(shAdd.stored.entries, [c, a, x]);
    const shAddRemove = scenario(shadow, [c, a], off, ['add', 2, x], ['remove', 2]);
    assert.equal(shAddRemove.ok, true);
    assert.deepEqual(shAddRemove.stored.role, shadow);
    assert.deepEqual(shAddRemove.stored.entries, [c, a]);
    // Same-provider move off first place also clears custom-sec-v1
    const shSame = openRoleDraft({ role: shadow, entries: [a, { provider: a, model: 'sonnet' }], builtin: [a], off, agentRole: 'shadow' });
    const shSameMoved = packRoleDraft(editRoleDraft(shSame, up));
    assert.equal(shSameMoved.ok, true);
    assert.equal(shSameMoved.stored.role.custom, null);
    assert.equal(shSameMoved.stored.role.model, 'sonnet');
    assert.deepEqual(decode(shSameMoved.stored)[1], [a, 'opus', 'high', null, null]);

    // R2 (round 4): move codex up, then edit claude-code row to sonnet / low / default
    for (const [action, m, l] of [[['model', 1, 'sonnet'], 'sonnet', 'high'], [['reasoningLevel', 1, 'low'], 'opus', 'low'], [['default', 1], null, null]]) {
      const result = scenario(opus, [a, c], off, up, action);
      assert.equal(result.ok, true);
      assert.deepEqual(result.stored.role, row(c));
      assert.deepEqual(decode(result.stored)[1], [a, m, l, null, null]);
    }

    // R2 (round 4): swap row 2 to Antigravity gemini-4 leaves role opus intact
    const swap = scenario(opus, [c, a], off, ['provider', 1, g], ['model', 1, 'gemini-4']);
    assert.equal(swap.ok, true);
    assert.deepEqual(swap.stored.role, opus);
    assert.deepEqual(decode(swap.stored)[1], [g, 'gemini-4', null, null, null]);

    // R1-1 (round 3): deliberate default clears model on bare saved list
    assert.equal(scenario(pin, [c, a], off, ['default', 0]).stored.role.model, null);
    // R1-1 / R2-B (round 3): reasoning-only survives removing fallback
    assert.equal(scenario(row(c, null, 'high'), [c, a], off, ['remove', 1]).stored.role.reasoningLevel, 'high');
  }

  // R1-1 (round 4): changing reasoning level of row 1 object in [{codex, gpt-5}, 'codex'] preserves gpt-5-max
  const levelEdit = scenario(pin, [obj, c], false, ['reasoningLevel', 0, 'low']);
  assert.equal(levelEdit.ok, true);
  assert.deepEqual(levelEdit.stored.entries, [{ ...obj, reasoningLevel: 'low' }, max]);

  // R1-2 (round 4): off editing inactive row leaves active role opus untouched
  const inactive = scenario(opus, [c, a], true, ['model', 1, 'sonnet']);
  assert.equal(inactive.ok, true);
  assert.deepEqual(inactive.stored.role, opus);
  assert.deepEqual(decode(inactive.stored)[1], [a, 'sonnet', 'high', null, null]);

  // R1-3 (round 4): off without separate active row — move/remove row 1 updates the running role
  for (const op of [up, ['remove', 0]]) {
    assert.deepEqual(scenario(pin, [c, a], true, op).stored.role, row(a));
    // With separate active row — move/remove row 1 leaves active role intact
    assert.deepEqual(scenario(opus, [c, a], true, op).stored.role, opus);
  }

  // Explicit "Its default model" preserves quotaSource and refuses until cleared
  for (const off of [false, true]) {
    const pi = row('pi', 'glm');
    const raw = [{ provider: 'pi', model: 'glm', quotaSource: 'spent-src' }, c];
    const changed = editRoleDraft(openRoleDraft({ role: pi, entries: raw, builtin, off }), ['default', 0]);
    assert.equal(changed.rows[0].quotaSource, 'spent-src');
    const refused = packRoleDraft(changed);
    assert.equal(refused.ok, false);
    assert.equal(refused.index, 0);
    assert.match(refused.error, /quota source/i);
    const cleared = packRoleDraft(editRoleDraft(changed, ['quotaSource', 0, null]));
    assert.equal(cleared.ok, true);
    assert.deepEqual(cleared.stored.entries, ['pi', c]);
  }

  // R5-1: model-only, reasoning-only, and provider-only edits with no saved list keep entries: null
  for (const agentRole of ['designreview', 'scenarios', 'comparison', 'explore', 'design', 'security', 'shadow', 'build']) {
    for (const off of [false, true]) {
      const startRole = agentRole === 'build' ? row(c, 'gpt-5') : row(c, 'gpt-5');
      const roleBuiltin = defaultChain(agentRole, c).map((e) => e.provider);
      const d = openRoleDraft({ role: startRole, entries: null, builtin: roleBuiltin, off, agentRole });
      const byModel = packRoleDraft(editRoleDraft(d, ['model', 0, 'gpt-5-max']));
      assert.equal(byModel.ok, true);
      assert.equal(byModel.stored.entries, null, `${agentRole} off=${off} model-only must keep entries: null`);
      const byLevel = packRoleDraft(editRoleDraft(d, ['reasoningLevel', 0, 'high']));
      assert.equal(byLevel.ok, true);
      assert.equal(byLevel.stored.entries, null, `${agentRole} off=${off} reasoning-only must keep entries: null`);
      if (agentRole !== 'build') {
        const byProv = packRoleDraft(editRoleDraft(d, ['provider', 0, a]));
        assert.equal(byProv.ok, true);
        assert.equal(byProv.stored.entries, null, `${agentRole} off=${off} provider-only must keep entries: null`);
      }
    }
  }

  // Actionable error wording checks
  const zeroRows = packRoleDraft(editRoleDraft(openRoleDraft({ role: pin, entries: [c], builtin, off: false }), ['remove', 0]));
  assert.equal(zeroRows.ok, false);
  assert.equal(zeroRows.error, 'Add at least one provider.');
  const nineRows = packRoleDraft(editRoleDraft(openRoleDraft({ role: pin, entries: [c, a, x, 'p4', 'p5', 'p6', 'p7', 'p8'], builtin, off: false }), ['add', 8, 'p9']));
  assert.equal(nineRows.ok, false);
  assert.match(nineRows.error, /at most 8 providers/i);

  // Payload carries independent draft values
  const d = openRoleDraft({ role: opus, entries: [a, c], builtin, off: false });
  const built = buildDraftApplyPayload(d, { role: 'build' });
  assert.equal(built.ok, true);
  assert.equal(built.payload.draftRows.length, 2);
});
