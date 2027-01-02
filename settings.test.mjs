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
  createProviderChainsSettingSchema,
  machinePoolSettingSchema,
  providerChainsSettingSchema,
  resolveChainEntryDefaults,
  resolveEffectiveSettings,
} = await import('./settings.ts');
const {
  createPickerGuard,
  armPickerFromPointerDown,
  armPickerFromTouchStart,
  armPickerFromKeyDown,
  armPickerFromNativeChange,
  resetPickerGuard,
  acceptPickerChange,
} = await import('./picker-guard.ts');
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

// ----- PR #7 round 5: full tuple preservation & preset matrix -----

test('R5-1: registry defaultReader output parses cleanly against its own codec', () => {
  const native = baseNative({
    quotaPolicy: 'balanced',
    providerChains: JSON.stringify({
      build: ['codex', { provider: 'claude-code', model: 'claude-opus-4' }],
      qa: ['claude-code'],
    }),
  });
  const roster = baseRoster();
  for (const key of ['build', 'qa']) {
    const val = SETTINGS_REGISTRY[key].defaultReader(native, INITIAL_FACTORY_DEFAULTS, roster);
    const parsed = SETTINGS_REGISTRY[key].codec.safeParse(val);
    assert.equal(parsed.success, true, `${key} defaultReader rejected by codec: ${JSON.stringify(parsed.error?.issues)}`);
  }
});

test('R5-2: project reads dedupe exact duplicate chain entries', () => {
  const resolved = resolveEffectiveSettings({
    native: baseNative({ quotaPolicy: 'balanced' }),
    factoryDefaults: INITIAL_FACTORY_DEFAULTS,
    roster: baseRoster(),
    factory: makeFactory('APP', {
      settingsOverrides: {
        initialized: true,
        roles: {
          plan: {
            providerId: 'claude-code',
            model: null,
            reasoningLevel: null,
            entries: [
              'claude-code',
              { provider: 'codex', model: 'gpt-5-codex' },
              'claude-code',
              { provider: 'codex', model: 'gpt-5-codex' },
            ],
          },
        },
      },
    }),
  });
  assert.deepEqual(resolved.roles.plan.explicitEntries, [
    { provider: 'claude-code' },
    { provider: 'codex', model: 'gpt-5-codex' },
  ]);
});

test('R5-3: applyChainWithRoster keeps plain entry beside model entry, rejects ambiguous shorthand, reports dropped tuples, and preserves roster on unchanged save', () => {
  const piGlm = { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'acp-opencode' };
  const piOther = { provider: 'pi', model: 'other', reasoningLevel: 'low' };
  const codexGpt = { provider: 'codex', model: 'gpt-5-codex' };

  // Plain entry added BEFORE model entry keeps both in order.
  const before = applyChainWithRoster('security', { providerId: 'pi', model: 'glm', reasoningLevel: 'high' }, null, [piGlm], ['pi', piGlm]);
  assert.equal(before.ok, true);
  assert.deepEqual(before.entries, [{ provider: 'pi' }, piGlm]);

  // Plain entry added AFTER model entry keeps both in order.
  const after = applyChainWithRoster('security', { providerId: 'pi', model: 'glm', reasoningLevel: 'high' }, null, [piGlm], [piGlm, 'pi']);
  assert.equal(after.ok, true);
  assert.deepEqual(after.entries, [piGlm, { provider: 'pi' }]);

  // Unique replacement carries over prior object fields.
  const unique = applyChainWithRoster('security', { providerId: 'pi', model: 'glm', reasoningLevel: 'high' }, null, [piGlm, codexGpt], ['pi', codexGpt]);
  assert.equal(unique.ok, true);
  assert.deepEqual(unique.entries, [piGlm, codexGpt]);

  // Ambiguous shorthand (replacing multiple models of same provider with lone bare provider) is rejected.
  const ambig = applyChainWithRoster('security', { providerId: 'pi', model: 'glm', reasoningLevel: 'high' }, null, [piGlm, piOther], ['pi']);
  assert.equal(ambig.ok, false);
  assert.match(ambig.error, /ambiguous/i);

  // Removing one model while its provider remains reports the dropped tuple.
  const dropped = applyChainWithRoster('security', { providerId: 'pi', model: 'other', reasoningLevel: 'low' }, null, [piGlm, piOther], [piOther]);
  assert.equal(dropped.ok, true);
  assert.ok(dropped.displaced.some((d) => d.includes('pi/glm')), `expected pi/glm displaced, got ${JSON.stringify(dropped.displaced)}`);

  // Saving the exact same list unchanged preserves roster exec even when roster differs from entries[0].
  const unchanged = applyChainWithRoster('security', { providerId: 'pi', model: 'glm', reasoningLevel: 'high' }, null, [piOther, piGlm], [piOther, piGlm]);
  assert.equal(unchanged.ok, true);
  assert.deepEqual(unchanged.exec, { providerId: 'pi', model: 'glm', reasoningLevel: 'high' });
});

