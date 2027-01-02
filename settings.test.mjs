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
  SETTINGS_REGISTRY,
  DEFAULT_PROVIDERS,
  INITIAL_FACTORY_DEFAULTS,
  adoptLegacyFactory,
  applyChainWithRoster,
  builderReview1Overlap,
  checkTransitionAuthority,
  computeSettingsRevision,
  resolveChainEntryDefaults,
  resolveEffectiveSettings,
} = await import('./settings.ts');
const { createSettingsService, FACTORY_DEFAULTS_KV, PR_WATCH_PAUSED_PREFIX } = await import('./settings-service.ts');
const { AGENT_KEYS } = await import('./roster.ts');

function baseNative(overrides = {}) {
  return {
    quotaPolicy: 'off',
    providerChains: '{}',
    machinePool: '',
    agentPermissions: 'auto',
    prReviews: true,
    deepReviewLines: 300,
    rafterScans: true,
    mergeCards: true,
    superviseAgents: false,
    nightlyChecks: true,
    leadCompactAtTokens: 300_000,
    shadowMode: 'off',
    shadowBlocks: false,
    shadowPrs: 0,
    migrationHold: '',
    migrationReview: '',
    allowFactoryStage: false,
    rafterApiKeySet: false,
    rafterGithubTokenSet: false,
    ...overrides,
  };
}

function baseRoster(overrides = {}) {
  const roles = Object.fromEntries(
    AGENT_KEYS.map((key) => [key, { providerId: DEFAULT_PROVIDERS[key], model: null, reasoningLevel: null }]),
  );
  return {
    roles: { ...roles, ...(overrides.roles ?? {}) },
    shadowCustomModel: overrides.shadowCustomModel ?? 'custom-shadow-v1',
  };
}

function makeFactory(prefix, overrides = {}) {
  return {
    prefix,
    archivedAt: null,
    mergePolicy: 'person',
    evidenceContract: true,
    tracksEnabled: true,
    designReviewEnabled: true,
    designFixChecksEnabled: false,
    holdoutsEnabled: true,
    riskSummaryEnabled: true,
    outcomesEnabled: true,
    visualProofEnabled: true,
    taskCleanupEnabled: true,
    projectMode: 'auto',
    ...overrides,
  };
}

