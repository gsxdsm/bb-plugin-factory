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
  const providers = options.providers === undefined ? [
    { id: 'claude-code', available: true },
    { id: 'codex', available: true },
    { id: 'acp-cursor', available: true },
  ] : options.providers;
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
    native: { quotaPolicy: 'balanced', providerChains: JSON.stringify({ build: ['claude-code'], review1: ['codex'] }) },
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

// ----- PR #7 round 2 regression tests -----

test('R2-1: effectiveFor with a stale factory copy never reverts the shared cache', async () => {
  const { service, factories } = makeMemoryService({
    factories: [makeFactory('APP', { evidenceContract: false })],
  });
  await service.initializeExistingFactories();
  const stale = structuredClone(factories.get('APP'));
  const snap = await service.read({ kind: 'project', prefix: 'APP' });
  const updated = await service.apply(snap, { kind: 'set', key: 'evidenceContract', value: true }, { kind: 'cli-person' });
  assert.equal(updated.kind, 'ok');
  // Calling effectiveFor with the stale object must not poison effectiveForSync cache.
  const fromStale = await service.effectiveFor(stale);
  assert.equal(fromStale.scalars.evidenceContract, false);
  assert.equal(service.effectiveForSync(factories.get('APP')).scalars.evidenceContract, true);
});

test('R2-3: saving a plain provider list stores valid wire entries that parse back cleanly', async () => {
  const { factorySettingsOverridesSchema } = await import('./settings.ts');
  const { service, factories } = makeMemoryService({ factories: [makeFactory('APP')] });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'project', prefix: 'APP' });
  const res = await service.apply(snap, {
    kind: 'set',
    key: 'qa',
    value: { providerId: 'codex', model: null, reasoningLevel: null, entries: ['codex', 'claude-code'] },
  }, { kind: 'page' });
  assert.equal(res.kind, 'ok');
  const stored = factories.get('APP').settingsOverrides;
  const parsed = factorySettingsOverridesSchema.safeParse(stored);
  assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
});

test('R2-4: page trial override that drops shared shadowPrs from 9 to 0 is rejected as terminal_only', async () => {
  const { service } = makeMemoryService({
    native: { shadowMode: 'next', shadowPrs: 9, shadowBlocks: false },
    factories: [makeFactory('APP')],
  });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'project', prefix: 'APP' });
  const byScalar = await service.apply(snap, { kind: 'set', key: 'shadowBlocks', value: true }, { kind: 'page' });
  assert.equal(byScalar.kind, 'invalid');
  assert.equal(byScalar.errors[0].code, 'terminal_only');

  const byRole = await service.apply(snap, {
    kind: 'set',
    key: 'shadow',
    value: { providerId: 'codex', model: null, reasoningLevel: null, entries: null },
  }, { kind: 'page' });
  assert.equal(byRole.kind, 'invalid');
  assert.equal(byRole.errors[0].code, 'terminal_only');
});

test('R2-6: single writeRoster readback mismatch restores the original roster and fails loudly', async () => {
  let reads = 0;
  const orig = baseRoster();
  let current = structuredClone(orig);
  const service = createSettingsService({
    pluginId: 'desvio-factory',
    readNativeRaw: async () => ({ quotaPolicy: 'off', providerChains: '{}', machinePool: '', agentPermissions: 'auto', prReviews: true, deepReviewLines: 300, rafterScans: true, mergeCards: true, superviseAgents: false, nightlyChecks: true, leadCompactAtTokens: 300_000, shadowMode: 'off', shadowBlocks: false, shadowPrs: 0, migrationHold: '', migrationReview: '', allowFactoryStage: false }),
    writeNative: async (p) => p,
    readRoster: async () => {
      reads++;
      // Call 1: read(), Call 2: apply() loadState, Call 3: pre-write check, Call 4: post-write readback!
      if (reads === 4) return { ...structuredClone(current), roles: { ...structuredClone(current.roles), qa: { providerId: 'corrupted', model: null, reasoningLevel: null } } };
      return structuredClone(current);
    },
    writeRoster: async (next) => { current = structuredClone(next); return structuredClone(current); },
    readKv: async () => undefined,
    writeKv: async () => {},
    deleteKv: async () => {},
    listFactories: async () => [],
    findFactory: async () => { throw new Error('none'); },
    mutateFactory: async () => { throw new Error('none'); },
    onFactoriesChanged: () => {},
    listProviders: async () => [{ id: 'claude-code', available: true }, { id: 'codex', available: true }],
    providerModels: async () => [],
  });
  const snap = await service.read({ kind: 'defaults' });
  await assert.rejects(
    service.apply(snap, { kind: 'set', key: 'qa', value: { providerId: 'claude-code', model: null, reasoningLevel: null, entries: null } }, { kind: 'page' }),
    /FAILED:/,
  );
  assert.deepEqual(current, orig);
});

