import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith("./") && !/\.[a-z]+$/.test(specifier)) {
    return next(`${specifier}.ts`, context);
  }
  return next(specifier, context);
} });

const {
  QUOTA_MAX_AGE_MS,
  QUOTA_RECENT_MAX_AGE_MS,
  QUOTA_START_WAIT_MS,
  QUOTA_USAGE_TIMEOUT_MS,
  catalogKey,
  classifyUsageErrorMessage,
  formatQuotaAgeShort,
  normalizeQuotaBatch,
  parseResetMs,
  parseWindowDurationHours,
  pruneQuotaRefusals,
  quotaPolicyAllowsWindows,
  resolveQuotaBatch,
  updateCachedProviderEntries,
} = await import("./quota.ts");
const { headroom, quotaOK } = await import("./routing.ts");

const NOW = Date.parse("2027-01-01T12:00:00.000Z");
const futureIso = (ms) => new Date(NOW + ms).toISOString();
const pastIso = (ms) => new Date(NOW - ms).toISOString();

function okUsage(providerId, windows, extra = {}) {
  return {
    [providerId]: {
      status: "ok",
      accountEmail: null,
      planLabel: null,
      windows,
      ...extra,
    },
  };
}

function catalog(pairs) {
  return { status: "ok", pairs };
}

test("quota freshness enforces 29999ms fresh, 30000ms stale, and negative age stale", () => {
  const obs = [
    { hostId: "fresh", startedAtMs: NOW - 29_999, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 10, resetsAt: null }]) },
    { hostId: "stale", startedAtMs: NOW - QUOTA_MAX_AGE_MS, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 10, resetsAt: null }]) },
    { hostId: "future", startedAtMs: NOW + 1, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 10, resetsAt: null }]) },
    { hostId: "badtime", startedAtMs: Number.NaN, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 10, resetsAt: null }]) },
  ];
  const result = normalizeQuotaBatch({
    observations: obs,
    candidates: obs.map(o => ({ hostId: o.hostId, providerId: "codex", model: null })),
    catalogs: new Map(),
    nowMs: NOW,
  });

  const [fresh, stale, future, bad] = result.readings;
  assert.equal(fresh.freshness, "fresh");
  assert.equal(fresh.state, "known");
  assert.equal(fresh.remainingPercent, 90);
  assert.equal(fresh.observedAtMs, NOW - 29_999);

  assert.equal(stale.freshness, "stale");
  assert.equal(stale.state, "unknown");
  assert.equal(stale.remainingPercent, null);
  assert.equal(stale.observedAtMs, null);
  assert.deepEqual(stale.reasons, ["stale_observation"]);
  assert.deepEqual(stale.windows, []);

  assert.equal(future.freshness, "stale");
  assert.equal(future.state, "unknown");
  assert.equal(future.observedAtMs, null);
  assert.deepEqual(future.reasons, ["future_observation"]);

  assert.equal(bad.freshness, "unavailable");
  assert.equal(bad.state, "unknown");
  assert.equal(bad.observedAtMs, null);
  assert.deepEqual(bad.reasons, ["invalid_observation"]);
});

test("quota validation handles zero, 100, fractions, resets, invalid percentages, and missing labels", () => {
  assert.deepEqual(parseResetMs(null), { ok: true, ms: null });
  assert.equal(parseResetMs("2027-01-01T13:00:00Z").ok, true);
  assert.equal(parseResetMs("2027-01-01T13:00:00+02:00").ok, true);
  assert.equal(parseResetMs("2027-01-01T13:00:00").ok, false); // missing timezone
  assert.equal(parseResetMs("2027-02-30T13:00:00Z").ok, false); // calendar rollover
  assert.equal(parseResetMs("not-a-date").ok, false);
  assert.equal(parseResetMs(12345).ok, false);

  assert.equal(parseWindowDurationHours("5h"), 5);
  assert.equal(parseWindowDurationHours("5 hours"), 5);
  assert.equal(parseWindowDurationHours("Weekly limit"), 168);
  assert.equal(parseWindowDurationHours("Current session"), null);
  assert.equal(parseWindowDurationHours("arbitrary custom"), null);
  assert.equal(parseWindowDurationHours(undefined), null);

  const batch = normalizeQuotaBatch({
    observations: [
      { hostId: "zero", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 0, resetsAt: null }]) },
      { hostId: "full", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 100, resetsAt: null }]) },
      { hostId: "frac", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 40, resetsAt: null }, { usedPercent: 85.5, resetsAt: futureIso(3600_000) }]) },
      { hostId: "expiredOnly", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 100, resetsAt: pastIso(1) }, { label: "5h", usedPercent: 100, resetsAt: new Date(NOW).toISOString() }]) },
      { hostId: "expiredPlusZero", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 100, resetsAt: pastIso(1000) }, { label: "5h", usedPercent: 0, resetsAt: futureIso(3600_000) }]) },
      { hostId: "fullPlusBad", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 100, resetsAt: null }, { label: "5h", usedPercent: Number.NaN, resetsAt: null }]) },
      { hostId: "badPct", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 101, resetsAt: null }, { label: "5h", usedPercent: 25, resetsAt: futureIso(3600_000) }]) },
      { hostId: "badInf", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: Infinity, resetsAt: null }]) },
      { hostId: "badStr", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: "50", resetsAt: null }]) },
      { hostId: "badReset", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 100, resetsAt: "2027-01-02T00:00:00" }]) },
    ],
    candidates: ["zero", "full", "frac", "expiredOnly", "expiredPlusZero", "fullPlusBad", "badPct", "badInf", "badStr", "badReset"].map(hostId => ({
      hostId, providerId: "codex", model: null,
    })),
    catalogs: new Map(),
    nowMs: NOW,
  });

  const byHost = Object.fromEntries(batch.readings.map(r => [r.hostId, r]));
  assert.equal(byHost.zero.remainingPercent, 100);
  assert.equal(byHost.full.remainingPercent, 0);
  assert.equal(byHost.frac.remainingPercent, 14.5);
  assert.equal(byHost.frac.windows[1].durationHours, null); // missing label leaves duration unknown, not incomplete
  assert.equal(byHost.expiredOnly.state, "unknown");
  assert.deepEqual(byHost.expiredOnly.reasons, ["no_live_windows"]);
  assert.equal(byHost.expiredPlusZero.state, "known");
  assert.equal(byHost.expiredPlusZero.remainingPercent, 100);
  assert.equal(byHost.fullPlusBad.state, "known");
  assert.equal(byHost.fullPlusBad.remainingPercent, 0);
  assert.equal(byHost.fullPlusBad.hasIncompleteWindow, true);
  assert.equal(byHost.badPct.state, "unknown");
  assert.equal(byHost.badPct.remainingPercent, null);
  assert.equal(byHost.badPct.windows.length, 1); // valid constraint kept for quotaOK!
  assert.equal(byHost.badPct.windows[0].usedPercent, 25);
  assert.equal(byHost.badInf.state, "unknown");
  assert.equal(byHost.badStr.state, "unknown");
  assert.equal(byHost.badReset.state, "unknown");
  assert.equal(byHost.badReset.hasIncompleteWindow, true);
});