function makeMemoryService(options = {}) {
  const nativeRaw = {
    quotaPolicy: 'off',
    providerChains: '{}',
    machinePool: '',
    agentPermissions: 'auto',
    prReviews: true,
    deepReviewLines: 300,
    rafterScans: true,
    mergeCards: true,
    superviseAgents: false,
    nightlyChecks: true,
    leadCompactAtTokens: 300_000,
    shadowMode: 'off',
    shadowBlocks: false,
    shadowPrs: 0,
    migrationHold: '',
    migrationReview: '',
    allowFactoryStage: false,
    rafterApiKey: 'secret-api-key',
    rafterGithubToken: 'secret-gh-token',
    ...(options.native ?? {}),
  };
  let roster = structuredClone(options.roster ?? baseRoster());
  const kv = new Map(Object.entries(options.kv ?? {}));
  const factories = new Map((options.factories ?? []).map((f) => [f.prefix, structuredClone(f)]));
  let nextTrialId = 1;
  const changed = [];
  const providers = options.providers ?? [
    { id: 'claude-code', available: true },
    { id: 'codex', available: true },
    { id: 'acp-cursor', available: true },
  ];
  const models = options.models ?? {
    'claude-code': [
      { id: 'claude-sonnet-4', model: 'claude-sonnet-4', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
      { id: 'claude-opus-4', model: 'claude-opus-4', isDefault: false, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
    ],
    codex: [
      { id: 'gpt-5-codex', model: 'gpt-5-codex', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
      { id: 'gpt-5-mini', model: 'gpt-5-mini', isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }] },
    ],
  };
  const hosts = options.hosts ?? [
    { id: 'host-a', name: 'Alpha', status: 'connected', lifecycle: { phase: 'active' } },
    { id: 'host-b', name: 'Beta', status: 'connected', lifecycle: { phase: 'active' } },
    { id: 'host-off', name: 'Offline', status: 'disconnected', lifecycle: { phase: 'active' } },
  ];
  const projectHosts = options.projectHosts ?? {};

  const service = createSettingsService({
    pluginId: 'desvio-factory',
    readNativeRaw: async () => ({ ...nativeRaw }),
    writeNative: async (patch) => {
      if (options.failWriteNative) await options.failWriteNative(patch);
      Object.assign(nativeRaw, patch);
      return { ...nativeRaw };
    },
    readRoster: async () => structuredClone(roster),
    writeRoster: async (next) => {
      if (options.failWriteRoster) await options.failWriteRoster(next);
      roster = structuredClone(next);
      return structuredClone(roster);
    },
    readKv: async (key) => (kv.has(key) ? structuredClone(kv.get(key)) : undefined),
    writeKv: async (key, value) => { kv.set(key, structuredClone(value)); },
    deleteKv: async (key) => { kv.delete(key); },
    listFactories: async () => [...factories.values()].map((f) => structuredClone(f)),
    findFactory: async (prefix) => {
      const f = factories.get(prefix);
      if (!f) throw new Error(`No factory ${prefix}`);
      return structuredClone(f);
    },
    mutateFactory: async (prefix, fn) => {
      const f = factories.get(prefix);
      if (!f) throw new Error(`No factory ${prefix}`);
      const res = fn(f);
      return structuredClone(res);
    },
    onFactoriesChanged: (prefixes, reason) => changed.push({ prefixes, reason }),
    listProviders: async () => providers,
    providerModels: async (providerId) => models[providerId] ?? null,
    listHosts: async () => hosts,
    listProjectHosts: async (f) => projectHosts[f.prefix] ?? ['host-a'],
    createTrial: async () => nextTrialId++,
  });

  return { service, nativeRaw, kv, factories, changed, getRoster: () => roster, setRoster: (r) => { roster = r; } };
}

test('registry covers every native, factory-owned, role, secret, and migration key', () => {
  const required = [
    'quotaPolicy', 'providerChains', 'machinePool', 'agentPermissions', 'prReviews', 'deepReviewLines',
    'rafterScans', 'mergeCards', 'superviseAgents', 'nightlyChecks', 'leadCompactAtTokens',
    'shadowMode', 'shadowBlocks', 'shadowPrs', 'rafterApiKey', 'rafterGithubToken',
    'migrationHold', 'migrationReview', 'allowFactoryStage',
    'mergePolicy', 'evidenceContract', 'tracksEnabled', 'designReviewEnabled', 'designFixChecksEnabled',
    'holdoutsEnabled', 'riskSummaryEnabled', 'outcomesEnabled', 'visualProofEnabled', 'taskCleanupEnabled', 'projectMode',
    ...AGENT_KEYS,
  ];
  for (const key of required) {
    assert.ok(SETTINGS_REGISTRY[key], `missing registry entry for ${key}`);
    assert.ok(SETTINGS_REGISTRY[key].label.length > 0);
    assert.ok(SETTINGS_REGISTRY[key].explanation.length > 0);
    assert.equal(typeof SETTINGS_REGISTRY[key].defaultReader, 'function');
  }
});

test('adoptLegacyFactory keeps only differences from createFactory defaults and pause flag', () => {
  const old = makeFactory('OLD', { evidenceContract: false, tracksEnabled: false, designReviewEnabled: false });
  const adopted = adoptLegacyFactory(old, true, INITIAL_FACTORY_DEFAULTS);
  assert.equal(adopted.initialized, true);
  assert.deepEqual(adopted.values, {
    evidenceContract: false,
    tracksEnabled: false,
    designReviewEnabled: false,
    prReviews: false,
  });
  // Idempotent when already initialized.
  const again = adoptLegacyFactory({ ...old, settingsOverrides: adopted }, false, INITIAL_FACTORY_DEFAULTS);
  assert.deepEqual(again, adopted);

  // Equal-to-default values inherit rather than pinning.
  const equal = makeFactory('EQ');
  const eqAdopted = adoptLegacyFactory(equal, false, INITIAL_FACTORY_DEFAULTS);
  assert.deepEqual(eqAdopted, { initialized: true });
});

test('Claude roster vs Codex-first Builder in quotaPolicy off and enabled modes, including nonempty machinePool', () => {
  const roster = baseRoster({ roles: { build: { providerId: 'claude-code', model: 'claude-opus-4', reasoningLevel: 'high' } } });
  const chains = JSON.stringify({
    build: [{ provider: 'codex', model: 'gpt-5-codex', reasoningLevel: 'low', quotaSource: 'openai-shared' }, 'claude-code'],
  });
  const off = resolveEffectiveSettings({
    native: baseNative({ quotaPolicy: 'off', providerChains: chains, machinePool: 'host-a' }),
    factoryDefaults: INITIAL_FACTORY_DEFAULTS,
    roster,
  });
  assert.equal(off.roles.build.effectiveFirstProvider, 'claude-code');
  assert.deepEqual(off.roles.build.effectiveChain, [{ provider: 'claude-code' }]);
  assert.match(off.roles.build.inactiveChoice ?? '', /inactive while quota policy is off/);

  const on = resolveEffectiveSettings({
    native: baseNative({ quotaPolicy: 'balanced', providerChains: chains, machinePool: 'host-a' }),
    factoryDefaults: INITIAL_FACTORY_DEFAULTS,
    roster,
  });
  assert.equal(on.roles.build.effectiveFirstProvider, 'codex');
  assert.equal(on.roles.build.effectiveChain.length, 2);
  assert.deepEqual(resolveChainEntryDefaults('build', on.roles.build.effectiveChain[0], on.roles.build), {
    providerId: 'codex',
    model: 'gpt-5-codex',
    reasoningLevel: 'low',
    quotaSource: 'openai-shared',
  });
  // Bare entry matching roster provider keeps its roster model and reasoning level.
  assert.deepEqual(resolveChainEntryDefaults('build', on.roles.build.effectiveChain[1], on.roles.build), {
    providerId: 'claude-code',
    model: 'claude-opus-4',
    reasoningLevel: 'high',
  });
  assert.match(on.roles.build.inactiveChoice ?? '', /Agent choice claude-code is inactive/);
});

test('same-provider distinct models, dedup, malformed JSON warning, and auxiliary direct-seat rule', () => {
  const roster = baseRoster();
  const chains = JSON.stringify({
    build: [
      { provider: 'codex', model: 'gpt-5-codex' },
      { provider: 'codex', model: 'gpt-5-mini' },
      { provider: 'codex', model: 'gpt-5-codex' },
    ],
    designreview: ['claude-code'],
  });
  const on = resolveEffectiveSettings({
    native: baseNative({ quotaPolicy: 'balanced', providerChains: chains }),
    factoryDefaults: INITIAL_FACTORY_DEFAULTS,
    roster,
  });
  assert.equal(on.roles.build.effectiveChain.length, 2);
  assert.deepEqual(on.roles.build.effectiveChain.map((e) => e.model), ['gpt-5-codex', 'gpt-5-mini']);
  assert.equal(on.roles.designreview.routesViaChain, true);
  assert.equal(on.roles.scenarios.routesViaChain, false);
  assert.equal(on.roles.comparison.routesViaChain, false);

  const off = resolveEffectiveSettings({
    native: baseNative({ quotaPolicy: 'off', providerChains: chains }),
    factoryDefaults: INITIAL_FACTORY_DEFAULTS,
    roster,
  });
  assert.equal(off.roles.designreview.routesViaChain, false);

  const bad = resolveEffectiveSettings({
    native: baseNative({ quotaPolicy: 'balanced', providerChains: '{not-json' }),
    factoryDefaults: INITIAL_FACTORY_DEFAULTS,
    roster,
  });
  assert.ok(bad.warnings.length > 0);
  assert.match(bad.warnings[0], /Invalid providerChains JSON/);
});

test('inheritance across two projects, one override, explicit equal pin, reset, and secret redaction', async () => {
  const { service, kv } = makeMemoryService({
    factories: [makeFactory('ONE'), makeFactory('TWO')],
  });
  await service.initializeExistingFactories();

  // Secret values never appear in snapshots.
  const initSnap = await service.read({ kind: 'defaults' });
  assert.deepEqual(initSnap.rows.find((r) => r.key === 'rafterApiKey').effective, { set: true });
  assert.equal(JSON.stringify(initSnap).includes('secret-api-key'), false);

  // Explicit equal pin on TWO (setting true when default is true).
  const twoSnap = await service.read({ kind: 'project', prefix: 'TWO' });
  const pinRes = await service.apply(twoSnap, { kind: 'set', key: 'evidenceContract', value: true }, { kind: 'cli-person' });
  assert.equal(pinRes.kind, 'ok');

  // Change default evidenceContract to false -> ONE follows, TWO stays pinned at true!
  const defSnap = await service.read({ kind: 'defaults' });
  const defRes = await service.apply(defSnap, { kind: 'set', key: 'evidenceContract', value: false }, { kind: 'cli-person' });
  assert.equal(defRes.kind, 'ok');
  assert.deepEqual(defRes.impact.affectedProjects, ['ONE']);
  assert.deepEqual(defRes.impact.unchangedProjects, ['TWO']);

  assert.equal((await service.read({ kind: 'project', prefix: 'ONE' })).resolved.scalars.evidenceContract, false);
  assert.equal((await service.read({ kind: 'project', prefix: 'TWO' })).resolved.scalars.evidenceContract, true);
  assert.equal((await service.read({ kind: 'project', prefix: 'TWO' })).resolved.sources.evidenceContract, 'project');

  // Resetting TWO from page to weaker default (false) is blocked.
  const twoNow = await service.read({ kind: 'project', prefix: 'TWO' });
  const blockedReset = await service.apply(twoNow, { kind: 'reset', key: 'evidenceContract' }, { kind: 'page' });
  assert.equal(blockedReset.kind, 'invalid');
  assert.equal(blockedReset.errors[0].code, 'terminal_only');

  // Resetting TWO from own terminal succeeds and follows default false.
  const termReset = await service.apply(twoNow, { kind: 'reset', key: 'evidenceContract' }, { kind: 'cli-person' });
  assert.equal(termReset.kind, 'ok');
  assert.equal(termReset.snapshot.resolved.scalars.evidenceContract, false);
  assert.equal(termReset.snapshot.resolved.sources.evidenceContract, 'default');
  assert.equal(kv.get(FACTORY_DEFAULTS_KV).evidenceContract, false);
});

test('pause and resume keep legacy KV consistent and never turn reviews on when global default is off', async () => {
  const { service, kv } = makeMemoryService({
    native: { prReviews: false },
    factories: [makeFactory('SHOP')],
  });
  await service.initializeExistingFactories();

  const s1 = await service.read({ kind: 'project', prefix: 'SHOP' });
  const paused = await service.apply(s1, { kind: 'set', key: 'prReviews', value: false }, { kind: 'page' });
  assert.equal(paused.kind, 'ok');
  assert.equal(kv.get(`${PR_WATCH_PAUSED_PREFIX}SHOP`), true);
  assert.equal(paused.snapshot.resolved.scalars.prReviews, false);

  const s2 = await service.read({ kind: 'project', prefix: 'SHOP' });
  const resumed = await service.apply(s2, { kind: 'reset', key: 'prReviews' }, { kind: 'page' });
  assert.equal(resumed.kind, 'ok');
  assert.equal(kv.has(`${PR_WATCH_PAUSED_PREFIX}SHOP`), false);
  // Global default is off, so Resume MUST stay off.
  assert.equal(resumed.snapshot.resolved.scalars.prReviews, false);
  assert.equal(resumed.snapshot.resolved.sources.prReviews, 'default');
});

test('trial scoping: private trial never clones shared budget and resetting last override returns to shared', async () => {
  const { service, nativeRaw } = makeMemoryService({
    native: { shadowMode: 'next', shadowPrs: 5 },
    factories: [makeFactory('SH'), makeFactory('PRV')],
  });
  await service.initializeExistingFactories();

  const shInit = await service.read({ kind: 'project', prefix: 'SH' });
  assert.equal(shInit.resolved.trial.scope, 'shared');
  assert.equal(shInit.resolved.trial.trialId, 0);
  assert.equal(shInit.resolved.scalars.shadowPrs, 5);
  assert.equal(shInit.resolved.sources.shadowPrs, 'shared');

  // PRV overrides shadowMode without explicit shadowPrs -> private trial with 0 slots (not 5!).
  const prv1 = await service.read({ kind: 'project', prefix: 'PRV' });
  const setMode = await service.apply(prv1, { kind: 'set', key: 'shadowMode', value: 'sensitive' }, { kind: 'cli-person' });
  assert.equal(setMode.kind, 'ok');
  assert.equal(setMode.snapshot.resolved.trial.scope, 'private');
  assert.ok(setMode.snapshot.resolved.trial.trialId > 0);
  assert.equal(setMode.snapshot.resolved.scalars.shadowPrs, 0);
  assert.equal(nativeRaw.shadowPrs, 5);

  // Set private shadowPrs to 2, claim 1 -> leaves shared at 5 and private at 1.
  const setCount = await service.apply(setMode.snapshot, { kind: 'set', key: 'shadowPrs', value: 2 }, { kind: 'cli-person' });
  assert.equal(setCount.kind, 'ok');
  const claim = await service.claimShadowSlot('PRV');
  assert.equal(claim.claimed, true);
  assert.equal(claim.scope, 'private');
  assert.equal(claim.remaining, 1);
  assert.equal(nativeRaw.shadowPrs, 5);

  // Resetting shadowPrs while shadowMode is still overridden keeps private trial at 0.
  const prv2 = await service.read({ kind: 'project', prefix: 'PRV' });
  const resetCount = await service.apply(prv2, { kind: 'reset', key: 'shadowPrs' }, { kind: 'cli-person' });
  assert.equal(resetCount.kind, 'ok');
  assert.equal(resetCount.snapshot.resolved.trial.scope, 'private');
  assert.equal(resetCount.snapshot.resolved.scalars.shadowPrs, 0);

  // Resetting last trial override (shadowMode) returns to shared participation!
  const resetMode = await service.apply(resetCount.snapshot, { kind: 'reset', key: 'shadowMode' }, { kind: 'cli-person' });
  assert.equal(resetMode.kind, 'ok');
  assert.equal(resetMode.snapshot.resolved.trial.scope, 'shared');
  assert.equal(resetMode.snapshot.resolved.trial.trialId, 0);
  assert.equal(resetMode.snapshot.resolved.scalars.shadowPrs, 5);
});

test('authority rejects agent threads, loosening permissions on page (including reset), and designFixChecks in both directions', async () => {
  const { service } = makeMemoryService({
    native: { agentPermissions: 'full' },
    factories: [makeFactory('APP', { settingsOverrides: { initialized: true, values: { agentPermissions: 'auto' } } })],
  });
  await service.initializeExistingFactories();

  // Agent thread blocked even for harmless settings.
  const snap = await service.read({ kind: 'project', prefix: 'APP' });
  const byAgent = await service.apply(snap, { kind: 'set', key: 'mergeCards', value: false }, { kind: 'cli-agent', threadId: 'thr_1' });
  assert.equal(byAgent.kind, 'invalid');
  assert.equal(byAgent.errors[0].code, 'person_only');

  // Resetting auto -> full default from page is blocked.
  const looseReset = await service.apply(snap, { kind: 'reset', key: 'agentPermissions' }, { kind: 'page' });
  assert.equal(looseReset.kind, 'invalid');
  assert.equal(looseReset.errors[0].code, 'terminal_only');

  // designFixChecksEnabled blocked in both directions from page.
  assert.equal(checkTransitionAuthority({ caller: { kind: 'page' }, key: 'designFixChecksEnabled', prev: false, next: true, scope: { kind: 'project', prefix: 'APP' } }).allowed, false);
  assert.equal(checkTransitionAuthority({ caller: { kind: 'page' }, key: 'designFixChecksEnabled', prev: true, next: false, scope: { kind: 'project', prefix: 'APP' } }).allowed, false);

  // Switching default to full from terminal requires confirmation token.
  const { service: s2 } = makeMemoryService({ native: { agentPermissions: 'auto' }, factories: [makeFactory('APP')] });
  await s2.initializeExistingFactories();
  const defSnap = await s2.read({ kind: 'defaults' });
  const preview = await s2.apply(defSnap, { kind: 'set', key: 'agentPermissions', value: 'full' }, { kind: 'cli-person' });
  assert.equal(preview.kind, 'preview');
  assert.ok(preview.challenge?.token);
  const confirmed = await s2.apply(defSnap, { kind: 'set', key: 'agentPermissions', value: 'full' }, { kind: 'cli-person' }, preview.challenge.token);
  assert.equal(confirmed.kind, 'ok');
});

test('builder/review1 overlap checks first choice when off and intersects lists when quota enabled', async () => {
  const { service } = makeMemoryService({
    native: { quotaPolicy: 'balanced' },
    factories: [makeFactory('APP')],
  });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'defaults' });
  const change = { kind: 'set', key: 'review1', value: { providerId: 'codex', model: null, reasoningLevel: null, entries: ['codex', 'claude-code'] } };
  const preview = await service.apply(snap, change, { kind: 'page' });
  assert.equal(preview.kind, 'preview');
  assert.ok(preview.challenge?.token);
  assert.match(preview.challenge.reasons[0], /overlap/);
  const applied = await service.apply(snap, change, { kind: 'page' }, preview.challenge.token);
  assert.equal(applied.kind, 'ok');

  const offOverlap = builderReview1Overlap(resolveEffectiveSettings({
    native: baseNative({ quotaPolicy: 'off', providerChains: JSON.stringify({ build: ['claude-code'], review1: ['codex', 'claude-code'] }) }),
    factoryDefaults: INITIAL_FACTORY_DEFAULTS,
    roster: baseRoster(),
  }));
  assert.equal(offOverlap.overlaps, false);
});

