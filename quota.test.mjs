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
  catalogKey,
  normalizeQuotaBatch,
  parseResetMs,
  parseWindowDurationHours,
  quotaPolicyAllowsWindows,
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