test("quota floors and pacing apply to valid constraints even when reading is incomplete", () => {
  const batch = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("codex", [
          { label: "5h", usedPercent: 75, resetsAt: futureIso(4 * 3600_000) },
          { label: "Weekly", usedPercent: Number.NaN, resetsAt: null },
        ]),
      },
    ],
    candidates: [{ hostId: "a", providerId: "codex", model: null }],
    catalogs: new Map(),
    nowMs: NOW,
  });
  const r = batch.readings[0];
  assert.equal(r.state, "unknown");
  assert.equal(r.hasIncompleteWindow, true);
  assert.equal(quotaPolicyAllowsWindows("balanced", r.windows, NOW), false);
  assert.equal(quotaPolicyAllowsWindows("critical_ops", r.windows, NOW), false); // pacing fails at 75% used with 80% left
  assert.equal(quotaOK("balanced", r.windows, NOW), false);
  assert.equal(quotaOK("exhausted", r.windows, NOW), true);
  assert.equal(headroom(r.windows, NOW), 25);
});

test("shared-account pooling groups fresh reports, discards stale identity, and handles order independence", () => {
  for (const order of [["a", "b"], ["b", "a"]]) {
    const obsMap = {
      a: { hostId: "a", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 10, resetsAt: null }], { accountEmail: " Shared@Example.Test " }) },
      b: { hostId: "b", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 90, resetsAt: null }], { accountEmail: "shared@example.test" }) },
    };
    const res = normalizeQuotaBatch({
      observations: order.map(id => obsMap[id]),
      candidates: order.map(hostId => ({ hostId, providerId: "codex", model: null })),
      catalogs: new Map(),
      nowMs: NOW,
    });
    assert.equal(res.pools.length, 1);
    assert.equal(res.pools[0].shared, true);
    assert.equal(res.pools[0].hostIds.length, 2);
    for (const reading of res.readings) {
      assert.equal(reading.pool.id, res.pools[0].id);
      assert.equal(reading.state, "known");
      assert.equal(reading.remainingPercent, 10);
    }
    assert.doesNotMatch(JSON.stringify(res), /shared@example\.test/i);
  }

  // Stale peer discards windows and identity, so fresh host keeps 90% left.
  const stalePeer = normalizeQuotaBatch({
    observations: [
      { hostId: "a", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 10, resetsAt: null }], { accountEmail: "shared@example.test" }) },
      { hostId: "b", startedAtMs: NOW - 30_000, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 100, resetsAt: null }], { accountEmail: "shared@example.test" }) },
    ],
    candidates: [{ hostId: "a", providerId: "codex", model: null }, { hostId: "b", providerId: "codex", model: null }],
    catalogs: new Map(),
    nowMs: NOW,
  });
  assert.equal(stalePeer.readings[0].state, "known");
  assert.equal(stalePeer.readings[0].remainingPercent, 90);
  assert.equal(stalePeer.readings[1].state, "unknown");
  assert.equal(stalePeer.readings[1].freshness, "stale");
  assert.notEqual(stalePeer.readings[0].pool.id, stalePeer.readings[1].pool.id);

  // Identified error joins peer for shared exhaustion, but stays unknown on non-exhausted peer.
  const errWithExhausted = normalizeQuotaBatch({
    observations: [
      { hostId: "a", startedAtMs: NOW, status: "ok", usage: { codex: { status: "error", accountEmail: "shared@example.test", planLabel: "SECRET_PLAN", message: "SECRET_MSG" } } },
      { hostId: "b", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 100, resetsAt: null }], { accountEmail: "shared@example.test" }) },
    ],
    candidates: [{ hostId: "a", providerId: "codex", model: null }, { hostId: "b", providerId: "codex", model: null }],
    catalogs: new Map(),
    nowMs: NOW,
  });
  assert.equal(errWithExhausted.readings[0].state, "known");
  assert.equal(errWithExhausted.readings[0].remainingPercent, 0);
  assert.ok(errWithExhausted.readings[0].reasons.includes("usage_error"));
  assert.ok(errWithExhausted.readings[0].reasons.includes("shared_exhausted"));
  assert.doesNotMatch(JSON.stringify(errWithExhausted), /SECRET_PLAN|SECRET_MSG|shared@example\.test/);

  const errWithUsable = normalizeQuotaBatch({
    observations: [
      { hostId: "a", startedAtMs: NOW, status: "ok", usage: { codex: { status: "error", accountEmail: "shared@example.test", planLabel: null, message: "boom" } } },
      { hostId: "b", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 20, resetsAt: null }], { accountEmail: "shared@example.test" }) },
    ],
    candidates: [{ hostId: "a", providerId: "codex", model: null }, { hostId: "b", providerId: "codex", model: null }],
    catalogs: new Map(),
    nowMs: NOW,
  });
  assert.equal(errWithUsable.readings[0].state, "unknown");
  assert.equal(errWithUsable.readings[0].windows.length, 1);
  assert.equal(errWithUsable.readings[1].state, "known");
  assert.equal(errWithUsable.readings[1].remainingPercent, 80);

  // Distinct emails or anonymous/invalid emails do not merge.
  const unmerged = normalizeQuotaBatch({
    observations: [
      { hostId: "a", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 10, resetsAt: null }], { accountEmail: "not-an-email" }) },
      { hostId: "b", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 100, resetsAt: null }], { accountEmail: "not-an-email" }) },
      { hostId: "c", startedAtMs: NOW, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 100, resetsAt: null }], { accountEmail: "other@example.test" }) },
    ],
    candidates: ["a", "b", "c"].map(hostId => ({ hostId, providerId: "codex", model: null })),
    catalogs: new Map(),
    nowMs: NOW,
  });
  assert.equal(unmerged.pools.length, 3);
  assert.equal(unmerged.readings[0].remainingPercent, 90);
});

