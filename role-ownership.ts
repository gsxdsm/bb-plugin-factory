// Pure shared role editor model (SF-13 PR #14 round 4 replacement).
// Zero Node-only imports so both the server and the Factory settings page run the exact same open -> edit -> pack rule.
// Field mapping: role.provider <-> exec.providerId, role.custom <-> shadowCustomModel.
// null means dynamic provider/model default, never a catalog snapshot.
import type { AgentKey, Exec } from "./roster";
import { defaultChain, type ChainEntry } from "./routing";

export type RawWireEntry =
  | string
  | {
    provider: string;
    model: string;
    reasoningLevel?: string;
    quotaSource?: string;
  };

export type RoleRowValue = {
  provider: string;
  model: string | null;
  reasoningLevel: string | null;
  quotaSource: string | null;
  custom: string | null;
};

export type DraftRow = RoleRowValue & {
  preferObject?: boolean;
};

export type DraftBase = {
  role: RoleRowValue;
  entries: RawWireEntry[] | null;
  builtin: RawWireEntry[];
  off: boolean;
  rows: DraftRow[];
  /** Optional role key so `packRoleDraft` computes the built-in list from the new role's provider. */
  agentRole?: AgentKey;
};

export type RoleDraft = {
  base: DraftBase;
  rows: DraftRow[];
  /** Separate active "Runs now" row when `off` and `rows[0]` differs from the role. Never enters `rows` or counts toward 8. */
  active: RoleRowValue | null;
};

export type RoleDraftEdit =
  | ["move", number, number]
  | ["remove", number]
  | ["add", number, string]
  | ["provider", number, string]
  | ["model", number, string | null]
  | ["reasoningLevel", number, string | null]
  | ["quotaSource", number, string | null]
  | ["custom", number, string | null]
  | ["default", number];

export type StoredRoleState = {
  role: RoleRowValue;
  entries: RawWireEntry[] | null;
  builtin: RawWireEntry[];
  off: boolean;
};

export type PackRoleResult =
  | { ok: true; stored: StoredRoleState }
  | { ok: false; index: number; error: string };

export const row = (
  provider: string,
  model: string | null = null,
  reasoningLevel: string | null = null,
  quotaSource: string | null = null,
  custom: string | null = null,
): RoleRowValue => ({ provider, model, reasoningLevel, quotaSource, custom });

const execution = (r: RoleRowValue): RoleRowValue =>
  row(r.provider, r.model, r.reasoningLevel, null, r.custom);

export const equalExec = (a: RoleRowValue, b: RoleRowValue): boolean =>
  a.provider === b.provider
  && a.model === b.model
  && a.reasoningLevel === b.reasoningLevel
  && a.custom === b.custom;

export const sameRow = (a: RoleRowValue, b: RoleRowValue): boolean =>
  equalExec(a, b) && a.quotaSource === b.quotaSource;

const sameList = (a: readonly RoleRowValue[], b: readonly RoleRowValue[]): boolean =>
  a.length === b.length && a.every((x, i) => sameRow(x, b[i]!));

export function readWireRow(wire: RawWireEntry, role: RoleRowValue): RoleRowValue {
  if (typeof wire === "string") {
    return wire === role.provider ? execution(role) : row(wire);
  }
  return row(wire.provider, wire.model, wire.reasoningLevel ?? null, wire.quotaSource ?? null, null);
}

/** Expand bare entries once against the saved role; keep every row independent thereafter. */
export function openRoleDraft(input: {
  role: RoleRowValue;
  entries: readonly RawWireEntry[] | null;
  builtin: readonly RawWireEntry[];
  off: boolean;
  agentRole?: AgentKey;
}): RoleDraft {
  const entries = input.entries === null ? null : input.entries.map((w) => (typeof w === "string" ? w : { ...w }));
  const builtin = input.builtin.map((w) => (typeof w === "string" ? w : { ...w }));
  const raw = entries ?? (!input.off && builtin.length > 0 ? builtin : [input.role.provider]);
  const rows: DraftRow[] = raw.map((w) => ({ ...readWireRow(w, input.role), preferObject: typeof w !== "string" }));
  const baseRows: DraftRow[] = rows.map((r) => ({ ...r }));
  const roleCopy = execution(input.role);
  return {
    base: {
      role: roleCopy,
      entries,
      builtin,
      off: input.off,
      rows: baseRows,
      ...(input.agentRole !== undefined ? { agentRole: input.agentRole } : {}),
    },
    rows,
    active: input.off && rows.length > 0 && !equalExec(roleCopy, rows[0]!) ? execution(roleCopy) : null,
  };
}

