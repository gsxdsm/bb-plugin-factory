// Pure shared role-ownership rule (SF-13 PR #14 amendment).
// Zero Node-only imports so both the server and the Factory settings page share the exact same semantics.
import type { AgentKey, Exec } from "./roster";
import type { ChainEntry } from "./routing";

export type RawWireEntry =
  | string
  | {
    provider: string;
    model: string;
    reasoningLevel?: string;
    quotaSource?: string;
  };

export type RoleTuple = {
  providerId: string;
  model: string | null;
  reasoningLevel: string | null;
  shadowCustomModel?: string | null;
};

export type RowOrigin = "role-bare" | "other-bare" | "object" | "new";

export type ProjectedRoleRow = {
  /** Original raw entry as stored or supplied by built-in defaults; never mutated by projection. */
  raw: RawWireEntry;
  /** Position in the raw list (-1 for the separate active row under `off`). */
  originalIndex: number;
  /** Ownership category for editing and saving. */
  origin: RowOrigin;
  /** Effective execution displayed for this row (never mutates `raw`). */
  display: {
    provider: string;
    model: string | null;
    reasoningLevel: string | null;
    quotaSource: string | null;
  };
  /** True only for the separate active display row shown when `off` and `list[0]` differs from the role. */
  separateActiveRow: boolean;
  /** True when fallback (`quotaPolicy`) is `off` and this row does not run. */
  inactive: boolean;
};

export type ProjectedRoleDraft = {
  roleExec: RoleTuple;
  hasSavedList: boolean;
  /** Separate active display row when `quotaPolicy === "off"` and `list[0]` does not match the role's full execution. Never enters `rawEntries` or counts toward 8. */
  activeRow: ProjectedRoleRow | null;
  listRows: ProjectedRoleRow[];
};

export type DraftFieldAction = "unchanged" | "set" | "clear";

export type RoleDraftRow = ProjectedRoleRow & {
  provider: string;
  model: string | null;
  reasoningLevel: string | null;
  quotaSource: string | null;
  modelAction: DraftFieldAction;
  reasoningAction: DraftFieldAction;
  edited: boolean;
};

export type RoleDraftState = {
  roleExec: RoleTuple;
  hasSavedList: boolean;
  quotaPolicy: string;
  activeExec: {
    providerId: string;
    model: string | null;
    reasoningLevel: string | null;
    modelAction: DraftFieldAction;
    reasoningAction: DraftFieldAction;
    edited: boolean;
  };
  /** Separate active row under `off` (never enters the saved list or counts toward 8). */
  activeRow: RoleDraftRow | null;
  listRows: RoleDraftRow[];
  listEdited: boolean;
};

function effectiveActiveModel(role: AgentKey, roleExec: RoleTuple): string | null {
  return role === "shadow" && roleExec.shadowCustomModel != null
    ? roleExec.shadowCustomModel
    : roleExec.model;
}

/**
 * Project a role's actual execution tuple and its raw list (saved or built-in) into display rows.
 * Matches `resolveChainEntryDefaults` (settings.ts) and `route()` (server.ts) verbatim:
 * - Every bare matching provider, anywhere in the list, inherits the role's model and reasoning level.
 * - Other bare providers use provider defaults.
 * - Object entries own their model, reasoning level (omitted = model default), and quota source.
 * - Under `off`, compares full execution including reasoning level; mismatches render a separate active row.
 */
