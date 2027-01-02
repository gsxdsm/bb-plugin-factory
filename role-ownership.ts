// Pure shared role editor model (SF-13 PR #14 round 8 single-projection rule).
// Zero Node-only imports so both the server and the Factory settings page run the exact same open -> edit -> project -> pack rule.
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
  /** Index into `base.rows` / `base.originBare` when opened; undefined for rows added during editing. */
  originIndex?: number;
};

export type DraftBase = {
  role: RoleRowValue;
  entries: RawWireEntry[] | null;
  builtin: RawWireEntry[];
  off: boolean;
  rows: DraftRow[];
  /** True for each opening row that came from a bare provider string. */
  originBare: boolean[];
  /** Optional role key so `packRoleDraft` computes the built-in list from the new role's provider. */
  agentRole?: AgentKey;
};

export type RoleDraft = {
  base: DraftBase;
  rows: DraftRow[];
  /** Separate active "Runs now" row when `off` and `rows[0]` differs from the role. Never enters `rows` or counts toward 8. */
  active: RoleRowValue | null;
  /** Single owner of the Shadow custom model ID for this draft. Never duplicated onto sibling rows. */
  custom: string | null;
};

export type ProjectedRow = RoleRowValue & {
  /** True when this row reflects the saved role (inherited bare reference or active role row). */
  followsRole: boolean;
};

export type ProjectedRoleDraft = {
  role: RoleRowValue;
  rows: ProjectedRow[];
  active: RoleRowValue | null;
  custom: string | null;
  customCleared: boolean;
  customClearedReason: "moved_first" | "replaced_provider" | null;
  customInactive: boolean;
  customDisabled: boolean;
  displacedCustom: string | null;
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
  | { ok: true; stored: StoredRoleState; projection: ProjectedRoleDraft }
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

const sameOrdinaryExec = (a: RoleRowValue, b: RoleRowValue): boolean =>
  a.provider === b.provider
  && a.model === b.model
  && a.reasoningLevel === b.reasoningLevel;

const sameOrdinary = (a: RoleRowValue, b: RoleRowValue): boolean =>
  sameOrdinaryExec(a, b) && a.quotaSource === b.quotaSource;

export const equalExec = (a: RoleRowValue, b: RoleRowValue): boolean =>
  sameOrdinaryExec(a, b) && a.custom === b.custom;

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

function isOriginBareRef(r: DraftRow, base: DraftBase): boolean {
  if (r.originIndex === undefined) return false;
  if (base.originBare[r.originIndex] !== true) return false;
  const orig = base.rows[r.originIndex];
  if (!orig) return false;
  return r.provider === base.role.provider && sameOrdinary(r, orig);
}

function cleanDraftRow(r: RoleRowValue & { preferObject?: boolean; originIndex?: number }): DraftRow {
  const out: DraftRow = {
    provider: r.provider,
    model: r.model,
    reasoningLevel: r.reasoningLevel,
    quotaSource: r.quotaSource,
    custom: r.custom,
  };
  if (r.preferObject !== undefined) out.preferObject = r.preferObject;
  if (r.originIndex !== undefined) out.originIndex = r.originIndex;
  return out;
}

/** Expand bare entries once against the saved role; retain opening row identity and keep `custom` once on the draft. */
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
  const originBare = raw.map((w) => typeof w === "string");
  const rows: DraftRow[] = raw.map((w, idx) => ({
    ...readWireRow(w, input.role),
    preferObject: typeof w !== "string",
    originIndex: idx,
  }));
  const baseRows: DraftRow[] = rows.map((r) => ({ ...r }));
  const roleCopy = execution(input.role);
  const separateActive = input.off && rows.length > 0 && !equalExec(roleCopy, rows[0]!);
  return {
    base: {
      role: roleCopy,
      entries,
      builtin,
      off: input.off,
      rows: baseRows,
      originBare,
      ...(input.agentRole !== undefined ? { agentRole: input.agentRole } : {}),
    },
    rows,
    active: separateActive ? execution(roleCopy) : null,
    custom: roleCopy.custom,
  };
}