test('R5-4: full preset matrix across scope x off/exhausted preserves quotaSource, order, and 8-entry bounds', async () => {
  const models = {
    pi: [
      { id: 'glm', model: 'glm', isDefault: true, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'max' }] },
      { id: 'other', model: 'other', isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] },
    ],
    codex: [
      { id: 'gpt', model: 'gpt', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
    ],
    'claude-code': [
      { id: 'sonnet', model: 'sonnet', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
    ],
  };
  const providers = [
    { id: 'pi', available: true },
    { id: 'codex', available: true },
    { id: 'claude-code', available: true },
  ];

  const eight = Array.from({ length: 8 }, (_, i) => ({
    provider: 'pi', model: i === 7 ? 'glm' : `m${i}`, reasoningLevel: i === 7 ? 'max' : 'low', ...(i === 7 ? { quotaSource: 'src-7' } : {}),
  }));

  const matrixCases = [
    {
      name: 'spent source with high effort keeps quotaSource',
      roleExec: { providerId: 'pi', model: 'glm', reasoningLevel: 'high' },
      saved: [{ provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'acp-opencode' }, { provider: 'codex', model: 'gpt' }],
      proposed: { providerId: 'pi', model: 'glm', reasoningLevel: 'max' },
      expectOk: true,
      expectList: [
        { provider: 'pi', model: 'glm', reasoningLevel: 'max', quotaSource: 'acp-opencode' },
        { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'acp-opencode' },
        { provider: 'codex', model: 'gpt' },
      ],
    },
    {
      name: 'spent source with omitted effort keeps quotaSource',
      roleExec: { providerId: 'pi', model: 'glm', reasoningLevel: 'high' },
      saved: [{ provider: 'pi', model: 'glm', quotaSource: 'acp-opencode' }, { provider: 'codex', model: 'gpt' }],
      proposed: { providerId: 'pi', model: 'glm', reasoningLevel: 'max' },
      expectOk: true,
      expectList: [
        { provider: 'pi', model: 'glm', reasoningLevel: 'max', quotaSource: 'acp-opencode' },
        { provider: 'pi', model: 'glm', quotaSource: 'acp-opencode' },
        { provider: 'codex', model: 'gpt' },
      ],
    },
    {
      name: 'two pi models copy source only from matching model',
      roleExec: { providerId: 'pi', model: 'glm', reasoningLevel: 'high' },
      saved: [
        { provider: 'pi', model: 'other', quotaSource: 'other-src' },
        { provider: 'pi', model: 'glm', quotaSource: 'glm-src' },
      ],
      proposed: { providerId: 'pi', model: 'glm', reasoningLevel: 'max' },
      expectOk: true,
      expectList: [
        { provider: 'pi', model: 'glm', reasoningLevel: 'max', quotaSource: 'glm-src' },
        { provider: 'pi', model: 'other', quotaSource: 'other-src' },
        { provider: 'pi', model: 'glm', quotaSource: 'glm-src' },
      ],
    },
    {
      name: 'two pi models where promoted model has no source never borrows another model source',
      roleExec: { providerId: 'pi', model: 'glm', reasoningLevel: 'high' },
      saved: [
        { provider: 'pi', model: 'other', quotaSource: 'other-src' },
        { provider: 'pi', model: 'glm' },
      ],
      proposed: { providerId: 'pi', model: 'glm', reasoningLevel: 'max' },
      expectOk: true,
      expectList: [
        { provider: 'pi', model: 'glm', reasoningLevel: 'max' },
        { provider: 'pi', model: 'other', quotaSource: 'other-src' },
        { provider: 'pi', model: 'glm' },
      ],
    },
    {
      name: 'same model with two sources copies first source and keeps second behind it',
      roleExec: { providerId: 'pi', model: 'glm', reasoningLevel: 'high' },
      saved: [
        { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'spent-src' },
        { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'live-src' },
      ],
      proposed: { providerId: 'pi', model: 'glm', reasoningLevel: 'max' },
      expectOk: true,
      expectList: [
        { provider: 'pi', model: 'glm', reasoningLevel: 'max', quotaSource: 'spent-src' },
        { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'spent-src' },
        { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'live-src' },
      ],
    },
    {
      name: 'same model with no source first never steals source from second entry',
      roleExec: { providerId: 'pi', model: 'glm', reasoningLevel: 'high' },
      saved: [
        { provider: 'pi', model: 'glm', reasoningLevel: 'high' },
        { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'live-src' },
      ],
      proposed: { providerId: 'pi', model: 'glm', reasoningLevel: 'max' },
      expectOk: true,
      expectList: [
        { provider: 'pi', model: 'glm', reasoningLevel: 'max' },
        { provider: 'pi', model: 'glm', reasoningLevel: 'high' },
        { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'live-src' },
      ],
    },
    {
      name: '8 entries allow exact promotion by deduping before length check',
      roleExec: { providerId: 'pi', model: 'glm', reasoningLevel: 'high' },
      saved: eight,
      proposed: { providerId: 'pi', model: 'glm', reasoningLevel: 'max' },
      expectOk: true,
      expectList: [eight[7], ...eight.slice(0, 7)],
    },
    {
      name: '8 entries reject genuine 9th distinct tuple without writing',
      roleExec: { providerId: 'pi', model: 'other', reasoningLevel: 'low' },
      saved: eight,
      proposed: { providerId: 'pi', model: 'other', reasoningLevel: 'high' },
      expectOk: false,
    },
    {
      name: 'null model moves later matching provider entry to front keeping its model, effort, and quotaSource',
      roleExec: { providerId: 'claude-code', model: null, reasoningLevel: 'medium' },
      saved: [
        { provider: 'codex', model: 'gpt' },
        { provider: 'claude-code', model: 'sonnet', reasoningLevel: 'medium', quotaSource: 'cc-src' },
      ],
      proposed: { providerId: 'claude-code', model: null, reasoningLevel: 'high' },
      expectOk: true,
      expectList: [
        { provider: 'claude-code', model: 'sonnet', reasoningLevel: 'medium', quotaSource: 'cc-src' },
        { provider: 'codex', model: 'gpt' },
      ],
    },
    {
      name: 'null model with multiple matching provider entries moves the first one and keeps remaining order',
      roleExec: { providerId: 'claude-code', model: null, reasoningLevel: 'medium' },
      saved: [
        { provider: 'codex', model: 'gpt' },
        { provider: 'claude-code', model: 'sonnet', reasoningLevel: 'low', quotaSource: 'src-1' },
        { provider: 'claude-code', model: 'sonnet', reasoningLevel: 'medium', quotaSource: 'src-2' },
      ],
      proposed: { providerId: 'claude-code', model: null, reasoningLevel: 'high' },
      expectOk: true,
      expectList: [
        { provider: 'claude-code', model: 'sonnet', reasoningLevel: 'low', quotaSource: 'src-1' },
        { provider: 'codex', model: 'gpt' },
        { provider: 'claude-code', model: 'sonnet', reasoningLevel: 'medium', quotaSource: 'src-2' },
      ],
    },
    {
      name: 'null model with matching provider already first leaves list unchanged',
      roleExec: { providerId: 'claude-code', model: null, reasoningLevel: 'medium' },
      saved: [
        { provider: 'claude-code', model: 'sonnet', reasoningLevel: 'low', quotaSource: 'src-1' },
        { provider: 'codex', model: 'gpt' },
      ],
      proposed: { providerId: 'claude-code', model: null, reasoningLevel: 'high' },
      expectOk: true,
      expectList: [
        { provider: 'claude-code', model: 'sonnet', reasoningLevel: 'low', quotaSource: 'src-1' },
        { provider: 'codex', model: 'gpt' },
      ],
    },
    {
      name: 'null model moves later plain provider entry to front',
      roleExec: { providerId: 'claude-code', model: null, reasoningLevel: 'medium' },
      saved: [{ provider: 'codex', model: 'gpt' }, 'claude-code'],
      proposed: { providerId: 'claude-code', model: null, reasoningLevel: 'high' },
      expectOk: true,
      expectList: ['claude-code', { provider: 'codex', model: 'gpt' }],
    },
    {
      name: 'exact provider/model/effort match without quotaSource moves as-is instead of borrowing from different effort',
      roleExec: { providerId: 'pi', model: 'glm', reasoningLevel: 'high' },
      saved: [
        { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'spent-src' },
        { provider: 'pi', model: 'glm', reasoningLevel: 'max' },
      ],
      proposed: { providerId: 'pi', model: 'glm', reasoningLevel: 'max' },
      expectOk: true,
      expectList: [
        { provider: 'pi', model: 'glm', reasoningLevel: 'max' },
        { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'spent-src' },
      ],
    },
    {
      name: '8 entries move exact provider/model/effort match without quotaSource to front without rejecting',
      roleExec: { providerId: 'pi', model: 'glm', reasoningLevel: 'high' },
      saved: [
        { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'spent-src' },
        ...eight.slice(1, 7),
        { provider: 'pi', model: 'glm', reasoningLevel: 'max' },
      ],
      proposed: { providerId: 'pi', model: 'glm', reasoningLevel: 'max' },
      expectOk: true,
      expectList: [
        { provider: 'pi', model: 'glm', reasoningLevel: 'max' },
        { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'spent-src' },
        ...eight.slice(1, 7),
      ],
    },
  ];

  // Ensure models include m0..m6 for the 8-entry tests.
  for (let i = 0; i < 7; i++) {
    models.pi.push({ id: `m${i}`, model: `m${i}`, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] });
  }

  for (const scopeKind of ['defaults', 'project']) {
    for (const mode of ['off', 'exhausted']) {
      for (const tc of matrixCases) {
        const label = `${scopeKind}/${mode}: ${tc.name}`;
        const factory = makeFactory('APP', scopeKind === 'project' ? {
          settingsOverrides: {
            initialized: true,
            values: { quotaPolicy: mode },
            roles: {
              plan: { ...tc.roleExec, entries: tc.saved },
              build: { providerId: 'codex', model: 'gpt', reasoningLevel: 'medium', entries: [{ provider: 'codex', model: 'gpt' }] },
              review1: { providerId: 'claude-code', model: 'sonnet', reasoningLevel: 'medium', entries: [{ provider: 'claude-code', model: 'sonnet' }] },
            },
          },
        } : {});
        const { service, nativeRaw, factories, getRoster } = makeMemoryService({
          providers,
          models,
          native: {
            quotaPolicy: mode,
            providerChains: JSON.stringify({
              build: [{ provider: 'codex', model: 'gpt' }],
              review1: [{ provider: 'claude-code', model: 'sonnet' }],
              ...(scopeKind === 'defaults' ? { plan: tc.saved } : {}),
            }),
          },
          roster: baseRoster({
            roles: {
              build: { providerId: 'codex', model: 'gpt', reasoningLevel: 'medium' },
              review1: { providerId: 'claude-code', model: 'sonnet', reasoningLevel: 'medium' },
              plan: tc.roleExec,
            },
          }),
          factories: [factory],
        });
        await service.initializeExistingFactories();
        const scope = scopeKind === 'defaults' ? { kind: 'defaults' } : { kind: 'project', prefix: 'APP' };
        const beforeSnap = await service.read(scope);
        const res = await service.apply(beforeSnap, {
          kind: 'preset',
          preset: 'max-depth',
          seats: [{ key: 'plan', proposed: tc.proposed }],
        }, { kind: 'page' });
        if (!tc.expectOk) {
          assert.equal(res.kind, 'invalid', `${label}: expected invalid, got ${res.kind}`);
          // Nothing written.
          const afterSnap = await service.read(scope);
          assert.deepEqual(afterSnap.resolved.roles.plan.explicitEntries.length, 8, label);
          continue;
        }
        assert.equal(res.kind, 'ok', `${label}: got ${JSON.stringify(res)}`);
        const savedRole = scopeKind === 'defaults' ? getRoster().roles.plan : factories.get('APP').settingsOverrides.roles.plan;
        assert.deepEqual(
          { providerId: savedRole.providerId, model: savedRole.model, reasoningLevel: savedRole.reasoningLevel },
          tc.proposed,
          `${label}: exact proposed role`,
        );
        const savedList = scopeKind === 'defaults'
          ? JSON.parse(nativeRaw.providerChains).plan
          : factories.get('APP').settingsOverrides.roles.plan.entries;
        assert.deepEqual(savedList, tc.expectList, `${label}: full stored tuple sequence`);
      }
    }
  }
});