test('R2-7: editing one role preserves malformed and unknown entries for other roles, and refuses invalid JSON', async () => {
  const raw = JSON.stringify({ build: ['codex'], qa: [], unknown: ['x'] });
  const { service, nativeRaw } = makeMemoryService({
    native: { providerChains: raw },
    factories: [makeFactory('APP')],
  });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'defaults' });
  const res = await service.apply(snap, {
    kind: 'set',
    key: 'shadow',
    value: { providerId: 'codex', model: null, reasoningLevel: null, entries: ['codex'] },
  }, { kind: 'page' });
  assert.equal(res.kind, 'ok');
  const after = JSON.parse(nativeRaw.providerChains);
  assert.deepEqual(after.build, ['codex']);
  assert.deepEqual(after.qa, []);
  assert.deepEqual(after.unknown, ['x']);
  assert.deepEqual(after.shadow, ['codex']);

  const { service: badSvc, nativeRaw: badRaw } = makeMemoryService({
    native: { providerChains: '{not-json' },
    factories: [makeFactory('APP')],
  });
  await badSvc.initializeExistingFactories();
  const badSnap = await badSvc.read({ kind: 'defaults' });
  const badRes = await badSvc.apply(badSnap, {
    kind: 'set',
    key: 'shadow',
    value: { providerId: 'codex', model: null, reasoningLevel: null, entries: ['codex'] },
  }, { kind: 'page' });
  assert.equal(badRes.kind, 'invalid');
  assert.equal(badRaw.providerChains, '{not-json');
});

test('R2-8: preset promotion preserves full provider-bound tuple and saves exact proposed role', async () => {
  const chains = JSON.stringify({
    build: ['claude-code'],
    review1: ['codex'],
    plan: [{ provider: 'claude-code', model: 'claude-opus-4', reasoningLevel: 'low', quotaSource: 'shared-pool' }],
  });
  const { service, nativeRaw, getRoster } = makeMemoryService({
    native: { quotaPolicy: 'balanced', providerChains: chains },
    factories: [makeFactory('APP')],
  });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'defaults' });
  const res = await service.apply(snap, {
    kind: 'preset',
    preset: 'max-depth',
    seats: [{ key: 'plan', proposed: { providerId: 'claude-code', model: null, reasoningLevel: 'high' } }],
  }, { kind: 'page' });
  assert.equal(res.kind, 'ok');
  assert.deepEqual(getRoster().roles.plan, { providerId: 'claude-code', model: null, reasoningLevel: 'high' });
  const after = JSON.parse(nativeRaw.providerChains);
  assert.deepEqual(after.plan, [{ provider: 'claude-code', model: 'claude-opus-4', reasoningLevel: 'low', quotaSource: 'shared-pool' }]);
});

test('R2-9: unreadable provider or model catalog rejects role changes with catalog_unavailable', async () => {
  const { service } = makeMemoryService({
    providers: null,
    factories: [makeFactory('APP')],
  });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'defaults' });
  const res = await service.apply(snap, {
    kind: 'set',
    key: 'qa',
    value: { providerId: 'no-such-provider', model: null, reasoningLevel: null, entries: null },
  }, { kind: 'page' });
  assert.equal(res.kind, 'invalid');
  assert.equal(res.errors[0].code, 'catalog_unavailable');

  const { service: s2 } = makeMemoryService({
    models: {},
    factories: [makeFactory('APP')],
  });
  await s2.initializeExistingFactories();
  const snap2 = await s2.read({ kind: 'defaults' });
  const res2 = await s2.apply(snap2, {
    kind: 'set',
    key: 'qa',
    value: { providerId: 'codex', model: 'gpt-5-codex', reasoningLevel: null, entries: null },
  }, { kind: 'page' });
  assert.equal(res2.kind, 'invalid');
  assert.equal(res2.errors[0].code, 'catalog_unavailable');
});