export function projectRoleDraft(args: {
  role: AgentKey;
  roleExec: RoleTuple;
  rawEntries: readonly RawWireEntry[] | null;
  effectiveChain: readonly RawWireEntry[];
  quotaPolicy: string;
}): ProjectedRoleDraft {
  const { role, roleExec, rawEntries, effectiveChain, quotaPolicy } = args;
  const isOff = quotaPolicy === "off";
  const hasSavedList = rawEntries !== null && rawEntries.length > 0;
  const listSource: readonly RawWireEntry[] = hasSavedList
    ? rawEntries!
    : (!isOff && effectiveChain.length > 0 ? effectiveChain : [roleExec.providerId]);

  const activeModel = effectiveActiveModel(role, roleExec);
  const activeLevel = roleExec.reasoningLevel;

  const listRows: ProjectedRoleRow[] = listSource.map((raw, idx) => {
    if (typeof raw === "string") {
      const inheritsRole = raw === roleExec.providerId;
      return {
        raw,
        originalIndex: idx,
        origin: inheritsRole ? "role-bare" : "other-bare",
        display: {
          provider: raw,
          model: inheritsRole ? activeModel : null,
          reasoningLevel: inheritsRole ? activeLevel : null,
          quotaSource: null,
        },
        separateActiveRow: false,
        inactive: false,
      };
    }
    return {
      raw: { ...raw },
      originalIndex: idx,
      origin: "object",
      display: {
        provider: raw.provider,
        model: raw.model,
        reasoningLevel: raw.reasoningLevel ?? null,
        quotaSource: raw.quotaSource ?? null,
      },
      separateActiveRow: false,
      inactive: false,
    };
  });

  if (!isOff) {
    return { roleExec, hasSavedList, activeRow: null, listRows };
  }

  const first = listRows[0];
  const firstMatchesRole = first !== undefined
    && first.display.provider === roleExec.providerId
    && first.display.model === activeModel
    && first.display.reasoningLevel === activeLevel;

  if (!firstMatchesRole) {
    const activeRow: ProjectedRoleRow = {
      raw: roleExec.providerId,
      originalIndex: -1,
      origin: "role-bare",
      display: {
        provider: roleExec.providerId,
        model: activeModel,
        reasoningLevel: activeLevel,
        quotaSource: null,
      },
      separateActiveRow: true,
      inactive: false,
    };
    for (const row of listRows) row.inactive = true;
    return { roleExec, hasSavedList, activeRow, listRows };
  }

  for (let i = 1; i < listRows.length; i++) listRows[i]!.inactive = true;
  return { roleExec, hasSavedList, activeRow: null, listRows };
}

function toDraftRow(p: ProjectedRoleRow): RoleDraftRow {
  return {
    ...p,
    provider: p.display.provider,
    model: p.display.model,
    reasoningLevel: p.display.reasoningLevel,
    quotaSource: p.display.quotaSource,
    modelAction: "unchanged",
    reasoningAction: "unchanged",
    edited: false,
  };
}

export function createRoleDraftState(args: {
  role: AgentKey;
  roleExec: RoleTuple;
  rawEntries: readonly RawWireEntry[] | null;
  effectiveChain: readonly RawWireEntry[];
  quotaPolicy: string;
}): RoleDraftState {
  const projected = projectRoleDraft(args);
  return {
    roleExec: args.roleExec,
    hasSavedList: projected.hasSavedList,
    quotaPolicy: args.quotaPolicy,
    activeExec: {
      providerId: args.roleExec.providerId,
      model: args.roleExec.model,
      reasoningLevel: args.roleExec.reasoningLevel,
      modelAction: "unchanged",
      reasoningAction: "unchanged",
      edited: false,
    },
    activeRow: projected.activeRow ? toDraftRow(projected.activeRow) : null,
    listRows: projected.listRows.map(toDraftRow),
    listEdited: false,
  };
}