test('R5-5: mixed list round-trips, unchanged off preserves roster, and clear/reset work cleanly', async () => {
  const mixed = ['codex', { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'acp-opencode' }];
  const factory = makeFactory('APP', {
    settingsOverrides: {
      initialized: true,
      values: { quotaPolicy: 'off' },
      roles: {
        security: { providerId: 'pi', model: 'glm', reasoningLevel: 'high', entries: mixed },
      },
    },
  });
  const { service, nativeRaw, factories, getRoster } = makeMemoryService({
    providers: [{ id: 'codex', available: true }, { id: 'pi', available: true }, { id: 'claude-code', available: true }],
    models: {
      pi: [{ id: 'glm', model: 'glm', isDefault: true, defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }],
      codex: [{ id: 'gpt', model: 'gpt', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] }],
      'claude-code': [{ id: 'sonnet', model: 'sonnet', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] }],
    },
    native: { quotaPolicy: 'off', providerChains: JSON.stringify({ security: mixed }) },
    roster: baseRoster({ roles: { security: { providerId: 'pi', model: 'glm', reasoningLevel: 'high' } } }),
    factories: [factory],
  });
  await service.initializeExistingFactories();

  // Save mixed list unchanged with quota off: wire form & roster exec both stay intact.
  for (const scope of [{ kind: 'defaults' }, { kind: 'project', prefix: 'APP' }]) {
    const snap = await service.read(scope);
    const saved = await service.apply(snap, {
      kind: 'set',
      key: 'security',
      value: { providerId: 'pi', model: 'glm', reasoningLevel: 'high', entries: mixed },
    }, { kind: 'page' });
    assert.equal(saved.kind, 'ok', JSON.stringify(saved));
    if (scope.kind === 'defaults') {
      assert.deepEqual(JSON.parse(nativeRaw.providerChains).security, mixed);
      assert.deepEqual(getRoster().roles.security, { providerId: 'pi', model: 'glm', reasoningLevel: 'high' });
    } else {
      assert.deepEqual(factories.get('APP').settingsOverrides.roles.security.entries, mixed);
      assert.deepEqual(
        {
          providerId: factories.get('APP').settingsOverrides.roles.security.providerId,
          model: factories.get('APP').settingsOverrides.roles.security.model,
          reasoningLevel: factories.get('APP').settingsOverrides.roles.security.reasoningLevel,
        },
        { providerId: 'pi', model: 'glm', reasoningLevel: 'high' },
      );
    }
  }

  // Clear entries (entries: null) and reset project override to inherit defaults.
  const projSnap = await service.read({ kind: 'project', prefix: 'APP' });
  const withPlainAfter = await service.apply(projSnap, {
    kind: 'set',
    key: 'security',
    value: {
      providerId: 'pi',
      model: 'glm',
      reasoningLevel: 'high',
      entries: [{ provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'acp-opencode' }, 'pi'],
    },
  }, { kind: 'page' });
  assert.equal(withPlainAfter.kind, 'ok', JSON.stringify(withPlainAfter));
  assert.deepEqual(factories.get('APP').settingsOverrides.roles.security.entries, [
    { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'acp-opencode' },
    'pi',
  ]);

  const clearedSnap = await service.read({ kind: 'project', prefix: 'APP' });
  const cleared = await service.apply(clearedSnap, {
    kind: 'set',
    key: 'security',
    value: { providerId: 'pi', model: 'glm', reasoningLevel: 'high', entries: null },
  }, { kind: 'page' });
  assert.equal(cleared.kind, 'ok', JSON.stringify(cleared));
  assert.equal(factories.get('APP').settingsOverrides.roles.security.entries, null);

  const resetSnap = await service.read({ kind: 'project', prefix: 'APP' });
  const reset = await service.apply(resetSnap, { kind: 'reset', key: 'security' }, { kind: 'page' });
  assert.equal(reset.kind, 'ok', JSON.stringify(reset));
  assert.equal(factories.get('APP').settingsOverrides.roles?.security, undefined);
});