test('R2-10: legacy pr-watch-paused flag pauses even an initialized factory record', () => {
  const resolved = resolveEffectiveSettings({
    native: baseNative({ prReviews: true }),
    factoryDefaults: INITIAL_FACTORY_DEFAULTS,
    roster: baseRoster(),
    factory: makeFactory('APP', { settingsOverrides: { initialized: true } }),
    legacyPaused: true,
  });
  assert.equal(resolved.scalars.prReviews, false);
  assert.equal(resolved.sources.prReviews, 'project');
});

// ----- PR #7 round 3 regression tests -----

test('R3-1: in-flight reads never overwrite cached defaults, roster, or native settings', async () => {
  for (const kind of ['default', 'roster', 'native']) {
    let releaseRead;
    let readStarted;
    const started = new Promise((r) => { readStarted = r; });
    const hold = new Promise((r) => { releaseRead = r; });
    let holdNext = false;

    const nativeRaw = {
      quotaPolicy: 'off', providerChains: '{}', machinePool: '', agentPermissions: 'auto',
      prReviews: true, deepReviewLines: 300, rafterScans: true, mergeCards: true,
      superviseAgents: false, nightlyChecks: true, leadCompactAtTokens: 300_000,
      shadowMode: 'off', shadowBlocks: false, shadowPrs: 0,
      migrationHold: '', migrationReview: '', allowFactoryStage: false,
    };
    let roster = baseRoster();
    const kv = new Map();
    const factories = new Map([['APP', makeFactory('APP', { settingsOverrides: { initialized: true } })]]);

    const service = createSettingsService({
      pluginId: 'desvio-factory',
      readNativeRaw: async () => {
        const snap = { ...nativeRaw };
        if (kind === 'native' && holdNext) { holdNext = false; readStarted(); await hold; }
        return snap;
      },
      writeNative: async (p) => { Object.assign(nativeRaw, p); return { ...nativeRaw }; },
      readRoster: async () => {
        const snap = structuredClone(roster);
        if (kind === 'roster' && holdNext) { holdNext = false; readStarted(); await hold; }
        return snap;
      },
      writeRoster: async (n) => { roster = structuredClone(n); return structuredClone(roster); },
      readKv: async (k) => {
        const v = kv.has(k) ? structuredClone(kv.get(k)) : undefined;
        if (kind === 'default' && k === FACTORY_DEFAULTS_KV && holdNext) { holdNext = false; readStarted(); await hold; }
        return v;
      },
      writeKv: async (k, v) => { kv.set(k, structuredClone(v)); },
      deleteKv: async (k) => { kv.delete(k); },
      listFactories: async () => [...factories.values()].map((f) => structuredClone(f)),
      findFactory: async (p) => structuredClone(factories.get(p)),
      mutateFactory: async (p, fn) => structuredClone(fn(factories.get(p))),
      onFactoriesChanged: () => {},
      listProviders: async () => [{ id: 'claude-code', available: true }, { id: 'codex', available: true }],
      providerModels: async () => [],
    });

    await service.initializeExistingFactories();
    const snap = await service.read({ kind: 'defaults' });
    holdNext = true;
    const inflight = service.effectiveFor(factories.get('APP'));
    await started;

    const change = kind === 'default'
      ? { kind: 'set', key: 'evidenceContract', value: false }
      : kind === 'native'
        ? { kind: 'set', key: 'mergeCards', value: false }
        : { kind: 'set', key: 'qa', value: { providerId: 'claude-code', model: null, reasoningLevel: null } };
    const applied = await service.apply(snap, change, { kind: 'cli-person' });
    assert.equal(applied.kind, 'ok', `${kind} apply failed`);
    releaseRead();
    await inflight;

    const synced = service.resolveRecordSync(factories.get('APP'));
    if (kind === 'default') assert.equal(synced.scalars.evidenceContract, false, 'stale default read poisoned cache');
    if (kind === 'native') assert.equal(synced.scalars.mergeCards, false, 'stale native read poisoned cache');
    if (kind === 'roster') assert.equal(synced.roles.qa.exec.providerId, 'claude-code', 'stale roster read poisoned cache');
  }
});