/** Update the separate active display row shown under `off` without touching the inactive saved list. */
export function editSeparateActiveRow(
  state: RoleDraftState,
  patch: { provider?: string; model?: string | null; reasoningLevel?: string | null },
): RoleDraftState {
  if (!state.activeRow) return state;
  const nextProvider = patch.provider ?? state.activeRow.provider;
  const providerChanged = patch.provider !== undefined && patch.provider !== state.activeRow.provider;
  const modelCleared = "model" in patch && patch.model === null && !providerChanged;
  const nextModel = "model" in patch ? (patch.model ?? null) : (providerChanged ? null : state.activeRow.model);
  const nextReasoning = "reasoningLevel" in patch
    ? (patch.reasoningLevel ?? null)
    : (modelCleared || providerChanged ? null : state.activeRow.reasoningLevel);

  const nextActiveRow: RoleDraftRow = {
    ...state.activeRow,
    provider: nextProvider,
    model: nextModel,
    reasoningLevel: nextReasoning,
    modelAction: modelCleared ? "clear" : ("model" in patch ? "set" : state.activeRow.modelAction),
    reasoningAction: modelCleared ? "clear" : ("reasoningLevel" in patch ? "set" : state.activeRow.reasoningAction),
    edited: true,
  };
  return {
    ...state,
    activeRow: nextActiveRow,
    activeExec: {
      providerId: nextProvider,
      model: nextModel,
      reasoningLevel: nextReasoning,
      modelAction: nextActiveRow.modelAction,
      reasoningAction: nextActiveRow.reasoningAction,
      edited: true,
    },
  };
}

/** Edit a row in the ordered list while preserving ownership of unrelated rows and the role tuple. */
export function editDraftListRow(
  state: RoleDraftState,
  idx: number,
  patch: { provider?: string; model?: string | null; reasoningLevel?: string | null; quotaSource?: string | null },
): RoleDraftState {
  const row = state.listRows[idx];
  if (!row) return state;
  const isOff = state.quotaPolicy === "off";
  const providerChanged = patch.provider !== undefined && patch.provider !== row.provider;
  const nextProvider = patch.provider ?? row.provider;
  const modelCleared = "model" in patch && patch.model === null && !providerChanged;
  const nextModel = "model" in patch ? (patch.model ?? null) : (providerChanged ? null : row.model);
  const nextReasoning = "reasoningLevel" in patch
    ? (patch.reasoningLevel ?? null)
    : (modelCleared || providerChanged ? null : row.reasoningLevel);
  const nextQuotaSource = "quotaSource" in patch
    ? (patch.quotaSource ?? null)
    : (providerChanged ? null : row.quotaSource);

  const isSourceOnly = "quotaSource" in patch && !("provider" in patch) && !("model" in patch) && !("reasoningLevel" in patch);

  // Editing a bare row backed by the role edits the shared role choice wherever it sits,
  // keeping all matching bare rows visually in sync and never modifying their bare wire representation.
  if (row.origin === "role-bare" && !providerChanged && !isSourceOnly) {
    const nextModelAction: DraftFieldAction = modelCleared ? "clear" : ("model" in patch ? "set" : state.activeExec.modelAction);
    const nextReasoningAction: DraftFieldAction = modelCleared ? "clear" : ("reasoningLevel" in patch ? "set" : state.activeExec.reasoningAction);
    const nextListRows = state.listRows.map((item) => {
      if (item.origin !== "role-bare") return item;
      return {
        ...item,
        model: nextModel,
        reasoningLevel: nextReasoning,
        modelAction: nextModelAction,
        reasoningAction: nextReasoningAction,
        edited: true,
      };
    });
    return {
      ...state,
      listRows: nextListRows,
      activeExec: {
        ...state.activeExec,
        model: nextModel,
        reasoningLevel: nextReasoning,
        modelAction: nextModelAction,
        reasoningAction: nextReasoningAction,
        edited: true,
      },
      // Bare rows backed by the role share the role tuple; changing model/level alone doesn't require rewriting an absent list.
      listEdited: state.listEdited || (isOff && idx > 0),
    };
  }

  // Standard row update (object row, other-bare row, provider replacement, or quotaSource change).
  const nextRow: RoleDraftRow = {
    ...row,
    provider: nextProvider,
    model: nextModel,
    reasoningLevel: nextReasoning,
    quotaSource: nextQuotaSource,
    modelAction: modelCleared ? "clear" : ("model" in patch ? "set" : row.modelAction),
    reasoningAction: modelCleared ? "clear" : ("reasoningLevel" in patch ? "set" : row.reasoningAction),
    edited: true,
  };
  const nextListRows = state.listRows.map((item, i) => (i === idx ? nextRow : item));

  // Changing a tail row, reordering below first, or changing only quotaSource leaves the role tuple alone.
  const touchesActiveRole = !isSourceOnly && idx === 0 && (
    (!isOff) || (isOff && state.activeRow === null)
  );
  const nextActiveExec = touchesActiveRole
    ? {
      providerId: nextProvider,
      model: nextModel,
      reasoningLevel: nextReasoning,
      modelAction: nextRow.modelAction,
      reasoningAction: nextRow.reasoningAction,
      edited: true,
    }
    : state.activeExec;

  return {
    ...state,
    listRows: nextListRows,
    activeExec: nextActiveExec,
    listEdited: true,
  };
}