test("model-scoped projection handles Claude families, legacy labels, catalog aliases, ambiguity and missing catalogs", () => {
  // Claude global 20 + Opus 100 -> Sonnet 80, Opus 0, null 0.
  const claudeObs = [
    {
      hostId: "a",
      startedAtMs: NOW,
      status: "ok",
      usage: okUsage("claude-code", [
        { label: "Weekly limit", usedPercent: 20, resetsAt: null },
        { label: "Opus", kind: "weekly", model: "opus", usedPercent: 100, resetsAt: null },
      ]),
    },
  ];
  const claudeRes = normalizeQuotaBatch({
    observations: claudeObs,
    candidates: [
      { hostId: "a", providerId: "claude-code", model: "claude-sonnet-4-6" },
      { hostId: "a", providerId: "claude-code", model: "claude-opus-4-6" },
      { hostId: "a", providerId: "claude-code", model: null },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  });
  assert.equal(claudeRes.readings[0].remainingPercent, 80);
  assert.equal(claudeRes.readings[1].remainingPercent, 0);
  assert.equal(claudeRes.readings[2].remainingPercent, 0);

  // Legacy Claude labels when model metadata is absent.
  const legacyRes = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("claude-code", [
          { label: "Weekly limit", usedPercent: 20, resetsAt: null },
          { label: "Weekly Opus limit", usedPercent: 100, resetsAt: null },
        ]),
      },
    ],
    candidates: [
      { hostId: "a", providerId: "claude-code", model: "claude-sonnet-4-6" },
      { hostId: "a", providerId: "claude-code", model: "claude-opus-4-6" },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  });
  assert.equal(legacyRes.readings[0].remainingPercent, 80);
  assert.equal(legacyRes.readings[1].remainingPercent, 0);

  // Non-family catalog pairs: unique alias-a blocks alpha, excludes beta; unresolved or duplicate ambiguous retains.
  const pairsAB = [{ id: "alpha", model: "alias-a" }, { id: "beta", model: "alias-b" }];
  const nonFam = (extraPairs, scopeModel, target = "alpha") => normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("custom", [
          { label: "Weekly", usedPercent: 20, resetsAt: null },
          { label: "Scoped", model: scopeModel, usedPercent: 100, resetsAt: null },
        ]),
      },
    ],
    candidates: [{ hostId: "a", providerId: "custom", model: target }],
    catalogs: new Map([[catalogKey("a", "custom"), catalog([...pairsAB, ...extraPairs])]]),
    nowMs: NOW,
  }).readings[0].remainingPercent;

  assert.equal(nonFam([], "alias-a", "alpha"), 0);
  assert.equal(nonFam([], "alias-b", "alpha"), 80);
  assert.equal(nonFam([], "unknown-alias", "alpha"), 0);
  assert.equal(nonFam([{ id: "gamma", model: "alias-a" }], "alias-a", "beta"), 0);
  assert.equal(nonFam([{ id: "alpha", model: "alias-a" }], "alias-a", "beta"), 80);

  // Swapped aliases across A and B retain constraint on B targeting alpha in both orders.
  const pairsSwapped = [{ id: "alpha", model: "alias-b" }, { id: "beta", model: "alias-a" }];
  for (const order of [["a", "b"], ["b", "a"]]) {
    const obsMap = {
      a: { hostId: "a", startedAtMs: NOW, status: "ok", usage: okUsage("custom", [{ label: "S", model: "alias-a", usedPercent: 100, resetsAt: null }], { accountEmail: "x@y.z" }) },
      b: { hostId: "b", startedAtMs: NOW, status: "ok", usage: okUsage("custom", [{ label: "Weekly", usedPercent: 20, resetsAt: null }], { accountEmail: "x@y.z" }) },
    };
    const res = normalizeQuotaBatch({
      observations: order.map(id => obsMap[id]),
      candidates: [{ hostId: "b", providerId: "custom", model: "alpha" }],
      catalogs: new Map([
        [catalogKey("a", "custom"), catalog(pairsAB)],
        [catalogKey("b", "custom"), catalog(pairsSwapped)],
      ]),
      nowMs: NOW,
    });
    assert.equal(res.readings[0].remainingPercent, 0);
  }

  // Same alias-a reported on both A and B, A's catalog missing: B targeting beta MUST retain A's constraint!
  for (const order of [["a", "b"], ["b", "a"]]) {
    const obsMap = {
      a: { hostId: "a", startedAtMs: NOW, status: "ok", usage: okUsage("custom", [{ label: "S", model: "alias-a", usedPercent: 100, resetsAt: null }], { accountEmail: "x@y.z" }) },
      b: { hostId: "b", startedAtMs: NOW, status: "ok", usage: okUsage("custom", [{ label: "S", model: "alias-a", usedPercent: 100, resetsAt: null }, { label: "Weekly", usedPercent: 20, resetsAt: null }], { accountEmail: "x@y.z" }) },
    };
    const res = normalizeQuotaBatch({
      observations: order.map(id => obsMap[id]),
      candidates: [{ hostId: "b", providerId: "custom", model: "beta" }],
      catalogs: new Map([
        [catalogKey("a", "custom"), { status: "unavailable" }],
        [catalogKey("b", "custom"), catalog(pairsAB)],
      ]),
      nowMs: NOW,
    });
    assert.equal(res.readings[0].remainingPercent, 0);
  }
});

test("real-world provider statuses: antigravity error is unknown and opencode unauthenticated is excluded without leaking messages", () => {
  const res = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: {
          "acp-antigravity": { status: "error", message: "Antigravity returned invalid usage information", accountEmail: null, planLabel: null },
          "acp-opencode": { status: "unauthenticated" },
        },
      },
      {
        hostId: "b",
        startedAtMs: NOW,
        status: "ok",
        usage: {
          "acp-antigravity": { status: "error", message: "Antigravity returned invalid usage information", accountEmail: null, planLabel: null },
          "acp-opencode": { status: "ok", accountEmail: "dev@example.test", planLabel: "Go", windows: [{ label: "5 hour", usedPercent: 15, resetsAt: futureIso(3600_000) }] },
        },
      },
    ],
    candidates: [
      { hostId: "a", providerId: "acp-antigravity", model: null },
      { hostId: "a", providerId: "acp-opencode", model: null },
      { hostId: "b", providerId: "acp-opencode", model: null },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  });
  assert.equal(res.readings[0].state, "unknown");
  assert.deepEqual(res.readings[0].reasons, ["usage_error"]);
  assert.equal(res.readings[1].state, "unknown");
  assert.deepEqual(res.readings[1].reasons, ["unauthenticated"]);
  assert.equal(res.readings[2].state, "known");
  assert.equal(res.readings[2].remainingPercent, 85);
  assert.doesNotMatch(JSON.stringify(res), /Antigravity returned invalid|dev@example\.test/);
});