/** Edit one value row, move a whole row, add, remove, or set the single role-level custom model ID. */
export function editRoleDraft(d: RoleDraft, op: RoleDraftEdit): RoleDraft {
  const [kind, i, value] = op;
  if (kind === "custom") {
    return { ...d, custom: value };
  }
  const rows = d.rows.slice();
  if (kind === "move") {
    if (i < 0 || i >= rows.length || value < 0 || value >= rows.length) return d;
    [rows[i], rows[value]] = [rows[value]!, rows[i]!];
    return { ...d, rows };
  }
  if (kind === "remove") {
    if (i < 0 || i >= rows.length) return d;
    rows.splice(i, 1);
    return { ...d, rows };
  }
  if (kind === "add") {
    rows.push({ ...row(value), preferObject: false });
    return { ...d, rows };
  }
  const rawBefore = i === -1 ? d.active : rows[i];
  if (!rawBefore) return d;
  // When editing a row that currently displays followed values from Runs now, start from what the row shows.
  // Only detach originIndex when the followed values had already diverged from the opening row so immediate undos stay exact.
  const projectedRow = i === -1 ? null : projectRoleDraft(d).rows[i];
  const divergedFromRaw = Boolean(
    d.active !== null
    && projectedRow?.followsRole
    && !sameOrdinary(projectedRow, rawBefore)
    && (kind === "model" || kind === "reasoningLevel" || kind === "quotaSource" || kind === "default"),
  );
  const before: DraftRow = i === -1
    ? rawBefore
    : (projectedRow?.followsRole
      ? cleanDraftRow({
        provider: projectedRow.provider,
        model: projectedRow.model,
        reasoningLevel: projectedRow.reasoningLevel,
        quotaSource: projectedRow.quotaSource,
        custom: rawBefore.custom,
        preferObject: divergedFromRaw ? true : rows[i]!.preferObject,
        originIndex: divergedFromRaw ? undefined : rows[i]!.originIndex,
      })
      : rows[i]!);
  const after: DraftRow = kind === "provider"
    ? cleanDraftRow({
      ...row(value),
      preferObject: (before as DraftRow).preferObject,
      originIndex: (before as DraftRow).originIndex,
    })
    : kind === "default"
      ? cleanDraftRow({
        ...row(before.provider, null, null, before.quotaSource, before.custom),
        preferObject: (before as DraftRow).preferObject,
        originIndex: (before as DraftRow).originIndex,
      })
      : { ...before, [kind]: value };
  const prevRole = kind === "provider" ? projectRoleDraft(d).role : null;
  if (i === -1) {
    const nextDraft = { ...d, active: execution(after) };
    if (kind === "provider" && d.base.role.custom == null && prevRole !== null && projectRoleDraft(nextDraft).role.provider !== prevRole.provider) {
      return { ...nextDraft, custom: null };
    }
    return nextDraft;
  }
  rows[i] = after;
  const nextDraft = { ...d, rows };
  if (kind === "provider" && d.base.role.custom == null && prevRole !== null && projectRoleDraft(nextDraft).role.provider !== prevRole.provider) {
    return { ...nextDraft, custom: null };
  }
  return nextDraft;
}

/**
 * Single pure projection used for display, displacement disclosure, payload construction, and server packing.
 * Never mutates siblings and never searches rows to recover a custom ID.
 */