// ----- QA findings: picker guard & native providerChains schema -----

test('QA-2a: picker guard drops catalog-load auto-emits and only allows deliberate user changes', () => {
  const shadow = { providerId: 'acp-cursor', model: null, reasoningLevel: null };
  const autoEmit = { providerId: 'codex', model: 'gpt-6.3-astra', reasoningLevel: 'medium' };

  // Mount / catalog load with zero interaction: dropped.
  const guard = createPickerGuard();
  assert.equal(acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }), null);

  // Clicking only the trigger button to open the popover: still dropped.
  armPickerFromPointerDown(guard, true);
  assert.equal(acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }), null);

  // Pressing Enter on trigger wrapper: still dropped.
  armPickerFromKeyDown(guard, true, 'Enter');
  assert.equal(acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }), null);

  // Deliberate click inside popover portal: accepted and disarms afterwards.
  armPickerFromPointerDown(guard, false);
  assert.deepEqual(
    acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }),
    { providerId: 'codex', model: 'gpt-6.3-astra', reasoningLevel: 'medium' },
  );
  assert.equal(acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }), null);

  // Escape disarms even after portal interaction.
  armPickerFromPointerDown(guard, false);
  armPickerFromKeyDown(guard, false, 'Escape');
  assert.equal(acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }), null);

  // Portal Enter/Space arms and keeps null for unchanged default fields on the same provider.
  armPickerFromKeyDown(guard, false, 'Enter');
  assert.deepEqual(
    acceptPickerChange(guard, {
      exec: { providerId: 'codex', model: null, reasoningLevel: null },
      defaultModel: 'gpt-6.3-astra',
      defaultReasoning: 'medium',
      next: { providerId: 'codex', model: 'gpt-6.3-astra', reasoningLevel: 'high' },
    }),
    { providerId: 'codex', model: null, reasoningLevel: 'high' },
  );

  // Inline native select/input change arms too.
  armPickerFromNativeChange(guard);
  assert.deepEqual(
    acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }),
    { providerId: 'codex', model: 'gpt-6.3-astra', reasoningLevel: 'medium' },
  );

  // Touch inside popover portal arms; touch on trigger only does not.
  armPickerFromTouchStart(guard, true);
  assert.equal(acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }), null);
  armPickerFromTouchStart(guard, false);
  assert.deepEqual(
    acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }),
    { providerId: 'codex', model: 'gpt-6.3-astra', reasoningLevel: 'medium' },
  );

  // On the closed button, scroll keys, letters, Enter, Space, Tab, and modifiers save nothing.
  for (const ignored of ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', 'x', 'Enter', ' ', 'Tab', 'Shift', 'Control', 'Alt', 'Meta']) {
    armPickerFromKeyDown(guard, true, ignored);
    assert.equal(
      acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }),
      null,
      `expected closed-button key ${JSON.stringify(ignored)} to save nothing`,
    );
  }
  armPickerFromKeyDown(guard, true, 'r', true);
  assert.equal(acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }), null);
  armPickerFromKeyDown(guard, true, 'ArrowRight', true);
  assert.equal(acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }), null);

  // On the closed button, ArrowLeft and ArrowRight allow ONLY a reasoning-level change on the exact same provider and model.
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    armPickerFromKeyDown(guard, true, key);
    assert.deepEqual(
      acceptPickerChange(guard, {
        exec: { providerId: 'claude-code', model: null, reasoningLevel: 'medium' },
        defaultModel: 'claude-opus-4',
        defaultReasoning: 'medium',
        next: { providerId: 'claude-code', model: 'claude-opus-4', reasoningLevel: key === 'ArrowRight' ? 'high' : 'low' },
      }),
      { providerId: 'claude-code', model: null, reasoningLevel: key === 'ArrowRight' ? 'high' : 'low' },
      `expected closed-button ${key} reasoning change to save`,
    );
    // Reject late fallback provider switch after closed-button arrow press (even when key changed nothing).
    armPickerFromKeyDown(guard, true, key);
    assert.equal(
      acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }),
      null,
      `expected closed-button ${key} to reject provider switch`,
    );
    // Reject model change on the same provider after closed-button arrow press.
    armPickerFromKeyDown(guard, true, key);
    assert.equal(
      acceptPickerChange(guard, {
        exec: { providerId: 'claude-code', model: 'claude-opus-4', reasoningLevel: 'medium' },
        defaultModel: 'claude-opus-4',
        defaultReasoning: 'medium',
        next: { providerId: 'claude-code', model: 'claude-sonnet-4', reasoningLevel: key === 'ArrowRight' ? 'high' : 'low' },
      }),
      null,
      `expected closed-button ${key} to reject model change`,
    );
    // Inside the open popover, ArrowLeft and ArrowRight save reasoning changes too.
    armPickerFromKeyDown(guard, false, key);
    assert.deepEqual(
      acceptPickerChange(guard, {
        exec: { providerId: 'claude-code', model: null, reasoningLevel: 'medium' },
        defaultModel: 'claude-opus-4',
        defaultReasoning: 'medium',
        next: { providerId: 'claude-code', model: 'claude-opus-4', reasoningLevel: key === 'ArrowRight' ? 'high' : 'low' },
      }),
      { providerId: 'claude-code', model: null, reasoningLevel: key === 'ArrowRight' ? 'high' : 'low' },
      `expected open-popover ${key} to save`,
    );
  }

  // Inside the open popover, Enter, Space, and ArrowDown arm full selection changes.
  for (const key of ['Enter', ' ', 'ArrowDown']) {
    armPickerFromKeyDown(guard, false, key);
    assert.deepEqual(
      acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }),
      { providerId: 'codex', model: 'gpt-6.3-astra', reasoningLevel: 'medium' },
      `expected open-popover ${JSON.stringify(key)} to save`,
    );
  }

  // External exec update resets any armed flag.
  armPickerFromPointerDown(guard, false);
  resetPickerGuard(guard);
  assert.equal(acceptPickerChange(guard, { exec: shadow, defaultModel: null, defaultReasoning: null, next: autoEmit }), null);
});