test("cross-provider same email never merges, conflicting metadata retains, and cross-catalog family conflict retains", () => {
  const crossProvider = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: {
          codex: { status: "ok", accountEmail: "same@example.test", planLabel: null, windows: [{ label: "Weekly", usedPercent: 100, resetsAt: null }] },
          "claude-code": { status: "ok", accountEmail: "same@example.test", planLabel: null, windows: [{ label: "Weekly", usedPercent: 10, resetsAt: null }] },
        },
      },
    ],
    candidates: [
      { hostId: "a", providerId: "codex", model: null },
      { hostId: "a", providerId: "claude-code", model: null },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  });
  assert.equal(crossProvider.readings[0].remainingPercent, 0);
  assert.equal(crossProvider.readings[1].remainingPercent, 90);
  assert.notEqual(crossProvider.readings[0].pool.id, crossProvider.readings[1].pool.id);

  // Conflicting window.model vs legacy label on claude-code retains conservatively as global.
  const conflictMeta = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("claude-code", [
          { label: "Weekly limit", usedPercent: 20, resetsAt: null },
          { label: "Weekly Opus limit", model: "claude-sonnet-4-6", usedPercent: 100, resetsAt: null },
        ]),
      },
    ],
    candidates: [{ hostId: "a", providerId: "claude-code", model: "claude-haiku-4-5" }],
    catalogs: new Map(),
    nowMs: NOW,
  });
  assert.equal(conflictMeta.readings[0].remainingPercent, 0);

  // Cross-catalog conflict where both families map to the same normalized id retains constraint.
  const crossCatalog = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("claude-code", [
          { label: "Opus", model: "claude-opus-4-6", usedPercent: 100, resetsAt: null },
        ], { accountEmail: "x@y.z" }),
      },
      {
        hostId: "b",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("claude-code", [
          { label: "Weekly", usedPercent: 20, resetsAt: null },
        ], { accountEmail: "x@y.z" }),
      },
    ],
    candidates: [{ hostId: "b", providerId: "claude-code", model: "claude-sonnet-4-6" }],
    catalogs: new Map([
      [catalogKey("a", "claude-code"), catalog([{ id: "shared-id", model: "claude-opus-4-6" }])],
      [catalogKey("b", "claude-code"), catalog([{ id: "shared-id", model: "claude-sonnet-4-6" }])],
    ]),
    nowMs: NOW,
  });
  assert.equal(crossCatalog.readings[0].remainingPercent, 0);
});

test("legacy quotaOK and headroom stay consistent on expired, zero, exhausted and malformed windows", () => {
  const w = (usedPercent, offsetMs, label = "5h") => ({ usedPercent, label, resetsAt: new Date(NOW + offsetMs).toISOString() });
  assert.equal(headroom([w(100, -1), w(0, 3600_000)], NOW), 100);
  assert.equal(headroom([w(100, -1)], NOW), -1);
  assert.equal(headroom([w(100, 3600_000), w(Number.NaN, 3600_000)], NOW), 0);
  assert.equal(headroom([w(50, 3600_000), w(Number.NaN, 3600_000)], NOW), -1);
  assert.equal(quotaOK("balanced", [w(20, 4 * 3600_000, "custom label")], NOW), true); // no pace inferred from custom label
  assert.equal(quotaOK("balanced", [w(81, 4 * 3600_000, "custom label")], NOW), false); // floor still enforced
  assert.equal(quotaOK("balanced", [w(100, 0)], NOW), true); // equal reset is expired
});

test("SF-2 review: live catalog shape keeps fable and opus limits, and catalog-derived family never excludes on missing or conflicting catalog", () => {
  // Live claude-code catalog shape: short aliases alongside full IDs and non-family rows.
  const livePairs = [
    { id: "opus", model: "opus" },
    { id: "fable", model: "fable" },
    { id: "sonnet", model: "sonnet" },
    { id: "haiku", model: "haiku" },
    { id: "claude-fable-5-2", model: "claude-fable-5-2" },
    { id: "claude-opus-4-6", model: "claude-opus-4-6" },
    { id: "claude-sonnet-4-6", model: "claude-sonnet-4-6" },
    { id: "opusplan", model: "opusplan" },
    { id: "default", model: "default" },
  ];
  const liveRes = (scopeModel, target) => normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("claude-code", [
          { label: "Weekly limit", usedPercent: 20, resetsAt: null },
          { label: scopeModel, kind: "weekly", model: scopeModel, usedPercent: 100, resetsAt: null },
        ]),
      },
    ],
    candidates: [{ hostId: "a", providerId: "claude-code", model: target }],
    catalogs: new Map([[catalogKey("a", "claude-code"), catalog(livePairs)]]),
    nowMs: NOW,
  }).readings[0].remainingPercent;

  assert.equal(liveRes("fable", "claude-fable-5-2"), 0);
  assert.equal(liveRes("fable", "claude-sonnet-4-6"), 80);
  assert.equal(liveRes("opus", "opusplan"), 0);
  assert.equal(liveRes("opus", "default"), 0);

  // Reviewer 2 #1: host A maps alias-a -> claude-opus-4, host B targets claude-sonnet-4.
  const sharedObs = [
    {
      hostId: "a",
      startedAtMs: NOW,
      status: "ok",
      usage: okUsage("custom", [
        { label: "Weekly", usedPercent: 20, resetsAt: null },
        { label: "Scoped", model: "alias-a", usedPercent: 100, resetsAt: null },
      ], { accountEmail: "shared@example.test" }),
    },
    {
      hostId: "b",
      startedAtMs: NOW,
      status: "ok",
      usage: okUsage("custom", [{ label: "Weekly", usedPercent: 20, resetsAt: null }], { accountEmail: "shared@example.test" }),
    },
  ];
  const missingCandCat = normalizeQuotaBatch({
    observations: sharedObs,
    candidates: [{ hostId: "b", providerId: "custom", model: "claude-sonnet-4" }],
    catalogs: new Map([
      [catalogKey("a", "custom"), catalog([{ id: "claude-opus-4", model: "alias-a" }])],
      [catalogKey("b", "custom"), { status: "unavailable" }],
    ]),
    nowMs: NOW,
  });
  assert.equal(missingCandCat.readings[0].remainingPercent, 0);

  const conflictingCandCat = normalizeQuotaBatch({
    observations: sharedObs,
    candidates: [{ hostId: "b", providerId: "custom", model: "claude-sonnet-4" }],
    catalogs: new Map([
      [catalogKey("a", "custom"), catalog([{ id: "claude-opus-4", model: "alias-a" }])],
      [catalogKey("b", "custom"), catalog([{ id: "beta", model: "alias-a" }])],
    ]),
    nowMs: NOW,
  });
  assert.equal(conflictingCandCat.readings[0].remainingPercent, 0);
});