/** Reorder rows in the ordered list. Moving a different entry to index 0 under enabled fallback updates `activeExec`. */
export function moveDraftListRow(state: RoleDraftState, idx: number, delta: -1 | 1): RoleDraftState {
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= state.listRows.length) return state;
  const copy = [...state.listRows];
  const [item] = copy.splice(idx, 1);
  copy.splice(nextIdx, 0, item!);

  const isOff = state.quotaPolicy === "off";
  const movedIntoFirst = !isOff && (idx === 0 || nextIdx === 0);
  const newFirst = copy[0]!;
  const nextActiveExec = movedIntoFirst && newFirst.provider !== state.activeExec.providerId
    ? {
      providerId: newFirst.provider,
      model: newFirst.model,
      reasoningLevel: newFirst.reasoningLevel,
      modelAction: "set" as const,
      reasoningAction: "set" as const,
      edited: true,
    }
    : (movedIntoFirst && newFirst.origin === "object"
      ? {
        providerId: newFirst.provider,
        model: newFirst.model,
        reasoningLevel: newFirst.reasoningLevel,
        modelAction: "set" as const,
        reasoningAction: "set" as const,
        edited: true,
      }
      : state.activeExec);

  return {
    ...state,
    listRows: copy,
    activeExec: nextActiveExec,
    listEdited: true,
  };
}

export function removeDraftListRow(state: RoleDraftState, idx: number): RoleDraftState {
  const nextListRows = state.listRows.filter((_, i) => i !== idx);
  const isOff = state.quotaPolicy === "off";
  const removedFirst = !isOff && idx === 0 && nextListRows.length > 0;
  const newFirst = nextListRows[0];
  // Removing a tail row (idx > 0) or an inactive row under `off` NEVER changes the role tuple.
  const nextActiveExec = removedFirst && newFirst
    && (newFirst.provider !== state.activeExec.providerId || newFirst.origin === "object")
    ? {
      providerId: newFirst.provider,
      model: newFirst.model,
      reasoningLevel: newFirst.reasoningLevel,
      modelAction: "set" as const,
      reasoningAction: "set" as const,
      edited: true,
    }
    : state.activeExec;
  return {
    ...state,
    listRows: nextListRows,
    activeExec: nextActiveExec,
    listEdited: true,
  };
}

export function addDraftListRow(state: RoleDraftState, providerId: string): RoleDraftState {
  const newRow: RoleDraftRow = {
    raw: providerId,
    originalIndex: -1,
    origin: "new",
    display: { provider: providerId, model: null, reasoningLevel: null, quotaSource: null },
    separateActiveRow: false,
    inactive: state.quotaPolicy === "off",
    provider: providerId,
    model: null,
    reasoningLevel: null,
    quotaSource: null,
    modelAction: "unchanged",
    reasoningAction: "unchanged",
    edited: true,
  };
  return {
    ...state,
    listRows: [...state.listRows, newRow],
    listEdited: true,
  };
}