function clearDisplacedCustom(d: RoleDraft): RoleDraft {
  if (d.active !== null) {
    return d.rows.some((r) => r.custom !== null)
      ? { ...d, rows: d.rows.map((r) => (r.custom !== null ? { ...r, custom: null } : r)) }
      : d;
  }
  return d.rows.some((r, i) => i > 0 && r.custom !== null)
    ? { ...d, rows: d.rows.map((r, i) => (i > 0 && r.custom !== null ? { ...r, custom: null } : r)) }
    : d;
}

/** Edit one value row, move a whole row, add, or remove. Index -1 edits the separate `active` row. */
export function editRoleDraft(d: RoleDraft, op: RoleDraftEdit): RoleDraft {
  const [kind, i, value] = op;
  const rows = d.rows.slice();
  if (kind === "move") {
    if (i < 0 || i >= rows.length || value < 0 || value >= rows.length) return d;
    [rows[i], rows[value]] = [rows[value]!, rows[i]!];
    return clearDisplacedCustom({ ...d, rows });
  }
  if (kind === "remove") {
    if (i < 0 || i >= rows.length) return d;
    rows.splice(i, 1);
    return clearDisplacedCustom({ ...d, rows });
  }
  if (kind === "add") {
    rows.push({ ...row(value), preferObject: false });
    return clearDisplacedCustom({ ...d, rows });
  }
  const before = i === -1 ? d.active : rows[i];
  if (!before) return d;
  const after: DraftRow = kind === "provider"
    ? { ...row(value), preferObject: (before as DraftRow).preferObject }
    : kind === "default"
      ? { ...row(before.provider, null, null, before.quotaSource, before.custom), preferObject: (before as DraftRow).preferObject }
      : { ...before, [kind]: value };
  if (i === -1) return clearDisplacedCustom({ ...d, active: execution(after) });
  rows[i] = after;
  return clearDisplacedCustom({ ...d, rows });
}

/** The execution that will run after saving (`active` if separate, otherwise `rows[0]`). */
export function draftChoice(d: RoleDraft): RoleRowValue | undefined {
  return d.active ?? d.rows[0];
}

function objectFor(r: RoleRowValue): RawWireEntry {
  return {
    provider: r.provider,
    model: r.model!,
    ...(r.reasoningLevel !== null ? { reasoningLevel: r.reasoningLevel } : {}),
    ...(r.quotaSource !== null ? { quotaSource: r.quotaSource } : {}),
  };
}

/**
 * Encode the independent draft values into wire format, keeping existing forms when exact,
 * then reopen and compare every row in order and the running choice before returning success.
 */