test("SF-2 review: fresh identified report with unusable windows joins shared-account exhaustion veto", () => {
  const res = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: { codex: { status: "ok", accountEmail: "shared@example.test", planLabel: null, windows: null } },
      },
      {
        hostId: "b",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("codex", [{ label: "Weekly", usedPercent: 100, resetsAt: null }], { accountEmail: "shared@example.test" }),
      },
    ],
    candidates: [{ hostId: "a", providerId: "codex", model: null }, { hostId: "b", providerId: "codex", model: null }],
    catalogs: new Map(),
    nowMs: NOW,
  });
  assert.equal(res.pools.length, 1);
  assert.equal(res.readings[0].state, "known");
  assert.equal(res.readings[0].remainingPercent, 0);
  assert.ok(res.readings[0].reasons.includes("shared_exhausted"));
});

test("SF-32: Antigravity scopes Gemini and Claude/GPT groups in both directions with live and label-only shapes", () => {
  const liveClaudeExhausted = okUsage("acp-antigravity", [
    { label: "Gemini Models: Weekly Limit", kind: "weekly", model: "Gemini", usedPercent: 15, resetsAt: null },
    { label: "Gemini Models: Five Hour Limit", kind: "five-hour", model: "Gemini", usedPercent: 10, resetsAt: null },
    { label: "Claude and GPT models: Weekly Limit", kind: "weekly", model: "Claude and GPT", usedPercent: 100, resetsAt: null },
    { label: "Claude and GPT models: Five Hour Limit", kind: "five-hour", model: "Claude and GPT", usedPercent: 100, resetsAt: null },
  ]);
  const liveRes1 = normalizeQuotaBatch({
    observations: [{ hostId: "a", startedAtMs: NOW, status: "ok", usage: liveClaudeExhausted }],
    candidates: [
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-4-neon" },
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-4-carbon" },
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-helium" },
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-pro-orchestrator-neon" },
      { hostId: "a", providerId: "acp-antigravity", model: "claude-opus-5-5" },
      { hostId: "a", providerId: "acp-antigravity", model: "claude-sonnet-5-5" },
      { hostId: "a", providerId: "acp-antigravity", model: "gpt-5.4" },
      { hostId: "a", providerId: "acp-antigravity", model: null },
      { hostId: "a", providerId: "acp-antigravity", model: "o3" },
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-claude-hybrid" },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  }).readings;

  for (const idx of [0, 1, 2, 3]) {
    assert.equal(liveRes1[idx].state, "known");
    assert.equal(liveRes1[idx].remainingPercent, 85);
    assert.deepEqual(liveRes1[idx].reasons, ["ok"]);
    assert.equal(quotaOK("balanced", liveRes1[idx].windows, NOW), true);
    assert.equal(quotaOK("exhausted", liveRes1[idx].windows, NOW), true);
  }
  for (const idx of [4, 5, 6, 7, 8, 9]) {
    assert.equal(liveRes1[idx].state, "known");
    assert.equal(liveRes1[idx].remainingPercent, 0);
    assert.ok(liveRes1[idx].reasons.includes("exhausted"));
    assert.equal(quotaOK("exhausted", liveRes1[idx].windows, NOW), false);
  }

  // Reverse direction: Gemini exhausted, Claude and GPT healthy.
  const liveGeminiExhausted = okUsage("acp-antigravity", [
    { label: "Gemini Models: Weekly Limit", kind: "weekly", model: "Gemini", usedPercent: 100, resetsAt: null },
    { label: "Gemini Models: Five Hour Limit", kind: "five-hour", model: "Gemini", usedPercent: 40, resetsAt: null },
    { label: "Claude and GPT models: Weekly Limit", kind: "weekly", model: "Claude and GPT", usedPercent: 20, resetsAt: null },
    { label: "Claude and GPT models: Five Hour Limit", kind: "five-hour", model: "Claude and GPT", usedPercent: 5, resetsAt: null },
  ]);
  const liveRes2 = normalizeQuotaBatch({
    observations: [{ hostId: "a", startedAtMs: NOW, status: "ok", usage: liveGeminiExhausted }],
    candidates: [
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-4-neon" },
      { hostId: "a", providerId: "acp-antigravity", model: "claude-opus-5-5" },
      { hostId: "a", providerId: "acp-antigravity", model: "claude-sonnet-5-5" },
      { hostId: "a", providerId: "acp-antigravity", model: "gpt-5" },
      { hostId: "a", providerId: "acp-antigravity", model: null },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  }).readings;
  assert.equal(liveRes2[0].remainingPercent, 0);
  assert.equal(quotaOK("exhausted", liveRes2[0].windows, NOW), false);
  for (const idx of [1, 2, 3]) {
    assert.equal(liveRes2[idx].remainingPercent, 80);
    assert.equal(quotaOK("balanced", liveRes2[idx].windows, NOW), true);
  }
  assert.equal(liveRes2[4].remainingPercent, 0);

  // Label-only windows (without model metadata) scope the same way, case-insensitively.
  const labelOnly = okUsage("acp-antigravity", [
    { label: "gemini models: Weekly Limit", usedPercent: 100, resetsAt: null },
    { label: "Claude and GPT Models: Five Hour Limit", usedPercent: 25, resetsAt: null },
  ]);
  const labelRes = normalizeQuotaBatch({
    observations: [{ hostId: "a", startedAtMs: NOW, status: "ok", usage: labelOnly }],
    candidates: [
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-4-neon" },
      { hostId: "a", providerId: "acp-antigravity", model: "claude-opus-5-5" },
      { hostId: "a", providerId: "acp-antigravity", model: "gpt-4o" },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  }).readings;
  assert.equal(labelRes[0].remainingPercent, 0);
  assert.equal(labelRes[1].remainingPercent, 75);
  assert.equal(labelRes[2].remainingPercent, 75);

  const labelOnlyReverse = okUsage("acp-antigravity", [
    { label: "Gemini Models: Weekly Limit", usedPercent: 30, resetsAt: null },
    { label: "claude and gpt models: Weekly Limit", usedPercent: 100, resetsAt: null },
  ]);
  const labelRevRes = normalizeQuotaBatch({
    observations: [{ hostId: "a", startedAtMs: NOW, status: "ok", usage: labelOnlyReverse }],
    candidates: [
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-4-neon" },
      { hostId: "a", providerId: "acp-antigravity", model: "claude-opus-5-5" },
      { hostId: "a", providerId: "acp-antigravity", model: "gpt-4o" },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  }).readings;
  assert.equal(labelRevRes[0].remainingPercent, 70);
  assert.equal(labelRevRes[1].remainingPercent, 0);
  assert.equal(labelRevRes[2].remainingPercent, 0);

  // Claude and GPT share a single group on Antigravity: an Opus-scoped window still applies to Sonnet and GPT.
  const sharedGroupRes = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("acp-antigravity", [
          { label: "Claude and GPT models: Weekly Limit", model: "claude-opus-5-5", usedPercent: 100, resetsAt: null },
          { label: "Gemini Models: Weekly Limit", model: "Gemini", usedPercent: 10, resetsAt: null },
        ]),
      },
    ],
    candidates: [
      { hostId: "a", providerId: "acp-antigravity", model: "claude-sonnet-5-5" },
      { hostId: "a", providerId: "acp-antigravity", model: "gpt-5" },
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-4-neon" },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  }).readings;
  assert.equal(sharedGroupRes[0].remainingPercent, 0);
  assert.equal(sharedGroupRes[1].remainingPercent, 0);
  assert.equal(sharedGroupRes[2].remainingPercent, 90);
});

test("SF-32: unrecognized Antigravity labels, conflicts, incomplete windows, shared pooling, and other providers stay conservative", () => {
  // Unrecognized labels (with or without model metadata) and conflicting metadata count for every model.
  const cases = [
    okUsage("acp-antigravity", [
      { label: "Gemini Models: Weekly Limit", model: "Gemini", usedPercent: 10, resetsAt: null },
      { label: "Other Models: Weekly Limit", usedPercent: 100, resetsAt: null },
    ]),
    okUsage("acp-antigravity", [
      { label: "Gemini Models: Weekly Limit", model: "Gemini", usedPercent: 10, resetsAt: null },
      { label: "Experimental Models: Weekly Limit", model: "Experimental", usedPercent: 100, resetsAt: null },
    ]),
    // Unrecognized labels whose model field names a known group (bb strips trailing " models" for model).
    ...[
      { label: "Gemini and third-party models: Weekly Limit", model: "Gemini and third-party" },
      { label: "Non-Gemini models: Weekly Limit", model: "Non-Gemini" },
      { label: "Gemini and other models: Weekly Limit", model: "Gemini and other" },
      { label: "Account: Weekly Limit", model: "Gemini" },
      { label: "All Models: Weekly Limit", model: "Claude and GPT" },
      { label: "Gemini Models Weekly Limit", model: "Gemini" },
      { label: "Image Models: Weekly Limit", model: "Gemini Image" },
    ].map(({ label, model }) => okUsage("acp-antigravity", [
      { label: "Gemini Models: Weekly Limit", model: "Gemini", usedPercent: 10, resetsAt: null },
      { label: "Claude and GPT models: Weekly Limit", model: "Claude and GPT", usedPercent: 20, resetsAt: null },
      { label, model, usedPercent: 100, resetsAt: null },
    ])),
    okUsage("acp-antigravity", [
      { label: "Gemini Models: Weekly Limit", model: "Claude and GPT", usedPercent: 100, resetsAt: null },
      { label: "Claude and GPT models: Weekly Limit", model: "Claude and GPT", usedPercent: 20, resetsAt: null },
    ]),
    okUsage("acp-antigravity", [
      { label: "Gemini Models: Weekly Limit", model: "Experimental", usedPercent: 100, resetsAt: null },
      { label: "Claude and GPT models: Weekly Limit", model: "Claude and GPT", usedPercent: 20, resetsAt: null },
    ]),
  ];
  for (const usage of cases) {
    const readings = normalizeQuotaBatch({
      observations: [{ hostId: "a", startedAtMs: NOW, status: "ok", usage }],
      candidates: [
        { hostId: "a", providerId: "acp-antigravity", model: "gemini-4-neon" },
        { hostId: "a", providerId: "acp-antigravity", model: "claude-opus-5-5" },
        { hostId: "a", providerId: "acp-antigravity", model: "gpt-5" },
      ],
      catalogs: new Map(),
      nowMs: NOW,
    }).readings;
    for (const r of readings) assert.equal(r.remainingPercent, 0);
  }

  // An unrecognized label with partial usage still bounds both groups.
  const partialGlobal = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("acp-antigravity", [
          { label: "Gemini Models: Weekly Limit", model: "Gemini", usedPercent: 10, resetsAt: null },
          { label: "Claude and GPT models: Weekly Limit", model: "Claude and GPT", usedPercent: 20, resetsAt: null },
          { label: "Account Limit", usedPercent: 60, resetsAt: null },
        ]),
      },
    ],
    candidates: [
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-4-neon" },
      { hostId: "a", providerId: "acp-antigravity", model: "claude-opus-5-5" },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  }).readings;
  assert.equal(partialGlobal[0].remainingPercent, 40);
  assert.equal(partialGlobal[1].remainingPercent, 40);

  // Incomplete window in one group does not make the other group unknown.
  const incompleteRes = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("acp-antigravity", [
          { label: "Gemini Models: Weekly Limit", model: "Gemini", usedPercent: 15, resetsAt: null },
          { label: "Claude and GPT models: Weekly Limit", model: "Claude and GPT", usedPercent: Number.NaN, resetsAt: null },
        ]),
      },
    ],
    candidates: [
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-4-neon" },
      { hostId: "a", providerId: "acp-antigravity", model: "claude-opus-5-5" },
      { hostId: "a", providerId: "acp-antigravity", model: "gpt-5" },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  }).readings;
  assert.equal(incompleteRes[0].state, "known");
  assert.equal(incompleteRes[0].remainingPercent, 85);
  assert.equal(incompleteRes[1].state, "unknown");
  assert.equal(incompleteRes[1].hasIncompleteWindow, true);
  assert.equal(incompleteRes[2].state, "unknown");

  // Incomplete window with an unrecognized label makes both groups unknown.
  const incompleteUnknown = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("acp-antigravity", [
          { label: "Gemini Models: Weekly Limit", model: "Gemini", usedPercent: 15, resetsAt: null },
          { label: "Other Limit", usedPercent: Number.NaN, resetsAt: null },
        ]),
      },
    ],
    candidates: [
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-4-neon" },
      { hostId: "a", providerId: "acp-antigravity", model: "claude-opus-5-5" },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  }).readings;
  assert.equal(incompleteUnknown[0].state, "unknown");
  assert.equal(incompleteUnknown[1].state, "unknown");

  // Shared-account pooling keeps groups separate across hosts, while conflicting catalogs retain.
  const pooled = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("acp-antigravity", [
          { label: "Gemini Models: Weekly Limit", model: "Gemini", usedPercent: 10, resetsAt: null },
          { label: "Claude and GPT models: Weekly Limit", model: "Claude and GPT", usedPercent: 20, resetsAt: null },
        ], { accountEmail: "shared@example.test" }),
      },
      {
        hostId: "b",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("acp-antigravity", [
          { label: "Gemini Models: Weekly Limit", usedPercent: 10, resetsAt: null },
          { label: "Claude and GPT models: Weekly Limit", usedPercent: 100, resetsAt: null },
        ], { accountEmail: "shared@example.test" }),
      },
    ],
    candidates: [
      { hostId: "a", providerId: "acp-antigravity", model: "gemini-4-neon" },
      { hostId: "a", providerId: "acp-antigravity", model: "claude-opus-5-5" },
      { hostId: "a", providerId: "acp-antigravity", model: "gpt-5" },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  }).readings;
  assert.equal(pooled[0].remainingPercent, 90);
  assert.equal(pooled[1].remainingPercent, 0);
  assert.ok(pooled[1].reasons.includes("shared_exhausted"));
  assert.equal(pooled[2].remainingPercent, 0);
  assert.ok(pooled[2].reasons.includes("shared_exhausted"));

  // Cross-catalog conflict on acp-antigravity retains conservatively.
  const catalogConflict = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("acp-antigravity", [
          { label: "Gemini Models: Weekly Limit", model: "Gemini", usedPercent: 100, resetsAt: null },
        ], { accountEmail: "shared@example.test" }),
      },
      {
        hostId: "b",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("acp-antigravity", [
          { label: "Claude and GPT models: Weekly Limit", model: "Claude and GPT", usedPercent: 20, resetsAt: null },
        ], { accountEmail: "shared@example.test" }),
      },
    ],
    candidates: [{ hostId: "b", providerId: "acp-antigravity", model: "claude-opus-5-5" }],
    catalogs: new Map([
      [catalogKey("a", "acp-antigravity"), catalog([{ id: "shared-id", model: "gemini" }])],
      [catalogKey("b", "acp-antigravity"), catalog([{ id: "shared-id", model: "claude-opus-5-5" }])],
    ]),
    nowMs: NOW,
  }).readings;
  assert.equal(catalogConflict[0].remainingPercent, 0);

  // Other providers ignore Antigravity group labels.
  const otherProvider = normalizeQuotaBatch({
    observations: [
      {
        hostId: "a",
        startedAtMs: NOW,
        status: "ok",
        usage: okUsage("custom", [
          { label: "Gemini Models: Weekly Limit", usedPercent: 100, resetsAt: null },
          { label: "Claude and GPT models: Weekly Limit", usedPercent: 20, resetsAt: null },
        ]),
      },
    ],
    candidates: [{ hostId: "a", providerId: "custom", model: "claude-opus-5-5" }],
    catalogs: new Map(),
    nowMs: NOW,
  }).readings;
  assert.equal(otherProvider[0].remainingPercent, 0);
});