function serializeDraftRow(row: RoleDraftRow): RawWireEntry {
  // Preserve untouched original wire entry verbatim so we never freeze catalog defaults or strip metadata.
  if (!row.edited) return typeof row.raw === "string" ? row.raw : { ...row.raw };
  // Bare rows backed by the role stay bare (the role tuple carries their model/level) unless provider changed or quotaSource set.
  if (row.origin === "role-bare" && row.provider === (typeof row.raw === "string" ? row.raw : row.raw.provider) && !row.quotaSource) {
    return row.provider;
  }
  if (row.model !== null && row.model.trim() !== "") {
    return {
      provider: row.provider,
      model: row.model.trim(),
      ...(row.reasoningLevel ? { reasoningLevel: row.reasoningLevel } : {}),
      ...(row.quotaSource && row.quotaSource !== row.provider ? { quotaSource: row.quotaSource } : {}),
    };
  }
  return row.provider;
}

/** Build the exact `settings_apply` payload for a role edit from the shared draft state. */
export function buildRoleSavePayload(
  state: RoleDraftState,
  options?: { role?: AgentKey; shadowCustomModel?: string | null; firstProviderChanged?: boolean },
): {
  providerId: string;
  model: string | null;
  reasoningLevel: string | null;
  entries?: RawWireEntry[];
  explicitList?: true;
  shadowCustomModel?: string | null;
} {
  const omitEntries = !state.listEdited && (
    !state.hasSavedList
    || (state.quotaPolicy === "off" && state.activeRow !== null)
    || (state.activeExec.edited && state.hasSavedList && state.quotaPolicy === "off")
  );
  const payload: {
    providerId: string;
    model: string | null;
    reasoningLevel: string | null;
    entries?: RawWireEntry[];
    explicitList?: true;
    shadowCustomModel?: string | null;
  } = {
    providerId: state.activeExec.providerId,
    model: state.activeExec.model && state.activeExec.model.trim() !== "" ? state.activeExec.model.trim() : null,
    reasoningLevel: state.activeExec.reasoningLevel ?? null,
    ...(omitEntries ? {} : { entries: state.listRows.map(serializeDraftRow), explicitList: true as const }),
    ...(options?.role === "shadow"
      ? { shadowCustomModel: options.firstProviderChanged ? null : (options.shadowCustomModel?.trim() || null) }
      : {}),
  };
  return payload;
}

function entryTupleKey(e: ChainEntry): string {
  return JSON.stringify([e.provider, e.model ?? null, e.reasoningLevel ?? null, e.quotaSource ?? null]);
}

function entryLabel(e: ChainEntry): string {
  if (e.model === undefined) return e.provider;
  const parts = [`${e.provider}/${e.model}`];
  if (e.reasoningLevel !== undefined) parts.push(`reasoning=${e.reasoningLevel}`);
  if (e.quotaSource !== undefined) parts.push(`quota=${e.quotaSource}`);
  return parts.join(" ");
}

/**
 * Server-side reconciliation for explicit page role edits (`explicitList: true`).
 * Keeps the incoming role tuple distinct from the list, never short-circuits on list equality,
 * losslessly encodes detached bare model pins as objects, and rejects impossible saves with
 * the affected row number and remedy.
 */