test('R3-2: existing overlap does not challenge model/reasoning edits; new or widened overlap does', async () => {
  const { service } = makeMemoryService({
    native: { quotaPolicy: 'balanced' },
    factories: [makeFactory('APP')],
  });
  await service.initializeExistingFactories();
  // Built-in chains for build and review1 already overlap on claude-code, codex, acp-cursor.
  // Changing only build's model must succeed without a challenge!
  const s1 = await service.read({ kind: 'defaults' });
  const r1 = await service.apply(s1, {
    kind: 'set', key: 'build', value: { providerId: 'claude-code', model: 'claude-opus-4', reasoningLevel: null },
  }, { kind: 'page' });
  assert.equal(r1.kind, 'ok');

  // With quota off and both already on codex, changing only build's reasoning must succeed!
  const { service: sOff } = makeMemoryService({
    native: { quotaPolicy: 'off' },
    roster: baseRoster({
      roles: {
        build: { providerId: 'codex', model: null, reasoningLevel: 'low' },
        review1: { providerId: 'codex', model: null, reasoningLevel: 'low' },
      },
    }),
    factories: [makeFactory('APP')],
  });
  await sOff.initializeExistingFactories();
  const s2 = await sOff.read({ kind: 'defaults' });
  const r2 = await sOff.apply(s2, {
    kind: 'set', key: 'build', value: { providerId: 'codex', model: null, reasoningLevel: 'high' },
  }, { kind: 'page' });
  assert.equal(r2.kind, 'ok');

  // Widening overlap (adding claude-code to a disjoint review1 list) MUST still challenge!
  const { service: sDisjoint } = makeMemoryService({
    native: { quotaPolicy: 'balanced', providerChains: JSON.stringify({ build: ['claude-code'], review1: ['codex'] }) },
    factories: [makeFactory('APP')],
  });
  await sDisjoint.initializeExistingFactories();
  const s3 = await sDisjoint.read({ kind: 'defaults' });
  const r3 = await sDisjoint.apply(s3, {
    kind: 'set', key: 'review1', value: { providerId: 'codex', model: null, reasoningLevel: null, entries: ['codex', 'claude-code'] },
  }, { kind: 'page' });
  assert.equal(r3.kind, 'preview');
  assert.ok(r3.challenge?.token);
});

test('R3-3: changing only model or reasoning leaves providerChains untouched even when malformed or retired', async () => {
  // 1. Malformed qa list is not deleted when editing only qa's reasoning level.
  const { service: s1, nativeRaw: n1 } = makeMemoryService({
    native: { quotaPolicy: 'off', providerChains: JSON.stringify({ qa: [] }) },
    factories: [makeFactory('APP')],
  });
  await s1.initializeExistingFactories();
  const r1 = await s1.apply(await s1.read({ kind: 'defaults' }), {
    kind: 'set', key: 'qa', value: { providerId: 'codex', model: null, reasoningLevel: 'high' },
  }, { kind: 'cli-person' });
  assert.equal(r1.kind, 'ok');
  assert.deepEqual(JSON.parse(n1.providerChains), { qa: [] });

  // 2. Retired provider in design list does not block changing design's model.
  const { service: s2, nativeRaw: n2 } = makeMemoryService({
    native: { quotaPolicy: 'off', providerChains: JSON.stringify({ design: ['retired-provider'] }) },
    factories: [makeFactory('APP')],
  });
  await s2.initializeExistingFactories();
  const r2 = await s2.apply(await s2.read({ kind: 'defaults' }), {
    kind: 'set', key: 'design', value: { providerId: 'claude-code', model: 'claude-sonnet-4', reasoningLevel: null },
  }, { kind: 'cli-person' });
  assert.equal(r2.kind, 'ok');
  assert.deepEqual(JSON.parse(n2.providerChains), { design: ['retired-provider'] });

  // 3. Unparseable JSON with quota off does not block changing qa's reasoning level.
  const { service: s3, nativeRaw: n3 } = makeMemoryService({
    native: { quotaPolicy: 'off', providerChains: '{not-json' },
    factories: [makeFactory('APP')],
  });
  await s3.initializeExistingFactories();
  const r3 = await s3.apply(await s3.read({ kind: 'defaults' }), {
    kind: 'set', key: 'qa', value: { providerId: 'codex', model: null, reasoningLevel: 'high' },
  }, { kind: 'cli-person' });
  assert.equal(r3.kind, 'ok');
  assert.equal(n3.providerChains, '{not-json');
});