test('QA-2b: providerChainsSettingSchema rejects broken JSON, unknown roles, empty lists, and bad entries synchronously without transforming', () => {
  const valid = [
    '',
    '  ',
    '{}',
    JSON.stringify({ build: ['codex', { provider: 'pi', model: 'glm', reasoningLevel: 'high', quotaSource: 'acp-opencode' }] }),
  ];
  for (const input of valid) {
    const res = providerChainsSettingSchema['~standard'].validate(input);
    assert.equal(res instanceof Promise, false, `must be synchronous for ${input}`);
    assert.equal(res.issues, undefined, `expected valid for ${input}, got ${JSON.stringify(res.issues)}`);
    assert.equal(res.value, input, `must not transform ${input}`);
  }
  const invalid = [
    '{not json',
    '[]',
    '"codex"',
    '{"unknownRole":["codex"]}',
    '{"build":[]}',
    '{"build":["codex","codex"]}',
    '{"build":[{"provider":"pi","model":"glm"},{"provider":"pi","model":"glm"}]}',
    '{"build":["a","b","c","d","e","f","g","h","i"]}',
    '{"build":[123]}',
    '{"build":[{"provider":"pi"}]}',
  ];
  for (const input of invalid) {
    const res = providerChainsSettingSchema['~standard'].validate(input);
    assert.equal(res instanceof Promise, false);
    assert.ok(Array.isArray(res.issues) && res.issues.length > 0, `expected rejection for ${input}`);
  }

  // Unchanged legacy entries on other roles pass while new mistakes are refused.
  for (const legacyBad of ['{"security":["codex"],"reviewer1":["codex"]}', '{"security":["codex"],"qa":[]}', '{"security":["codex"],"qa":[{"provider":"codex"}]}']) {
    const schema = createProviderChainsSettingSchema(() => legacyBad);
    const updatedSecurity = JSON.stringify({ ...JSON.parse(legacyBad), security: ['claude-code'] });
    const allowed = schema['~standard'].validate(updatedSecurity);
    assert.equal(allowed.issues, undefined, `expected unchanged legacy role to pass for ${legacyBad}`);
    const newBad = JSON.stringify({ ...JSON.parse(legacyBad), bogus: ['codex'] });
    const refused = schema['~standard'].validate(newBad);
    assert.ok(Array.isArray(refused.issues) && refused.issues.length > 0, `expected new bad role refused for ${legacyBad}`);
  }

  // machinePoolSettingSchema rejects empty items and duplicates without transforming.
  for (const ok of ['', '  ', 'a', 'a, b']) {
    const res = machinePoolSettingSchema['~standard'].validate(ok);
    assert.equal(res.issues, undefined, `expected valid machinePool for ${JSON.stringify(ok)}`);
    assert.equal(res.value, ok);
  }
  for (const bad of ['a,,b', ',a', 'a,', 'a,a', 'a, b, a']) {
    const res = machinePoolSettingSchema['~standard'].validate(bad);
    assert.ok(Array.isArray(res.issues) && res.issues.length > 0, `expected rejection for machinePool ${JSON.stringify(bad)}`);
  }
});