export function reconcileExplicitRoleEdit(args: {
  role: AgentKey;
  currentExec: Exec;
  currentCustomModel: string | null;
  currentEntries: ChainEntry[] | null;
  incomingExec: Exec;
  incomingEntries: readonly ChainEntry[];
  incomingCustomModel: { present: boolean; value: string | null };
}):
  | { ok: true; exec: Exec; shadowCustomModel: string | null; entries: ChainEntry[]; displaced: string[] }
  | { ok: false; error: string } {
  const { role, currentExec, currentCustomModel, currentEntries, incomingExec, incomingEntries, incomingCustomModel } = args;
  const exec: Exec = {
    providerId: incomingExec.providerId,
    model: incomingExec.model,
    reasoningLevel: incomingExec.reasoningLevel,
  };
  const displaced: string[] = [];
  let shadowCustomModel = role === "shadow" ? currentCustomModel : null;

  if (incomingCustomModel.present) {
    shadowCustomModel = incomingCustomModel.value;
  } else if (role === "shadow" && exec.providerId !== currentExec.providerId && currentCustomModel !== null) {
    displaced.push(`${currentExec.providerId}/${currentCustomModel} (custom shadow model)`);
    shadowCustomModel = null;
  }

  const nextEntries: ChainEntry[] = [];
  const seenKeys = new Set<string>();
  let preservedDetachedPin = false;

  for (let idx = 0; idx < incomingEntries.length; idx++) {
    const entry = incomingEntries[idx]!;
    let out: ChainEntry = { ...entry };

    if (entry.model === undefined) {
      const wasRolePinned = currentExec.model !== null || currentExec.reasoningLevel !== null;
      const isRolePinned = exec.model !== null || exec.reasoningLevel !== null;

      // Case 1: Detached bare pin — replacing the role's provider would detach an old bare row's pin.
      if (entry.provider === currentExec.providerId && entry.provider !== exec.providerId && wasRolePinned) {
        if (currentExec.model !== null) {
          out = {
            provider: entry.provider,
            model: currentExec.model,
            ...(currentExec.reasoningLevel === null ? {} : { reasoningLevel: currentExec.reasoningLevel }),
            ...(entry.quotaSource === undefined ? {} : { quotaSource: entry.quotaSource }),
          };
          preservedDetachedPin = true;
        } else {
          // Reasoning level alone cannot be represented on an object entry without a model.
          return {
            ok: false,
            error: `Row ${idx + 1} (${entry.provider}) would lose its saved reasoning level (${currentExec.reasoningLevel}) because changing the role's provider moves that pin away. Pick a model for row ${idx + 1}, keep ${entry.provider} as the role's provider, or clear the reasoning level first.`,
          };
        }
      } else if (idx > 0 && entry.provider === exec.providerId && entry.provider !== currentExec.providerId && isRolePinned) {
        // Case 2: Non-first bare default would now silently inherit the role's new pin.
        const pinDesc = `${exec.model ?? "default model"}${exec.reasoningLevel ? `, ${exec.reasoningLevel}` : ""}`;
        return {
          ok: false,
          error: `Row ${idx + 1} (${entry.provider}) would start inheriting the role's new choice (${pinDesc}) because it is a bare entry for ${entry.provider}. Pick a model for row ${idx + 1}, remove the duplicate row, or leave ${entry.provider} using its defaults.`,
        };
      }
    }

    const key = entryTupleKey(out);
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      nextEntries.push(out);
    }
  }

  // Disclose any cleared/displaced role choices accurately.
  if (exec.providerId !== currentExec.providerId) {
    if (currentExec.model !== null && !preservedDetachedPin) displaced.push(`${currentExec.providerId}/${currentExec.model}`);
    if (currentExec.reasoningLevel !== null && !preservedDetachedPin) displaced.push(`${currentExec.providerId}/${currentExec.reasoningLevel} (reasoning level)`);
  } else {
    if (currentExec.model !== null && exec.model === null) displaced.push(`${currentExec.providerId}/${currentExec.model}`);
    if (currentExec.reasoningLevel !== null && exec.reasoningLevel === null) displaced.push(`${currentExec.providerId}/${currentExec.reasoningLevel} (reasoning level)`);
  }

  // Disclose any removed/replaced object entries from the prior list.
  const nextKeys = new Set(nextEntries.map(entryTupleKey));
  for (const prev of currentEntries ?? []) {
    if (prev.model !== undefined && !nextKeys.has(entryTupleKey(prev))) {
      const label = entryLabel(prev);
      if (!displaced.includes(label)) displaced.push(label);
    }
  }

  return { ok: true, exec, shadowCustomModel, entries: nextEntries, displaced };
}