test('R3-4: saving a list with both a model entry and a plain entry for the same provider drops neither', () => {
  const saved = [
    { provider: 'claude-code', model: 'claude-opus-4' },
    { provider: 'claude-code' },
    { provider: 'codex' },
  ];
  const res = applyChainWithRoster(
    'plan',
    { providerId: 'claude-code', model: null, reasoningLevel: null },
    null,
    saved,
    [{ provider: 'claude-code', model: 'claude-opus-4' }, 'claude-code', 'codex'],
  );
  assert.equal(res.ok, true);
  assert.equal(res.entries.length, 3);
  assert.deepEqual(res.entries, saved);
  assert.deepEqual(res.displaced, []);
});

test('R3-sec: archived project role edit still enforces authority when it drops shadowPrs to 0', async () => {
  const { service } = makeMemoryService({
    native: { shadowMode: 'next', shadowPrs: 9 },
    factories: [makeFactory('ARCH', { archivedAt: '2026-01-01T00:00:00Z' })],
  });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'project', prefix: 'ARCH' });
  const byShadow = await service.apply(snap, {
    kind: 'set', key: 'shadow', value: { providerId: 'codex', model: null, reasoningLevel: null },
  }, { kind: 'page' });
  assert.equal(byShadow.kind, 'invalid');
  assert.equal(byShadow.errors[0].code, 'terminal_only');

  const byComparison = await service.apply(snap, {
    kind: 'set', key: 'comparison', value: { providerId: 'codex', model: null, reasoningLevel: null },
  }, { kind: 'page' });
  assert.equal(byComparison.kind, 'invalid');
  assert.equal(byComparison.errors[0].code, 'terminal_only');
});

// ----- PR #7 round 4 regression tests -----

test('R4-2: preset apply accepts plain and mixed saved lists in both off and balanced modes without altering exact proposal', async () => {
  const cases = [
    ['claude-code'],
    ['claude-code', 'codex'],
    [{ provider: 'claude-code', model: 'claude-opus-4' }, 'claude-code', 'codex'],
    [{ provider: 'claude-code', model: 'claude-opus-4' }],
  ];
  for (const mode of ['off', 'balanced']) {
    for (const savedList of cases) {
      const { service, nativeRaw, getRoster } = makeMemoryService({
        native: {
          quotaPolicy: mode,
          providerChains: JSON.stringify({ build: ['codex'], review1: ['claude-code'], security: savedList }),
        },
        factories: [makeFactory('APP')],
      });
      await service.initializeExistingFactories();
      const snap = await service.read({ kind: 'defaults' });
      const proposed = { providerId: 'claude-code', model: null, reasoningLevel: 'high' };
      const res = await service.apply(snap, {
        kind: 'preset',
        preset: 'max-depth',
        seats: [{ key: 'security', proposed }],
      }, { kind: 'page' });
      assert.equal(res.kind, 'ok', `mode=${mode} list=${JSON.stringify(savedList)} got ${JSON.stringify(res)}`);
      assert.deepEqual(getRoster().roles.security, proposed, `mode=${mode} list=${JSON.stringify(savedList)} role must equal previewed proposal`);
      assert.deepEqual(JSON.parse(nativeRaw.providerChains).security, savedList, `mode=${mode} list=${JSON.stringify(savedList)} list must stay intact`);
    }
  }
});