test('SF-13 PR 2: coupled write rollback restores both roster and providerChains on readback mismatch', async () => {
  const { createSettingsService } = await import('./settings-service.ts');
  let native = { quotaPolicy: 'balanced', providerChains: JSON.stringify({ build: ['claude-code'], review1: ['codex'] }), prReviews: true };
  let roster = { roles: Object.fromEntries(AGENT_KEYS.map(k => [k, { providerId: k === 'review1' ? 'codex' : 'claude-code', model: null, reasoningLevel: null }])), shadowCustomModel: null };
  let failReadbackOnce = false;
  const factory = makeFactory('SHOP', { settingsOverrides: { initialized: true } });

  const service = createSettingsService({
    pluginId: 'desvio-factory',
    readNativeRaw: async () => {
      if (failReadbackOnce) {
        failReadbackOnce = false;
        throw new Error('simulated readback error');
      }
      return { ...native };
    },
    writeNative: async (patch) => {
      const firstWrite = patch.providerChains === JSON.stringify({ build: ['acp-antigravity'], review1: ['codex'] });
      native = { ...native, ...patch };
      if (firstWrite) failReadbackOnce = true;
      return { ...native };
    },
    readRoster: async () => structuredClone(roster),
    writeRoster: async (next) => { roster = structuredClone(next); return structuredClone(roster); },
    readKv: async () => undefined,
    writeKv: async () => {},
    deleteKv: async () => {},
    listFactories: async () => [factory],
    findFactory: async () => factory,
    mutateFactory: async (_p, fn) => { fn(factory); return factory; },
    onFactoriesChanged: () => {},
  });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'defaults' });
  await assert.rejects(
    service.apply(snap, {
      kind: 'set',
      key: 'build',
      value: { providerId: 'acp-antigravity', model: null, reasoningLevel: null, entries: ['acp-antigravity'] },
    }, { kind: 'page' }),
    /providerChains write failed.*roster and providerChains was restored/,
  );
  assert.equal(roster.roles.build.providerId, 'claude-code');
  assert.equal(native.providerChains, JSON.stringify({ build: ['claude-code'], review1: ['codex'] }));
});

