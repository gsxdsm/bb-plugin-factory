import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('./') && !/\.[a-z]+$/.test(specifier)) {
    return next(`${specifier}.ts`, context);
  }
  return next(specifier, context);
} });

const {
  addDraftListRow,
  buildRoleSavePayload,
  createRoleDraftState,
  editDraftListRow,
  editSeparateActiveRow,
  moveDraftListRow,
  projectRoleDraft,
  reconcileExplicitRoleEdit,
  removeDraftListRow,
} = await import('./role-ownership.ts');
const { normalizeChainEntry } = await import('./routing.ts');

const toEntries = (raw) => raw.map((e) => (typeof e === 'string' ? { provider: e } : { ...e }));

test('role-ownership pure matrix: projection, no-op, clear, change, remove, reorder across policies and shapes', () => {
  const policies = ['off', 'balanced'];
  const roleShapes = [
    { name: 'unpinned', exec: { providerId: 'codex', model: null, reasoningLevel: null } },
    { name: 'model+effort', exec: { providerId: 'codex', model: 'gpt-5-max', reasoningLevel: 'high' } },
    { name: 'effort-only', exec: { providerId: 'codex', model: null, reasoningLevel: 'high' } },
    { name: 'later-provider-pinned', exec: { providerId: 'claude-code', model: 'opus', reasoningLevel: 'high' } },
    { name: 'absent-provider-pinned', exec: { providerId: 'acp-antigravity', model: 'gem', reasoningLevel: 'low' } },
  ];
  const lists = [
    { name: 'builtin', raw: null, eff: ['codex', 'claude-code', 'acp-cursor'] },
    { name: 'bare-saved', raw: ['codex', 'claude-code', 'acp-cursor'], eff: ['codex', 'claude-code', 'acp-cursor'] },
    { name: 'object-same-diff-model', raw: [{ provider: 'codex', model: 'gpt-5', reasoningLevel: 'low', quotaSource: 'codex' }, 'claude-code'], eff: [{ provider: 'codex', model: 'gpt-5', reasoningLevel: 'low', quotaSource: 'codex' }, 'claude-code'] },
    { name: 'object-equal-no-effort', raw: [{ provider: 'codex', model: 'gpt-5-max' }, 'claude-code'], eff: [{ provider: 'codex', model: 'gpt-5-max' }, 'claude-code'] },
    { name: 'mixed-bare-and-object', raw: [{ provider: 'codex', model: 'gpt-5' }, 'codex', 'claude-code'], eff: [{ provider: 'codex', model: 'gpt-5' }, 'codex', 'claude-code'] },
    { name: 'full-8', raw: ['codex', 'claude-code', 'acp-cursor', 'acp-opencode', 'acp-omp', 'p6', 'p7', 'p8'], eff: ['codex', 'claude-code', 'acp-cursor', 'acp-opencode', 'acp-omp', 'p6', 'p7', 'p8'] },
  ];

  let checked = 0;
  for (const policy of policies) {
    for (const r of roleShapes) {
      for (const l of lists) {
        const state = createRoleDraftState({
          role: 'build',
          roleExec: r.exec,
          rawEntries: l.raw,
          effectiveChain: l.eff,
          quotaPolicy: policy,
        });
        const label = `${policy} / ${r.name} / ${l.name}`;

        // 1. Projection invariants
        if (policy === 'off') {
          const listToCheck = l.raw ?? [r.exec.providerId];
          assert.equal(state.listRows.length, listToCheck.length, `${label}: raw list count preserved`);
          if (state.activeRow !== null) {
            assert.equal(state.activeRow.separateActiveRow, true, label);
            assert.equal(state.activeRow.originalIndex, -1, label);
            assert.equal(state.activeRow.model, r.exec.model, label);
            assert.equal(state.activeRow.reasoningLevel, r.exec.reasoningLevel, label);
            assert.ok(state.listRows.every((row) => row.inactive), `${label}: all list rows inactive behind separate active row`);
          } else {
            assert.equal(state.listRows[0].inactive, false, label);
            assert.ok(state.listRows.slice(1).every((row) => row.inactive), label);
          }
        } else {
          assert.equal(state.activeRow, null, label);
          assert.ok(state.listRows.every((row) => !row.inactive), label);
        }

        // Object entries NEVER inherit roster effort; every bare matching provider DOES inherit role model+level.
        for (const row of state.listRows) {
          if (row.origin === 'object') {
            assert.equal(row.model, row.raw.model, `${label}: object owns model`);
            assert.equal(row.reasoningLevel, row.raw.reasoningLevel ?? null, `${label}: object never overlays roster effort`);
            assert.equal(row.quotaSource, row.raw.quotaSource ?? null, `${label}: object owns quotaSource`);
          } else if (row.origin === 'role-bare') {
            assert.equal(row.model, r.exec.model, `${label}: matching bare row inherits role model`);
            assert.equal(row.reasoningLevel, r.exec.reasoningLevel, `${label}: matching bare row inherits role level`);
          } else {
            assert.equal(row.model, null, `${label}: non-matching bare row stays default`);
            assert.equal(row.reasoningLevel, null, `${label}: non-matching bare row stays default`);
          }
        }

        // 2. Removing the last row never changes the role tuple when length >= 2 (tail edit).
        if (state.listRows.length >= 2) {
          const tailRemoved = removeDraftListRow(state, state.listRows.length - 1);
          const payload = buildRoleSavePayload(tailRemoved);
          assert.deepEqual(
            { providerId: payload.providerId, model: payload.model, reasoningLevel: payload.reasoningLevel },
            r.exec,
            `${label}: tail remove must leave role tuple untouched`,
          );
          if (payload.entries) {
            const reconciled = reconcileExplicitRoleEdit({
              role: 'build',
              currentExec: r.exec,
              currentCustomModel: null,
              currentEntries: l.raw ? toEntries(l.raw) : null,
              incomingExec: { providerId: payload.providerId, model: payload.model, reasoningLevel: payload.reasoningLevel },
              incomingEntries: toEntries(payload.entries),
              incomingCustomModel: { present: false, value: null },
            });
            assert.equal(reconciled.ok, true, `${label}: tail remove reconciles cleanly`);
            assert.deepEqual(reconciled.exec, r.exec, `${label}: reconciled exec unchanged`);
          }
        }

        // 3. Reordering below index 0 leaves the role tuple untouched.
        if (state.listRows.length >= 3) {
          const movedTail = moveDraftListRow(state, 2, -1);
          const payload = buildRoleSavePayload(movedTail);
          assert.deepEqual(
            { providerId: payload.providerId, model: payload.model, reasoningLevel: payload.reasoningLevel },
            r.exec,
            `${label}: tail reorder must leave role tuple untouched`,
          );
        }

        // 4. Separate active row edit under off never touches the inactive saved list.
        if (state.activeRow !== null && l.raw !== null) {
          const editedActive = editSeparateActiveRow(state, { model: 'new-model', reasoningLevel: 'medium' });
          const payload = buildRoleSavePayload(editedActive);
          assert.equal(payload.entries, undefined, `${label}: editing separate active row must omit inactive list`);
          assert.equal(payload.model, 'new-model', label);
        }

        // 5. Deliberate clear on a bare matching row clears model+level even if wire string is unchanged.
        const matchingBareIdx = state.listRows.findIndex((row) => row.origin === 'role-bare');
        if (matchingBareIdx >= 0 && (r.exec.model !== null || r.exec.reasoningLevel !== null)) {
          const cleared = editDraftListRow(state, matchingBareIdx, { model: null, reasoningLevel: null });
          const payload = buildRoleSavePayload(cleared);
          assert.equal(payload.model, null, `${label}: clear sets model null`);
          assert.equal(payload.reasoningLevel, null, `${label}: clear sets reasoningLevel null`);
          if (payload.entries) {
            const reconciled = reconcileExplicitRoleEdit({
              role: 'build',
              currentExec: r.exec,
              currentCustomModel: null,
              currentEntries: l.raw ? toEntries(l.raw) : null,
              incomingExec: { providerId: payload.providerId, model: null, reasoningLevel: null },
              incomingEntries: toEntries(payload.entries),
              incomingCustomModel: { present: false, value: null },
            });
            assert.equal(reconciled.ok, true, `${label}: clear reconciles cleanly`);
            assert.equal(reconciled.exec.model, null, `${label}: reconciled clear persists null model`);
            assert.equal(reconciled.exec.reasoningLevel, null, `${label}: reconciled clear persists null level`);
          }
        }

        // 6. Quota-source-only edit leaves role tuple untouched.
        if (state.listRows.length >= 1) {
          const srcEdit = editDraftListRow(state, 0, { quotaSource: 'other-src' });
          const payload = buildRoleSavePayload(srcEdit);
          assert.deepEqual(
            { providerId: payload.providerId, model: payload.model, reasoningLevel: payload.reasoningLevel },
            r.exec,
            `${label}: quotaSource-only edit leaves role tuple untouched`,
          );
        }

        // 7. Full-8 list with separate active row never drops an entry or counts active row toward 8.
        if (l.name === 'full-8') {
          assert.equal(state.listRows.length, 8, label);
          const plusCheck = addDraftListRow(state, 'extra');
          assert.equal(plusCheck.listRows.length, 9, label);
        }

        checked += 1;
      }
    }
  }
  assert.equal(checked, policies.length * roleShapes.length * lists.length);
});