export function packRoleDraft(d: RoleDraft): PackRoleResult {
  const { base, rows } = d;
  if (rows.length === 0) {
    return { ok: false, index: 0, error: "Add at least one provider." };
  }
  if (rows.length > 8) {
    return { ok: false, index: 8, error: "Keep at most 8 providers. Remove one before saving." };
  }
  const picked = draftChoice(d)!;
  // Enabled list order and a dormant role can already disagree; a tail edit must not rewrite the dormant role.
  const keep = !base.off && base.rows.length > 0 && equalExec(rows[0]!, base.rows[0]!);
  const role = keep ? execution(base.role) : execution(picked);
  const seen = new Set<string>();
  const entries: RawWireEntry[] = [];
  for (const [i, r] of rows.entries()) {
    const bare = sameRow(readWireRow(r.provider, role), r);
    const object = r.model !== null && r.custom === null;
    const candidates: RawWireEntry[] = [];
    if (bare) candidates.push(r.provider);
    if (object) candidates.push(objectFor(r));
    if (r.preferObject) candidates.reverse();
    const chosen = candidates.find((x) => !seen.has(JSON.stringify(x)));
    if (chosen === undefined) {
      const error = candidates.length
        ? "Remove this duplicate row, or pick a different provider or model."
        : r.quotaSource !== null && r.model === null
          ? "Pick a model, or set Quota source to \"Same as ...\" for this provider."
          : r.custom !== null
            ? "Keep custom model on row 1, or clear the Custom model ID field."
            : "Pick a specific model for this row, or remove this row.";
      return { ok: false, index: i, error };
    }
    entries.push(chosen);
    seen.add(JSON.stringify(chosen));
  }
  const nextBuiltin: RawWireEntry[] = base.agentRole
    ? defaultChain(base.agentRole, role.provider).map((e) => (
      e.model
        ? {
          provider: e.provider,
          model: e.model,
          ...(e.reasoningLevel !== undefined ? { reasoningLevel: e.reasoningLevel } : {}),
          ...(e.quotaSource !== undefined ? { quotaSource: e.quotaSource } : {}),
        }
        : e.provider
    ))
    : base.builtin;
  let absent = false;
  if (base.entries === null) {
    const backNull = openRoleDraft({
      role,
      entries: null,
      builtin: nextBuiltin,
      off: base.off,
      ...(base.agentRole !== undefined ? { agentRole: base.agentRole } : {}),
    });
    const backNullChoice = draftChoice(backNull);
    absent = sameList(backNull.rows, rows) && backNullChoice !== undefined && equalExec(backNullChoice, picked);
  }
  const stored: StoredRoleState = {
    role,
    entries: absent ? null : entries,
    builtin: absent ? nextBuiltin : base.builtin,
    off: base.off,
  };
  const back = openRoleDraft({
    ...stored,
    ...(base.agentRole !== undefined ? { agentRole: base.agentRole } : {}),
  });
  const backChoice = draftChoice(back);
  if (!sameList(back.rows, rows) || !backChoice || !equalExec(backChoice, picked)) {
    return {
      ok: false,
      index: 0,
      error: "Saved values would not match what is shown. Pick a specific model for each row, or click Cancel to discard your edits.",
    };
  }
  return { ok: true, stored };
}

/** Build the server-bound payload carrying the independent draft values so both sides run the same encoder. */
export function buildDraftApplyPayload(
  d: RoleDraft,
  options?: { role?: AgentKey },
):
  | {
    ok: true;
    payload: {
      providerId: string;
      model: string | null;
      reasoningLevel: string | null;
      entries: RawWireEntry[] | null;
      explicitList: true;
      draftRows: DraftRow[];
      draftActive: RoleRowValue | null;
      shadowCustomModel?: string | null;
    };
  }
  | { ok: false; index: number; error: string } {
  const packed = packRoleDraft(d);
  if (!packed.ok) return packed;
  const { role, entries } = packed.stored;
  return {
    ok: true,
    payload: {
      providerId: role.provider,
      model: role.model,
      reasoningLevel: role.reasoningLevel,
      entries,
      explicitList: true,
      draftRows: d.rows.map((r) => ({ ...r })),
      draftActive: d.active ? { ...d.active } : null,
      ...(options?.role === "shadow" ? { shadowCustomModel: role.custom } : {}),
    },
  };
}

export function roleRowFromExec(role: AgentKey, exec: Exec, shadowCustomModel: string | null): RoleRowValue {
  return row(
    exec.providerId,
    exec.model,
    exec.reasoningLevel,
    null,
    role === "shadow" ? shadowCustomModel : null,
  );
}

export function execFromRoleRow(r: RoleRowValue): Exec {
  return {
    providerId: r.provider,
    model: r.model,
    reasoningLevel: r.reasoningLevel,
  };
}

export function wireToChainEntries(entries: readonly RawWireEntry[] | null): ChainEntry[] | null {
  if (entries === null) return null;
  return entries.map((e) => (typeof e === "string" ? { provider: e } : { ...e }));
}
