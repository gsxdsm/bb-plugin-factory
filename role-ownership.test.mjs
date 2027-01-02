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
  projectRoleDraft,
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

function checkDraft(d, depth) {
  const proj = projectRoleDraft(d);
  const expectedRows = proj.rows;
  const res = packRoleDraft(d);
  if (!res.ok) {
    assert.ok(Number.isInteger(res.index));
    assert.ok(typeof res.error === 'string' && res.error.length > 0);
    if (expectedRows.length && expectedRows.length <= 8) {
      const role = proj.role;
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
  const expectedRun = s.off ? proj.role : expectedRows[0];
  assert.ok(eq(run, tuple(expectedRun).map((v, i) => (s.off && i === 3 ? null : v))));
  if (depth === 0) assert.deepEqual(s.entries, d.base.entries);
  if (d.base.entries === null) {
    const nextBuiltin = d.base.agentRole
      ? defaultChain(d.base.agentRole, s.role.provider).map((e) => e.provider)
      : d.base.builtin;
    const nullGot = decode({ role: s.role, entries: null, builtin: nextBuiltin, off: s.off });
    const nullRun = s.off ? tuple(s.role) : nullGot[0];
    const nullFits = nullGot.length === expectedRows.length
      && nullGot.every((g, i) => eq(g, tuple(expectedRows[i])))
      && eq(nullRun, tuple(expectedRun).map((v, i) => (s.off && i === 3 ? null : v)));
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
            const k = JSON.stringify([t.active, t.rows, t.custom]);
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

test('round 8 literal cases: single owner for Shadow custom ID (off separate active, on lower/absent, explicit objects, move+edit)', () => {
  const shadow = row(a, 'opus', 'high', null, 'custom-sec-v1');
  const shadowBareObj = { provider: a, model: 'opus', reasoningLevel: 'high' };
  const openShadow = (entries, off, role = shadow) =>
    openRoleDraft({ role, entries, builtin: [a], off, agentRole: 'shadow' });
  const run = (entries, off, ...ops) => {
    let d = openShadow(entries, off);
    for (const op of ops) d = editRoleDraft(d, op);
    return { draft: d, packed: packRoleDraft(d) };
  };

  // Off, [codex, claude-code]: clearing ID via -1 or row 1 must succeed and clear role.custom.
  for (const idx of [-1, 1]) {
    const { packed } = run([c, a], true, ['custom', idx, null]);
    assert.equal(packed.ok, true, `off clear custom via ${idx} failed: ${packed.ok ? '' : packed.error}`);
    assert.equal(packed.stored.role.custom, null);
    assert.deepEqual(packed.stored.entries, [c, a]);
    assert.deepEqual(decode(packed.stored)[1], [a, 'opus', 'high', null, null]);
  }

  // Off, [codex, claude-code]: changing Runs now provider drops/discloses custom ID and retains old row as object.
  {
    const { packed } = run([c, a], true, ['provider', -1, c]);
    assert.equal(packed.ok, true, `off active provider failed: ${packed.ok ? '' : packed.error}`);
    assert.deepEqual(packed.stored.role, row(c));
    assert.deepEqual(packed.stored.entries, [c, shadowBareObj]);
  }

  // Off, [codex, claude-code]: changing Runs now model keeps bare ref following Runs now (with custom ID).
  {
    const { packed } = run([c, a], true, ['model', -1, 'sonnet']);
    assert.equal(packed.ok, true, `off active model failed: ${packed.ok ? '' : packed.error}`);
    assert.deepEqual(packed.stored.role, row(a, 'sonnet', 'high', null, 'custom-sec-v1'));
    assert.deepEqual(packed.stored.entries, [c, a]);
    assert.deepEqual(decode(packed.stored)[1], [a, 'sonnet', 'high', null, 'custom-sec-v1']);
  }

  // Off, [codex, claude-code]: changing Runs now reasoning level keeps bare ref following Runs now (with custom ID).
  {
    const { packed } = run([c, a], true, ['reasoningLevel', -1, 'low']);
    assert.equal(packed.ok, true, `off active level failed: ${packed.ok ? '' : packed.error}`);
    assert.deepEqual(packed.stored.role, row(a, 'opus', 'low', null, 'custom-sec-v1'));
    assert.deepEqual(packed.stored.entries, [c, a]);
    assert.deepEqual(decode(packed.stored)[1], [a, 'opus', 'low', null, 'custom-sec-v1']);
  }

  // Off, [codex, claude-code]: moving lower bare ref to row 0 preserves identity; active still runs and ref still follows.
  {
    const { packed } = run([c, a], true, ['move', 1, 0], ['model', -1, 'sonnet']);
    assert.equal(packed.ok, true, `off move+active model failed: ${packed.ok ? '' : packed.error}`);
    assert.deepEqual(packed.stored.role, row(a, 'sonnet', 'high', null, 'custom-sec-v1'));
    assert.deepEqual(packed.stored.entries, [a, c]);
    assert.deepEqual(decode(packed.stored)[0], [a, 'sonnet', 'high', null, 'custom-sec-v1']);
  }

  // Off, [codex, claude-code]: independently editing lower row detaches it from Runs now (no custom copy).
  {
    const { packed } = run([c, a], true, ['model', 1, 'sonnet']);
    assert.equal(packed.ok, true, `off lower model failed: ${packed.ok ? '' : packed.error}`);
    assert.deepEqual(packed.stored.role, shadow);
    assert.deepEqual(decode(packed.stored)[1], [a, 'sonnet', 'high', null, null]);
  }

  // Off, [codex, {claude-code, opus, high}]: explicit object is NEVER an untouched bare ref.
  {
    const { packed } = run([c, shadowBareObj], true, ['model', -1, 'sonnet']);
    assert.equal(packed.ok, true, `off explicit obj active model failed: ${packed.ok ? '' : packed.error}`);
    assert.deepEqual(packed.stored.role, row(a, 'sonnet', 'high', null, 'custom-sec-v1'));
    assert.deepEqual(packed.stored.entries, [c, shadowBareObj]);
    assert.deepEqual(decode(packed.stored)[1], [a, 'opus', 'high', null, null]);
  }

  // On, [codex, claude-code]: clearing lower ID MUST save role.custom = null (not silently retain old ID).
  for (const idx of [0, 1]) {
    const { packed } = run([c, a], false, ['custom', idx, null]);
    assert.equal(packed.ok, true, `on clear lower custom via ${idx} failed: ${packed.ok ? '' : packed.error}`);
    assert.equal(packed.stored.role.custom, null, `on clear lower custom via ${idx} kept old ID`);
    assert.deepEqual(packed.stored.entries, [c, a]);
  }

  // On, [codex, claude-code]: setting lower ID updates dormant role without promoting it.
  {
    const { packed } = run([c, a], false, ['custom', 1, 'custom-sec-v2']);
    assert.equal(packed.ok, true);
    assert.deepEqual(packed.stored.role, row(a, 'opus', 'high', null, 'custom-sec-v2'));
    assert.deepEqual(packed.stored.entries, [c, a]);
  }

  // On, [codex] (role provider absent): clearing or setting custom ID updates dormant role without copying to row 0.
  {
    const cleared = run([c], false, ['custom', 0, null]);
    assert.equal(cleared.packed.ok, true);
    assert.equal(cleared.packed.stored.role.custom, null);
    assert.deepEqual(cleared.packed.stored.entries, [c]);
    const updated = run([c], false, ['custom', 0, 'custom-sec-v2']);
    assert.equal(updated.packed.ok, true);
    assert.deepEqual(updated.packed.stored.role, row(a, 'opus', 'high', null, 'custom-sec-v2'));
    assert.deepEqual(updated.packed.stored.entries, [c]);
    assert.deepEqual(decode(updated.packed.stored)[0], [c, null, null, null, null]);
  }

  // On, [claude-code, {claude-code, opus, high}]: explicit duplicate object never gets custom ID.
  {
    const d = openShadow([a, shadowBareObj], false);
    const p = packRoleDraft(d);
    assert.equal(p.ok, true);
    assert.deepEqual(decode(p.stored), [
      [a, 'opus', 'high', null, 'custom-sec-v1'],
      [a, 'opus', 'high', null, null],
    ]);
  }

  // Off, [codex, claude-code], move then edit lower model: detaches cleanly; Runs now keeps custom ID.
  {
    const { packed } = run([c, a], true, ['move', 1, 0], ['model', 0, 'sonnet']);
    assert.equal(packed.ok, true);
    assert.deepEqual(packed.stored.role, shadow);
    assert.deepEqual(decode(packed.stored)[0], [a, 'sonnet', 'high', null, null]);
  }

  // Off, [codex, claude-code], add then remove preserves identity and custom ID.
  {
    const { packed } = run([c, a], true, ['add', 2, x], ['remove', 2], ['model', -1, 'sonnet']);
    assert.equal(packed.ok, true);
    assert.deepEqual(packed.stored.role, row(a, 'sonnet', 'high', null, 'custom-sec-v1'));
    assert.deepEqual(packed.stored.entries, [c, a]);
  }

  // Round 9 (Reviewer 2 #1): editing a lower row that follows Runs now starts from what the row shows.
  {
    const followed = editRoleDraft(openShadow([c, a], true), ['model', -1, 'sonnet']);
    assert.deepEqual(projectRoleDraft(followed).rows[1], {
      provider: a, model: 'sonnet', reasoningLevel: 'high', quotaSource: null, custom: 'custom-sec-v1', followsRole: true,
    });

    // Level edit keeps sonnet (never flips back to opus); detached object drops custom on that row only while role keeps it.
    const byLevel = packRoleDraft(editRoleDraft(followed, ['reasoningLevel', 1, 'low']));
    assert.equal(byLevel.ok, true);
    assert.deepEqual(byLevel.stored.role, row(a, 'sonnet', 'high', null, 'custom-sec-v1'));
    assert.deepEqual(byLevel.stored.entries, [c, { provider: a, model: 'sonnet', reasoningLevel: 'low' }]);
    assert.equal(byLevel.projection.rows[1].custom, null);

    // Quota source edit keeps sonnet and high.
    const byQuota = packRoleDraft(editRoleDraft(followed, ['quotaSource', 1, c]));
    assert.equal(byQuota.ok, true);
    assert.deepEqual(byQuota.stored.role, row(a, 'sonnet', 'high', null, 'custom-sec-v1'));
    assert.deepEqual(byQuota.stored.entries, [c, { provider: a, model: 'sonnet', reasoningLevel: 'high', quotaSource: c }]);

    // Provider edit resets provider-bound fields cleanly without touching Runs now.
    const byProv = packRoleDraft(editRoleDraft(followed, ['provider', 1, g]));
    assert.equal(byProv.ok, true);
    assert.deepEqual(byProv.stored.role, row(a, 'sonnet', 'high', null, 'custom-sec-v1'));
    assert.deepEqual(byProv.stored.entries, [c, g]);

    // Model edit changes only row 1; Runs now keeps sonnet/high/custom-sec-v1.
    const byModel = packRoleDraft(editRoleDraft(followed, ['model', 1, 'opus']));
    assert.equal(byModel.ok, true);
    assert.deepEqual(byModel.stored.role, row(a, 'sonnet', 'high', null, 'custom-sec-v1'));
    assert.deepEqual(byModel.stored.entries, [c, { provider: a, model: 'opus', reasoningLevel: 'high' }]);

    // Move up preserves following state; editing level there keeps sonnet.
    const movedUp = editRoleDraft(followed, ['move', 1, 0]);
    assert.equal(projectRoleDraft(movedUp).rows[0].model, 'sonnet');
    const movedThenLevel = packRoleDraft(editRoleDraft(movedUp, ['reasoningLevel', 0, 'low']));
    assert.equal(movedThenLevel.ok, true);
    assert.deepEqual(movedThenLevel.stored.entries, [{ provider: a, model: 'sonnet', reasoningLevel: 'low' }, c]);

    // Move up then back down (undo) preserves sonnet/high/custom-sec-v1 following state.
    const bounced = packRoleDraft(editRoleDraft(movedUp, ['move', 0, 1]));
    assert.equal(bounced.ok, true);
    assert.deepEqual(bounced.stored.role, row(a, 'sonnet', 'high', null, 'custom-sec-v1'));
    assert.deepEqual(bounced.stored.entries, [c, a]);
    assert.deepEqual(bounced.projection.rows[1].custom, 'custom-sec-v1');
  }
});

test('round 8 QA matrix: Shadow custom ID across on/off x position x bare/explicit x duplicates x single/pair/triple edits', () => {
  const shadowSet = row(a, 'opus', 'high', null, 'custom-sec-v1');
  const shadowUnset = row(a, 'opus', 'high', null, null);
  const shadowModelOnly = row(a, 'opus', null, null, 'custom-sec-v1');
  const shadowLevelOnly = row(a, null, 'high', null, 'custom-sec-v1');
  const sameObj = { provider: a, model: 'opus', reasoningLevel: 'high' };
  const diffObj = { provider: a, model: 'sonnet', reasoningLevel: 'low' };
  const quotaObj = { provider: a, model: 'opus', reasoningLevel: 'high', quotaSource: 'spent-src' };

  const cases = [
    // first, later, absent; bare vs explicit same/diff; duplicates; model-only; level-only; quotaSource; no-list
    [shadowSet, [a, c]],
    [shadowSet, [c, a]],
    [shadowSet, [c]],
    [shadowSet, [c, sameObj]],
    [shadowSet, [c, diffObj]],
    [shadowSet, [sameObj, c]],
    [shadowSet, [diffObj, c]],
    [shadowSet, [a, sameObj]],
    [shadowSet, [sameObj, a]],
    [shadowSet, [a, diffObj]],
    [shadowSet, [a, quotaObj]],
    [shadowSet, [c, quotaObj]],
    [shadowSet, null],
    [shadowUnset, [c, a]],
    [shadowUnset, [a, c]],
    [shadowUnset, [c]],
    [shadowUnset, null],
    [shadowModelOnly, [c, a]],
    [shadowModelOnly, [a, c]],
    [shadowLevelOnly, [c, a]],
    [shadowLevelOnly, [a, c]],
  ];

  let checked = 0;
  for (const [role, entries] of cases) {
    for (const off of [false, true]) {
      const start = openRoleDraft({ role, entries, builtin: [a], off, agentRole: 'shadow' });
      const customTarget = start.active ? -1 : 0;
      const singleOps = [
        ['custom', customTarget, null],
        ['custom', customTarget, 'custom-sec-v2'],
        ...(start.active ? [
          ['provider', -1, c],
          ['provider', -1, g],
          ['model', -1, 'sonnet'],
          ['reasoningLevel', -1, 'low'],
          ['default', -1],
        ] : []),
        ...start.rows.flatMap((r, i) => [
          ...(i > 0 ? [['move', i, i - 1]] : []),
          ...(i + 1 < start.rows.length ? [['move', i, i + 1]] : []),
          ['remove', i],
          ['model', i, r.model === 'sonnet' ? 'opus' : 'sonnet'],
          ['reasoningLevel', i, r.reasoningLevel === 'low' ? 'high' : 'low'],
          ['provider', i, r.provider === c ? g : c],
          ['default', i],
        ]),
        ['add', start.rows.length, x],
      ];

      // 1-step checks + round-trip via buildDraftApplyPayload
      for (const op of singleOps) {
        const d1 = editRoleDraft(start, op);
        const p1 = packRoleDraft(d1);
        checked += 1;
        if (op[0] === 'custom' && op[2] === null) {
          assert.equal(p1.ok, true, `clear custom failed (off=${off}, entries=${JSON.stringify(entries)}, role=${JSON.stringify(role)}): ${p1.ok ? '' : p1.error}`);
          assert.equal(p1.stored.role.custom, null, `clear custom kept ID (off=${off}, entries=${JSON.stringify(entries)})`);
        }
        if (op[0] === 'custom' && op[2] === 'custom-sec-v2') {
          assert.equal(p1.ok, true, `set custom failed (off=${off}, entries=${JSON.stringify(entries)}): ${p1.ok ? '' : p1.error}`);
          assert.equal(p1.stored.role.custom, 'custom-sec-v2');
          assert.equal(p1.stored.role.provider, start.base.role.provider, 'custom-only edit must not promote/change provider');
        }
        if (p1.ok) {
          const reopened = openRoleDraft({ ...p1.stored, agentRole: 'shadow' });
          assert.deepEqual(reopened.rows.map(tuple), decode(p1.stored));
          const ch = draftChoice(reopened);
          assert.ok(ch);
          assert.deepEqual(
            p1.stored.off ? tuple(p1.stored.role) : tuple(ch),
            p1.stored.off ? tuple(p1.stored.role) : decode(p1.stored)[0],
          );
          // For off + separate active: same-provider Runs now model/level edits must succeed when bare ref has model/level or null
          if (start.active && (op[0] === 'model' || op[0] === 'reasoningLevel') && op[1] === -1) {
            assert.equal(p1.stored.role.custom, start.base.role.custom);
          }
        }
      }

      // Key pair & triple checks: move->edit, edit->move, add->remove->custom, clear->set->clear
      if (start.rows.length === 2) {
        const moveThenEdit = editRoleDraft(editRoleDraft(start, ['move', 1, 0]), ['model', 0, 'sonnet']);
        const mte = packRoleDraft(moveThenEdit);
        checked += 1;
        if (start.active) {
          // Moving untouched bare ref or non-ref then editing it must never touch Runs now
          assert.equal(mte.ok, true, `move->edit failed (off=${off}, entries=${JSON.stringify(entries)}): ${mte.ok ? '' : mte.error}`);
          assert.deepEqual(mte.stored.role, start.base.role);
        }

        const editThenMove = editRoleDraft(editRoleDraft(start, ['model', 1, 'sonnet']), ['move', 1, 0]);
        const etm = packRoleDraft(editThenMove);
        checked += 1;
        if (start.active) {
          assert.equal(etm.ok, true, `edit->move failed (off=${off}, entries=${JSON.stringify(entries)}): ${etm.ok ? '' : etm.error}`);
          assert.deepEqual(etm.stored.role, start.base.role);
        }

        const addRemoveClear = editRoleDraft(
          editRoleDraft(editRoleDraft(start, ['add', 2, x]), ['remove', 2]),
          ['custom', customTarget, null],
        );
        const arc = packRoleDraft(addRemoveClear);
        checked += 1;
        assert.equal(arc.ok, true, `add->remove->clear failed (off=${off}, entries=${JSON.stringify(entries)}): ${arc.ok ? '' : arc.error}`);
        assert.equal(arc.stored.role.custom, null);

        // Undo of move: bounce back restores role, entries, custom ID, and implicit null list
        const bounce = packRoleDraft(editRoleDraft(editRoleDraft(start, ['move', 0, 1]), ['move', 1, 0]));
        checked += 1;
        assert.equal(bounce.ok, true);
        assert.deepEqual(bounce.stored.role, start.base.role);
        assert.deepEqual(bounce.stored.entries, start.base.entries);
      }

      // Check off + separate active Runs now model/level edits MUST succeed on every bare/explicit/absent case
      if (start.active) {
        for (const op of [['model', -1, 'sonnet'], ['reasoningLevel', -1, 'low']]) {
          const r = packRoleDraft(editRoleDraft(start, op));
          checked += 1;
          assert.equal(r.ok, true, `off active ${op[0]} failed (entries=${JSON.stringify(entries)}, role=${JSON.stringify(role)}): ${r.ok ? '' : r.error}`);
          assert.equal(r.stored.role.custom, role.custom);
        }
        const rep = packRoleDraft(editRoleDraft(start, ['provider', -1, c]));
        checked += 1;
        const origRef = start.rows.find((r) => r.provider === role.provider);
        const losesModelOnlyLevel = role.model === null && role.reasoningLevel !== null && entries !== null && entries.includes(role.provider);
        const becomesDuplicateObj = (() => {
          if (entries === null) return false;
          const seenObj = new Set();
          for (const r of start.rows) {
            if (r.provider === role.provider && r.model !== null) {
              const k = JSON.stringify([r.provider, r.model, r.reasoningLevel, r.quotaSource]);
              if (seenObj.has(k)) return true;
              seenObj.add(k);
            }
          }
          return false;
        })();
        if (losesModelOnlyLevel) {
          assert.equal(rep.ok, false);
          assert.ok(origRef);
        } else if (becomesDuplicateObj) {
          assert.equal(rep.ok, false);
          assert.match(rep.error, /duplicate row/i);
        } else {
          assert.equal(rep.ok, true, `off active provider replace failed (entries=${JSON.stringify(entries)}, role=${JSON.stringify(role)}): ${rep.ok ? '' : rep.error}`);
          assert.equal(rep.stored.role.provider, c);
          assert.equal(rep.stored.role.custom, null);
        }
      }
    }
  }
  assert.ok(checked > 400, `expected broad round 8 matrix coverage, got ${checked}`);
});

test('SF-50 #2: Shadow with no initial custom ID retains custom ID entered after provider change and clears previous custom ID on provider switch', () => {
  // Open Shadow with no custom ID, switch provider a -> g, then enter a custom ID for g.
  const start = openRoleDraft({
    role: row(a, null, null, null, null),
    entries: [a],
    builtin: [a],
    off: false,
    agentRole: 'shadow',
  });
  const switched = editRoleDraft(start, ['provider', 0, g]);
  const entered = editRoleDraft(switched, ['custom', -1, 'custom-g-v1']);
  const proj = projectRoleDraft(entered);
  assert.equal(proj.customDisabled, false);
  assert.equal(proj.custom, 'custom-g-v1');
  const packed = packRoleDraft(entered);
  assert.equal(packed.ok, true, packed.ok ? '' : packed.error);
  assert.equal(packed.stored.role.provider, g);
  assert.equal(packed.stored.role.custom, 'custom-g-v1');

  // Switching provider again clears the custom ID typed for the previous provider.
  const switchedAgain = editRoleDraft(entered, ['provider', 0, c]);
  const projAgain = projectRoleDraft(switchedAgain);
  assert.equal(projAgain.custom, null);
  const packedAgain = packRoleDraft(switchedAgain);
  assert.equal(packedAgain.ok, true, packedAgain.ok ? '' : packedAgain.error);
  assert.equal(packedAgain.stored.role.provider, c);
  assert.equal(packedAgain.stored.role.custom, null);

  // Changing a lower fallback row's provider does not clear the custom ID typed for row 1.
  const withFallback = openRoleDraft({
    role: row(a, null, null, null, null),
    entries: [a, g],
    builtin: [a, g],
    off: false,
    agentRole: 'shadow',
  });
  const typedForA = editRoleDraft(withFallback, ['custom', -1, 'custom-a-v1']);
  const changedRow2 = editRoleDraft(typedForA, ['provider', 1, c]);
  assert.equal(projectRoleDraft(changedRow2).custom, 'custom-a-v1');

  // Round 1 (SF-50 #2): move and remove that change the running provider MUST clear a typed custom ID (fallback on and off).
  for (const off of [false, true]) {
    const draft = openRoleDraft({
      role: row(a, null, null, null, null),
      entries: [a, c],
      builtin: [a, c],
      off,
      agentRole: 'shadow',
    });
    const typed = editRoleDraft(draft, ['custom', -1, 'claude-custom-id']);
    assert.equal(projectRoleDraft(typed).custom, 'claude-custom-id');

    const moved = editRoleDraft(typed, ['move', 1, 0]);
    assert.equal(projectRoleDraft(moved).role.provider, c);
    assert.equal(projectRoleDraft(moved).custom, null, `move must clear typed custom ID (off=${off})`);
    const packedMove = packRoleDraft(moved);
    assert.equal(packedMove.ok, true, packedMove.ok ? '' : packedMove.error);
    assert.equal(packedMove.stored.role.custom, null);

    const removed = editRoleDraft(typed, ['remove', 0]);
    assert.equal(projectRoleDraft(removed).role.provider, c);
    assert.equal(projectRoleDraft(removed).custom, null, `remove must clear typed custom ID (off=${off})`);
    const packedRemove = packRoleDraft(removed);
    assert.equal(packedRemove.ok, true, packedRemove.ok ? '' : packedRemove.error);
    assert.equal(packedRemove.stored.role.custom, null);
  }
});