test('reconcileExplicitRoleEdit: lossless object encoding, impossible save refusals, and shadow custom precedence', () => {
  // Detached bare concrete pin -> encoded losslessly as object entry
  const moved = reconcileExplicitRoleEdit({
    role: 'build',
    currentExec: { providerId: 'codex', model: 'gpt-5-max', reasoningLevel: 'high' },
    currentCustomModel: null,
    currentEntries: [{ provider: 'codex' }, { provider: 'claude-code' }],
    incomingExec: { providerId: 'claude-code', model: null, reasoningLevel: null },
    incomingEntries: [{ provider: 'claude-code' }, { provider: 'codex' }],
    incomingCustomModel: { present: false, value: null },
  });
  assert.equal(moved.ok, true);
  assert.deepEqual(moved.exec, { providerId: 'claude-code', model: null, reasoningLevel: null });
  assert.deepEqual(moved.entries, [
    { provider: 'claude-code' },
    { provider: 'codex', model: 'gpt-5-max', reasoningLevel: 'high' },
  ]);
  assert.equal(moved.displaced.length, 0);

  // Detached bare reasoning-only pin -> refused naming row and remedy
  const impossibleLevel = reconcileExplicitRoleEdit({
    role: 'build',
    currentExec: { providerId: 'codex', model: null, reasoningLevel: 'high' },
    currentCustomModel: null,
    currentEntries: [{ provider: 'codex' }, { provider: 'claude-code' }],
    incomingExec: { providerId: 'claude-code', model: null, reasoningLevel: null },
    incomingEntries: [{ provider: 'claude-code' }, { provider: 'codex' }],
    incomingCustomModel: { present: false, value: null },
  });
  assert.equal(impossibleLevel.ok, false);
  assert.match(impossibleLevel.error, /Row 2 \(codex\)/);
  assert.match(impossibleLevel.error, /reasoning level \(high\)/);

  // Non-first bare default would silently inherit a new pin -> refused naming row and remedy
  const impossibleInherit = reconcileExplicitRoleEdit({
    role: 'build',
    currentExec: { providerId: 'codex', model: null, reasoningLevel: null },
    currentCustomModel: null,
    currentEntries: [{ provider: 'codex' }, { provider: 'claude-code' }],
    incomingExec: { providerId: 'claude-code', model: 'opus', reasoningLevel: 'high' },
    incomingEntries: [{ provider: 'acp-cursor' }, { provider: 'claude-code' }],
    incomingCustomModel: { present: false, value: null },
  });
  assert.equal(impossibleInherit.ok, false);
  assert.match(impossibleInherit.error, /Row 2 \(claude-code\)/);
  assert.match(impossibleInherit.error, /inherit/);

  // Shadow custom model precedence in projection without clobbering ordinary model
  const shadowDraft = createRoleDraftState({
    role: 'shadow',
    roleExec: { providerId: 'claude-code', model: 'opus', reasoningLevel: 'high', shadowCustomModel: 'custom-sec-v1' },
    rawEntries: ['claude-code', 'codex'],
    effectiveChain: ['claude-code', 'codex'],
    quotaPolicy: 'balanced',
  });
  assert.equal(shadowDraft.listRows[0].display.model, 'custom-sec-v1');
  assert.equal(shadowDraft.activeExec.model, 'opus');
  const shadowPayload = buildRoleSavePayload(removeDraftListRow(shadowDraft, 1), {
    role: 'shadow',
    shadowCustomModel: 'custom-sec-v1',
    firstProviderChanged: false,
  });
  assert.equal(shadowPayload.model, 'opus');
  assert.equal(shadowPayload.shadowCustomModel, 'custom-sec-v1');
  assert.deepEqual(shadowPayload.entries, ['claude-code']);

  // Normalize sanity check (no unused import)
  assert.deepEqual(normalizeChainEntry('codex'), { provider: 'codex' });
});