test('SF-13 PR 2: pause restores legacy KV flag and cache when mutateFactory fails', async () => {
  const { createSettingsService, PR_WATCH_PAUSED_PREFIX } = await import('./settings-service.ts');
  const kv = new Map();
  let native = { quotaPolicy: 'off', providerChains: '{}', prReviews: true };
  let roster = { roles: Object.fromEntries(AGENT_KEYS.map(k => [k, { providerId: 'claude-code', model: null, reasoningLevel: null }])), shadowCustomModel: null };
  const factory = makeFactory('SHOP', { settingsOverrides: { initialized: true } });

  const service = createSettingsService({
    pluginId: 'desvio-factory',
    readNativeRaw: async () => ({ ...native }),
    writeNative: async (patch) => { native = { ...native, ...patch }; return { ...native }; },
    readRoster: async () => structuredClone(roster),
    writeRoster: async (next) => { roster = structuredClone(next); return structuredClone(roster); },
    readKv: async (k) => kv.get(k),
    writeKv: async (k, v) => { kv.set(k, v); },
    deleteKv: async (k) => { kv.delete(k); },
    listFactories: async () => [factory],
    findFactory: async () => factory,
    mutateFactory: async () => { throw new Error('disk full'); },
    onFactoriesChanged: () => {},
  });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'project', prefix: 'SHOP' });
  await assert.rejects(
    service.apply(snap, { kind: 'set', key: 'prReviews', value: false }, { kind: 'page' }),
    /disk full/,
  );
  assert.equal(kv.has(`${PR_WATCH_PAUSED_PREFIX}SHOP`), false, 'legacy pause flag must be restored on failure');
  const eff = await service.effectiveFor(factory);
  assert.equal(eff.scalars.prReviews, true, 'effective prReviews must remain true after failed pause');
});

test('SF-50 #9: unchanged dormant unknown provider does not block list edits when quota routing is on', async () => {
  const { createSettingsService } = await import('./settings-service.ts');
  const kv = new Map();
  let native = { quotaPolicy: 'balanced', providerChains: JSON.stringify({ design: ['codex', 'claude-code'] }) };
  let roster = {
    roles: Object.fromEntries(AGENT_KEYS.map(k => [k, { providerId: k === 'design' ? 'retired-provider' : 'claude-code', model: null, reasoningLevel: null }])),
    shadowCustomModel: null,
  };
  const factory = makeFactory('SHOP', { settingsOverrides: { initialized: true } });

  const service = createSettingsService({
    pluginId: 'desvio-factory',
    readNativeRaw: async () => ({ ...native }),
    writeNative: async (patch) => { native = { ...native, ...patch }; return { ...native }; },
    readRoster: async () => structuredClone(roster),
    writeRoster: async (next) => { roster = structuredClone(next); return structuredClone(roster); },
    readKv: async (k) => kv.get(k),
    writeKv: async (k, v) => { kv.set(k, v); },
    deleteKv: async (k) => { kv.delete(k); },
    listFactories: async () => [factory],
    findFactory: async () => factory,
    mutateFactory: async (_p, fn) => { fn(factory); return factory; },
    onFactoriesChanged: () => {},
    listProviders: async () => [
      { id: 'codex', available: true },
      { id: 'claude-code', available: true },
      { id: 'acp-cursor', available: true },
    ],
    providerModels: async () => [],
  });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'defaults' });
  const okRes = await service.apply(snap, {
    kind: 'set',
    key: 'design',
    value: {
      providerId: 'retired-provider',
      model: null,
      reasoningLevel: null,
      entries: ['codex', 'claude-code', 'acp-cursor'],
      explicitList: true,
      draftRows: [
        { provider: 'codex', model: null, reasoningLevel: null, quotaSource: null, custom: null },
        { provider: 'claude-code', model: null, reasoningLevel: null, quotaSource: null, custom: null },
        { provider: 'acp-cursor', model: null, reasoningLevel: null, quotaSource: null, custom: null },
      ],
      draftActive: null,
    },
  }, { kind: 'page' });
  assert.equal(okRes.kind, 'ok', JSON.stringify(okRes));
  assert.ok(okRes.impact.warnings.some((w) => /retired-provider/.test(w)), 'expected warning for dormant retired provider');

  // Putting the retired provider into the active list must still be rejected.
  const badRes = await service.apply(okRes.snapshot, {
    kind: 'set',
    key: 'design',
    value: {
      providerId: 'retired-provider',
      model: null,
      reasoningLevel: null,
      entries: ['retired-provider', 'codex'],
      explicitList: true,
      draftRows: [
        { provider: 'retired-provider', model: null, reasoningLevel: null, quotaSource: null, custom: null },
        { provider: 'codex', model: null, reasoningLevel: null, quotaSource: null, custom: null },
      ],
      draftActive: null,
    },
  }, { kind: 'page' });
  assert.equal(badRes.kind, 'invalid');
  assert.equal(badRes.errors[0].code, 'unknown_provider');
});