export function projectRoleDraft(d: RoleDraft): ProjectedRoleDraft {
  const { base, rows } = d;
  const baseFirstHeldCustom = d.active === null && base.originBare[0] === true && base.rows[0]?.custom != null;
  const firstReplaced = rows.length > 0 && baseFirstHeldCustom && !(rows[0]!.originIndex === 0 && base.originBare[0] === true);
  const keepDormantRole = !base.off && d.active === null && base.rows.length > 0 && rows.length > 0 && sameOrdinaryExec(rows[0]!, base.rows[0]!);
  const pickedOrdinary = (d.active ?? rows[0]) ?? execution(base.role);
  const nextRoleOrdinary = keepDormantRole ? execution(base.role) : execution(pickedOrdinary);
  const providerChanged = nextRoleOrdinary.provider !== base.role.provider;
  const clearedByMoveOrReplace = (firstReplaced || providerChanged) && base.role.custom != null;
  const customClearedReason: "moved_first" | "replaced_provider" | null = clearedByMoveOrReplace
    ? (providerChanged ? "replaced_provider" : "moved_first")
    : null;
  const customDisabled = firstReplaced || (providerChanged && base.role.custom != null);
  const effectiveCustom = customDisabled ? null : d.custom;
  const role: RoleRowValue = {
    provider: nextRoleOrdinary.provider,
    model: nextRoleOrdinary.model,
    reasoningLevel: nextRoleOrdinary.reasoningLevel,
    quotaSource: null,
    custom: effectiveCustom,
  };
  const active: RoleRowValue | null = d.active
    ? {
      provider: d.active.provider,
      model: d.active.model,
      reasoningLevel: d.active.reasoningLevel,
      quotaSource: null,
      custom: effectiveCustom,
    }
    : null;
  const projectedRows: ProjectedRow[] = rows.map((r, i) => {
    const followsRole = r.quotaSource === null && (
      d.active !== null
        ? (isOriginBareRef(r, base) && !providerChanged)
        : (!firstReplaced && !(providerChanged && base.role.custom != null) && (
          keepDormantRole
            ? isOriginBareRef(r, base)
            : (i === 0 && (r.originIndex === undefined || base.originBare[r.originIndex] === true) && r.provider === role.provider)
        ))
    );
    if (followsRole) {
      return {
        provider: role.provider,
        model: role.model,
        reasoningLevel: role.reasoningLevel,
        quotaSource: null,
        custom: role.custom,
        followsRole: true,
      };
    }
    return {
      provider: r.provider,
      model: r.model,
      reasoningLevel: r.reasoningLevel,
      quotaSource: r.quotaSource,
      custom: null,
      followsRole: false,
    };
  });
  const customInactive = effectiveCustom !== null && !projectedRows.some((r) => r.followsRole && r.custom === effectiveCustom);
  const displacedCustom = clearedByMoveOrReplace
    ? `${base.role.provider}/${base.role.custom} (custom shadow model)`
    : null;
  return {
    role,
    rows: projectedRows,
    active,
    custom: effectiveCustom,
    customCleared: clearedByMoveOrReplace,
    customClearedReason,
    customInactive,
    customDisabled,
    displacedCustom,
  };
}

/** The execution that will run after saving (`active` if separate, otherwise `rows[0]`). */
export function draftChoice(d: RoleDraft): RoleRowValue | undefined {
  const projected = projectRoleDraft(d);
  return projected.active ?? projected.rows[0];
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
 * Encode the projected draft values into wire format, keeping existing forms when exact,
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
  const projection = projectRoleDraft(d);
  const { role, rows: effectiveRows } = projection;
  const picked = base.off ? role : effectiveRows[0]!;
  const seen = new Set<string>();
  const entries: RawWireEntry[] = [];
  for (const [i, r] of effectiveRows.entries()) {
    const preferObject = rows[i]?.preferObject;
    const bare = sameRow(readWireRow(r.provider, role), r);
    const object = r.model !== null && r.custom === null;
    const candidates: RawWireEntry[] = [];
    if (bare) candidates.push(r.provider);
    if (object) candidates.push(objectFor(r));
    if (preferObject) candidates.reverse();
    const chosen = candidates.find((x) => !seen.has(JSON.stringify(x)));
    if (chosen === undefined) {
      const error = candidates.length
        ? "Remove this duplicate row, or pick a different provider or model."
        : r.quotaSource !== null && r.model === null
          ? "Pick a model, or set Quota source to \"Same as ...\" for this provider."
          : r.custom !== null
            ? "Keep custom model on row 1, or clear the Custom model ID field."
            : d.active !== null && r.model === null && r.reasoningLevel !== null
              ? "Pick a specific model for this row, or restore the previous Runs now provider."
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
    absent = sameList(backNull.rows, effectiveRows) && backNullChoice !== undefined && equalExec(backNullChoice, picked);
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
  if (!sameList(back.rows, effectiveRows) || !backChoice || !equalExec(backChoice, picked)) {
    return {
      ok: false,
      index: 0,
      error: "Saved values would not match what is shown. Pick a specific model for each row, or click Cancel to discard your edits.",
    };
  }
  return { ok: true, stored, projection };
}

/** Build the server-bound payload carrying the draft rows, active choice, and single custom ID so both sides run the same encoder. */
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
      draftCustom?: string | null;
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
      draftRows: d.rows.map((r) => cleanDraftRow(r)),
      draftActive: d.active ? { ...d.active } : null,
      ...(options?.role === "shadow" ? { draftCustom: d.custom, shadowCustomModel: role.custom } : {}),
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