test('revision ignores runtime progress, detects stale edits, and rolls back failed coupled writes', async () => {
  const f1 = makeFactory('APP', { agents: [], prs: [] });
  const f2 = makeFactory('APP', { agents: [{ threadId: 't1', role: 'build' }], prs: [{ number: 1 }] });
  const r1 = computeSettingsRevision({ scope: { kind: 'project', prefix: 'APP' }, native: baseNative(), factoryDefaults: INITIAL_FACTORY_DEFAULTS, roster: baseRoster(), factories: [f1] });
  const r2 = computeSettingsRevision({ scope: { kind: 'project', prefix: 'APP' }, native: baseNative(), factoryDefaults: INITIAL_FACTORY_DEFAULTS, roster: baseRoster(), factories: [f2] });
  assert.equal(r1, r2);

  // Coupled write rollback when providerChains write fails.
  const { service, getRoster } = makeMemoryService({
    factories: [makeFactory('APP')],
    failWriteNative: async (patch) => { if ('providerChains' in patch) throw new Error('disk full'); },
  });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'defaults' });
  const change = { kind: 'set', key: 'build', value: { providerId: 'codex', model: null, reasoningLevel: null, entries: ['codex', 'claude-code'] } };
  const preview = await service.apply(snap, change, { kind: 'page' });
  assert.equal(preview.kind, 'preview');
  const before = structuredClone(getRoster());
  await assert.rejects(
    service.apply(snap, change, { kind: 'page' }, preview.challenge.token),
    /FAILED:.*roster was restored/,
  );
  assert.deepEqual(getRoster(), before);

  // Stale revision conflict.
  const { service: s2 } = makeMemoryService({ factories: [makeFactory('APP')] });
  await s2.initializeExistingFactories();
  const stale = await s2.read({ kind: 'project', prefix: 'APP' });
  await s2.apply(stale, { kind: 'set', key: 'mergeCards', value: false }, { kind: 'cli-person' });
  const conflict = await s2.apply(stale, { kind: 'set', key: 'nightlyChecks', value: false }, { kind: 'cli-person' });
  assert.equal(conflict.kind, 'conflict');
  assert.notEqual(conflict.latest.revision, stale.revision);
});