test("SF-56: constants, error classification, and short age formatting", () => {
  assert.equal(QUOTA_USAGE_TIMEOUT_MS, 15_000);
  assert.equal(QUOTA_START_WAIT_MS, 5_000);
  assert.equal(QUOTA_MAX_AGE_MS, 30_000);
  assert.equal(QUOTA_RECENT_MAX_AGE_MS, 10 * 60_000);
  assert.ok(QUOTA_RECENT_MAX_AGE_MS <= 10 * 60_000);

  assert.equal(
    classifyUsageErrorMessage("Error: `grok usage` can't show your plan's usage here yet. Run /usage inside grok instead."),
    "unsupported_usage",
  );
  assert.equal(classifyUsageErrorMessage("This provider doesn't report usage"), "unsupported_usage");
  assert.equal(classifyUsageErrorMessage("Not signed in. Please log in."), "unauthenticated");
  assert.equal(classifyUsageErrorMessage("502 Bad Gateway from usage endpoint"), "usage_error");
  assert.equal(classifyUsageErrorMessage(""), "usage_error");
  assert.equal(classifyUsageErrorMessage(null), "usage_error");

  assert.equal(formatQuotaAgeShort(9_000), "9s");
  assert.equal(formatQuotaAgeShort(45_000), "45s");
  assert.equal(formatQuotaAgeShort(125_000), "2m");
  assert.equal(formatQuotaAgeShort(3_600_000), "1h");
});