test('SF-50 #8: settings service rejects draftActive when quota routing is now on', async () => {
  const { createSettingsService } = await import('./settings-service.ts');
  const kv = new Map();
  let native = { quotaPolicy: 'balanced', providerChains: JSON.stringify({ design: ['claude-code', 'codex'] }) };
  let roster = {
    roles: Object.fromEntries(AGENT_KEYS.map(k => [k, { providerId: 'codex', model: null, reasoningLevel: null }])),
    shadowCustomModel: null,
  };
  const factory = makeFactory('SHOP', { settingsOverrides: { initialized: true } });

  const service = createSettingsService({
    pluginId: 'desvio-factory',
    readNativeRaw: async () => ({ ...native }),
    writeNative: async (patch) => { native = { ...native, ...patch }; return { ...native }; },
    readRoster: async () => structuredClone(roster),
    writeRoster: async (next) => { roster = structuredClone(next); return structuredClone(roster); },
    readKv: async (k) => kv.get(k),
    writeKv: async (k, v) => { kv.set(k, v); },
    deleteKv: async (k) => { kv.delete(k); },
    listFactories: async () => [factory],
    findFactory: async () => factory,
    mutateFactory: async (_p, fn) => { fn(factory); return factory; },
    onFactoriesChanged: () => {},
    listProviders: async () => [
      { id: 'codex', available: true },
      { id: 'claude-code', available: true },
    ],
    providerModels: async () => [],
  });
  await service.initializeExistingFactories();
  const snap = await service.read({ kind: 'defaults' });
  const res = await service.apply(snap, {
    kind: 'set',
    key: 'design',
    value: {
      providerId: 'codex',
      model: null,
      reasoningLevel: 'high',
      entries: ['claude-code', 'codex'],
      explicitList: true,
      draftRows: [
        { provider: 'claude-code', model: null, reasoningLevel: null, quotaSource: null, custom: null },
        { provider: 'codex', model: null, reasoningLevel: null, quotaSource: null, custom: null },
      ],
      draftActive: { provider: 'codex', model: null, reasoningLevel: 'high', quotaSource: null, custom: null },
    },
  }, { kind: 'page' });
  assert.equal(res.kind, 'invalid');
  assert.match(res.errors[0].message, /Quota routing is now on/i);
});

test('SF-50 round 1: coupled roster + providerChains rollback sends 0 notices when confirmed restored and 1 uncertain notice when rollback fails', async () => {
  const { createSettingsService } = await import('./settings-service.ts');
  const makeSvc = ({ failRosterRollback }) => {
    const events = [];
    let native = { quotaPolicy: 'balanced', providerChains: JSON.stringify({ build: ['claude-code'], review1: ['codex'] }) };
    let roster = { roles: Object.fromEntries(AGENT_KEYS.map(k => [k, { providerId: 'claude-code', model: null, reasoningLevel: null }])), shadowCustomModel: null };
    const factory = makeFactory('SHOP', { settingsOverrides: { initialized: true } });
    let failNativeReadback = false;
    const service = createSettingsService({
      pluginId: 'desvio-factory',
      readNativeRaw: async () => {
        if (failNativeReadback) { failNativeReadback = false; throw new Error('native readback boom'); }
        return { ...native };
      },
      writeNative: async (patch) => {
        const isForward = patch.providerChains === JSON.stringify({ build: ['acp-antigravity'], review1: ['codex'] });
        native = { ...native, ...patch };
        if (isForward) failNativeReadback = true;
        return { ...native };
      },
      readRoster: async () => structuredClone(roster),
      writeRoster: async (next) => {
        if (failRosterRollback && next.roles.build.providerId === 'claude-code') throw new Error('roster rollback boom');
        roster = structuredClone(next);
        return structuredClone(roster);
      },
      readKv: async () => undefined,
      writeKv: async () => {},
      deleteKv: async () => {},
      listFactories: async () => [factory],
      findFactory: async () => factory,
      mutateFactory: async (_p, fn) => { fn(factory); return factory; },
      onFactoriesChanged: () => {},
    });
    return { service, events };
  };

  // Case A: rollback succeeds and is confirmed -> 0 notices.
  const okRollback = makeSvc({ failRosterRollback: false });
  await okRollback.service.initializeExistingFactories();
  const snapA = await okRollback.service.read({ kind: 'defaults' });
  await assert.rejects(
    okRollback.service.apply(snapA, {
      kind: 'set',
      key: 'build',
      value: { providerId: 'acp-antigravity', model: null, reasoningLevel: null, entries: ['acp-antigravity'] },
    }, { kind: 'page' }, undefined, { onCommitted: (_s, meta) => { okRollback.events.push(meta); } }),
    /roster and providerChains was restored/,
  );
  assert.equal(okRollback.events.length, 0);

  // Case B: roster rollback fails -> 1 uncertain notice.
  const badRollback = makeSvc({ failRosterRollback: true });
  await badRollback.service.initializeExistingFactories();
  const snapB = await badRollback.service.read({ kind: 'defaults' });
  await assert.rejects(
    badRollback.service.apply(snapB, {
      kind: 'set',
      key: 'build',
      value: { providerId: 'acp-antigravity', model: null, reasoningLevel: null, entries: ['acp-antigravity'] },
    }, { kind: 'page' }, undefined, { onCommitted: (_s, meta) => { badRollback.events.push(meta); } }),
    /roster rollback failed/,
  );
  assert.deepEqual(badRollback.events, [{ uncertain: true, changed: true }]);
});