test('applyChainWithRoster preserves retained provider models and discloses displaced shadowCustomModel', () => {
  const res = applyChainWithRoster(
    'shadow',
    { providerId: 'acp-cursor', model: null, reasoningLevel: null },
    'custom-shadow-v1',
    [{ provider: 'codex', model: 'gpt-5-codex', reasoningLevel: 'high' }],
    ['codex', 'claude-code'],
  );
  assert.equal(res.ok, true);
  assert.equal(res.exec.providerId, 'codex');
  assert.equal(res.exec.model, 'gpt-5-codex');
  assert.equal(res.shadowCustomModel, null);
  assert.ok(res.displaced.some((d) => d.includes('custom-shadow-v1')));
});

test('pool validation rejects incompatible active inheritor and ignores archived projects', async () => {
  const { service } = makeMemoryService({
    factories: [makeFactory('LIVE'), makeFactory('OLD', { archivedAt: '2026-01-01T00:00:00Z' })],
    projectHosts: { LIVE: ['host-a'], OLD: ['host-b'] },
  });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'defaults' });
  const bad = await service.apply(snap, { kind: 'set', key: 'machinePool', value: ['host-b'] }, { kind: 'page' });
  assert.equal(bad.kind, 'invalid');
  assert.equal(bad.errors[0].code, 'incompatible_pool');

  const good = await service.apply(snap, { kind: 'set', key: 'machinePool', value: ['host-a'] }, { kind: 'page' });
  assert.equal(good.kind, 'ok');
});