test("SF-56: resolveQuotaBatch reuses recent good readings within 10m, enforces reset time and refusals", () => {
  const cache = new Map();
  const initialNow = NOW;
  const goodObs = {
    hostId: "h1",
    startedAtMs: initialNow,
    status: "ok",
    usage: {
      codex: { status: "ok", accountEmail: "secret@example.test", planLabel: "Pro", windows: [{ label: "Weekly", usedPercent: 30, resetsAt: new Date(initialNow + 3_600_000).toISOString() }] },
      "claude-code": { status: "ok", accountEmail: "secret@example.test", windows: [{ label: "5h", usedPercent: 100, resetsAt: new Date(initialNow + 120_000).toISOString() }] },
      "acp-antigravity": { status: "ok", windows: [{ label: "Gemini Models: Five Hour Limit", model: "Gemini", usedPercent: 100, resetsAt: new Date(initialNow + 60_000).toISOString() }, { label: "Gemini Models: Weekly Limit", model: "Gemini", usedPercent: 20, resetsAt: new Date(initialNow + 86_400_000).toISOString() }] },
      muse: { status: "ok", windows: [] },
    },
  };
  const upd = updateCachedProviderEntries(cache, goodObs, initialNow + 1_000, initialNow + 1_000);
  assert.deepEqual(upd.updatedProviders.sort(), ["acp-antigravity", "claude-code", "codex"]);
  assert.equal(cache.has("muse"), false, "empty windows must not be cached as a good reading");

  const cachedByHost = new Map([["h1", cache]]);
  const candidates = [
    { hostId: "h1", providerId: "codex", model: null },
    { hostId: "h1", providerId: "claude-code", model: null },
    { hostId: "h1", providerId: "acp-antigravity", model: "gemini-4-neon" },
  ];

  // At +90s (before antigravity 60s? No, after 60s, before claude 120s): timeout reuses codex & claude, refuses antigravity (exhausted past reset)!
  const at90s = resolveQuotaBatch({
    liveObservations: [{ hostId: "h1", startedAtMs: initialNow + 85_000, status: "timeout" }],
    cachedByHost,
    candidates,
    catalogs: new Map(),
    nowMs: initialNow + 90_000,
  });
  const [codex90, claude90, ag90] = at90s.readings;
  assert.equal(codex90.reused, true);
  assert.equal(codex90.freshness, "stale");
  assert.equal(codex90.ageMs, 90_000);
  assert.equal(codex90.remainingPercent, 70);
  assert.equal(codex90.liveReason, "usage_timeout");
  assert.equal(codex90.canRetry, true);

  assert.equal(claude90.reused, true);
  assert.equal(claude90.remainingPercent, 0, "0% left before reset time stays 0%");

  assert.equal(ag90.reused, false, "0% exhausted reading past its reset time must not be reused");
  assert.equal(ag90.expiredExhausted, true);
  assert.equal(ag90.state, "unknown");
  assert.deepEqual(ag90.windows, []);

  // At +10m exact ceiling: cached codex is too old and is NOT reused.
  const at10m = resolveQuotaBatch({
    liveObservations: [{ hostId: "h1", startedAtMs: initialNow + 10 * 60_000 - 5_000, status: "timeout" }],
    cachedByHost,
    candidates: [{ hostId: "h1", providerId: "codex", model: null }],
    catalogs: new Map(),
    nowMs: initialNow + 10 * 60_000,
  });
  assert.equal(at10m.readings[0].reused, false);
  assert.equal(at10m.readings[0].state, "unknown");
  assert.deepEqual(at10m.readings[0].reasons, ["usage_timeout"]);

  // Quota refusal vetoes older cached reading AND even a fresh read started before the refusal.
  const refusal = { hostId: "h1", providerId: "codex", refusedAtMs: initialNow + 30_000, resetsAtMs: initialNow + 180_000 };
  const refusedCached = resolveQuotaBatch({
    liveObservations: [{ hostId: "h1", startedAtMs: initialNow + 60_000, status: "timeout" }],
    cachedByHost,
    refusals: [refusal],
    candidates: [{ hostId: "h1", providerId: "codex", model: null }],
    catalogs: new Map(),
    nowMs: initialNow + 65_000,
  }).readings[0];
  assert.equal(refusedCached.refused, true);
  assert.equal(refusedCached.reused, false);
  assert.equal(refusedCached.state, "unknown");
  assert.ok(refusedCached.reasons.includes("quota_refused"));

  const refusedStaleFresh = resolveQuotaBatch({
    liveObservations: [{ hostId: "h1", startedAtMs: initialNow + 20_000, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 10, resetsAt: null }]) }],
    refusals: [refusal],
    candidates: [{ hostId: "h1", providerId: "codex", model: null }],
    catalogs: new Map(),
    nowMs: initialNow + 40_000,
  }).readings[0];
  assert.equal(refusedStaleFresh.refused, true);
  assert.equal(refusedStaleFresh.state, "unknown");

  // Newer fresh read started after the refusal clears it for that batch.
  const newerFresh = resolveQuotaBatch({
    liveObservations: [{ hostId: "h1", startedAtMs: initialNow + 31_000, status: "ok", usage: okUsage("codex", [{ label: "Weekly", usedPercent: 10, resetsAt: null }]) }],
    refusals: [refusal],
    candidates: [{ hostId: "h1", providerId: "codex", model: null }],
    catalogs: new Map(),
    nowMs: initialNow + 40_000,
  }).readings[0];
  assert.equal(newerFresh.refused, false);
  assert.equal(newerFresh.state, "known");
  assert.equal(newerFresh.remainingPercent, 90);

  // Refusal expires after resetsAtMs.
  const refusalMap = new Map([["h1\0codex", refusal]]);
  pruneQuotaRefusals(refusalMap, initialNow + 180_000);
  assert.equal(refusalMap.size, 0);

  // No emails or plan labels leak in resolved output.
  assert.doesNotMatch(JSON.stringify(at90s), /secret@example\.test|Pro/);
});

test("SF-56: partly failing host, Grok unsupported, signed-out, checking, and fresh shared exhaustion veto", () => {
  const cache = new Map();
  updateCachedProviderEntries(cache, {
    hostId: "h1",
    startedAtMs: NOW - 60_000,
    status: "ok",
    usage: {
      codex: { status: "ok", accountEmail: "shared@example.test", windows: [{ label: "Weekly", usedPercent: 25, resetsAt: futureIso(86_400_000) }] },
    },
  }, NOW - 59_000, NOW - 59_000);

  const res = resolveQuotaBatch({
    liveObservations: [
      {
        hostId: "h1",
        startedAtMs: NOW,
        status: "ok",
        usage: {
          "claude-code": { status: "ok", windows: [{ label: "Weekly", usedPercent: 20, resetsAt: futureIso(86_400_000) }] },
          codex: { status: "error", message: "502 temporary outage" },
          "acp-grok": { status: "error", message: "Error: `grok usage` can't show your plan's usage here yet. Run /usage inside grok instead." },
          "acp-cursor": { status: "unauthenticated" },
          muse: { status: "ok", windows: [] },
        },
      },
      {
        hostId: "h2",
        startedAtMs: NOW,
        status: "ok",
        usage: {
          codex: { status: "ok", accountEmail: "shared@example.test", windows: [{ label: "Weekly", usedPercent: 100, resetsAt: futureIso(86_400_000) }] },
        },
      },
    ],
    cachedByHost: new Map([["h1", cache]]),
    candidates: [
      { hostId: "h1", providerId: "claude-code", model: null },
      { hostId: "h1", providerId: "codex", model: null },
      { hostId: "h1", providerId: "acp-grok", model: null },
      { hostId: "h1", providerId: "acp-cursor", model: null },
      { hostId: "h1", providerId: "muse", model: null },
    ],
    catalogs: new Map(),
    nowMs: NOW,
  });

  const [claude, codex, grok, cursor, muse] = res.readings;
  assert.equal(claude.state, "known");
  assert.equal(claude.remainingPercent, 80);
  assert.equal(claude.canRetry, false);

  // codex returned a fresh provider-level error without accountEmail: routing stays unknown (no stale reuse),
  // while lastGood (which has the shared email) is vetoed to 0% by h2's fresh shared exhaustion.
  assert.equal(codex.reused, false);
  assert.equal(codex.state, "unknown");
  assert.equal(codex.remainingPercent, null);
  assert.equal(codex.canRetry, true);
  assert.equal(codex.lastGood?.remainingPercent, 0);
  assert.equal(codex.lastGood?.ageMs, 60_000);

  assert.equal(grok.state, "unknown");
  assert.deepEqual(grok.reasons, ["unsupported_usage"]);
  assert.equal(grok.canRetry, false);

  assert.equal(cursor.state, "unknown");
  assert.deepEqual(cursor.reasons, ["unauthenticated"]);
  assert.equal(cursor.canRetry, false);

  assert.equal(muse.state, "unknown");
  assert.deepEqual(muse.reasons, ["empty_windows"]);
  assert.equal(muse.canRetry, false);

  assert.doesNotMatch(JSON.stringify(res), /shared@example\.test|502 temporary outage|grok usage/);

  // While checking is true, cached reading stays reused with checking: true and canRetry: false.
  const checkingRes = resolveQuotaBatch({
    liveObservations: [{ hostId: "h1", startedAtMs: NOW, status: "missing" }],
    checkingHosts: new Set(["h1"]),
    cachedByHost: new Map([["h1", cache]]),
    candidates: [{ hostId: "h1", providerId: "codex", model: null }],
    catalogs: new Map(),
    nowMs: NOW,
  }).readings[0];
  assert.equal(checkingRes.reused, true);
  assert.equal(checkingRes.checking, true);
  assert.equal(checkingRes.canRetry, false);
  assert.equal(checkingRes.remainingPercent, 75);
});
