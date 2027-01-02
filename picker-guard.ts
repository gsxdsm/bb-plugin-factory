export type PickerExec = {
  providerId: string;
  model: string | null;
  reasoningLevel: string | null;
};

export type PickerValue = {
  providerId: string;
  model: string;
  reasoningLevel: string;
};

export type PickerGuardMode = "none" | "reasoning-only" | "any";

export type PickerGuard = {
  mode: PickerGuardMode;
};

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "NumLock", "ScrollLock"]);

export function createPickerGuard(): PickerGuard {
  return { mode: "none" };
}

/**
 * Only arm on pointer/touch input inside the popover portal (outside the trigger wrapper).
 * Clicking the trigger button merely opens the picker and must not authorize an
 * auto-emitted provider switch when the catalog finishes loading.
 */
export function armPickerFromPointerDown(guard: PickerGuard, insideTriggerWrapper: boolean): void {
  if (!insideTriggerWrapper) guard.mode = "any";
}

export function armPickerFromTouchStart(guard: PickerGuard, insideTriggerWrapper: boolean): void {
  if (!insideTriggerWrapper) guard.mode = "any";
}

/**
 * On the closed trigger button, bb's picker handles only ArrowLeft and ArrowRight to change
 * the reasoning level; arm in "reasoning-only" mode so a provider or model change (or cleared
 * custom model) can never save from that path. Scroll keys (ArrowDown/ArrowUp/PageDown/etc.),
 * letters, Enter, Space, Tab, and modifiers leave the guard closed.
 * Inside the open popover portal, any non-modifier, non-Tab, non-Escape key arms in "any" mode.
 */
export function armPickerFromKeyDown(
  guard: PickerGuard,
  insideTriggerWrapper: boolean,
  key: string,
  hasModifier = false,
): void {
  if (key === "Escape") {
    guard.mode = "none";
    return;
  }
  if (hasModifier || key === "Tab" || MODIFIER_KEYS.has(key)) return;
  if (insideTriggerWrapper) {
    if (key === "ArrowLeft" || key === "ArrowRight") {
      guard.mode = "reasoning-only";
    }
    return;
  }
  guard.mode = "any";
}

export function armPickerFromNativeChange(guard: PickerGuard): void {
  guard.mode = "any";
}

export function resetPickerGuard(guard: PickerGuard): void {
  guard.mode = "none";
}

/**
 * Filter ProviderModelPicker's onChange callback so unsolicited mount/load emissions
 * cannot overwrite saved agent choices (such as Shadow security's provider or custom model).
 * When armed in "reasoning-only" mode (from ArrowLeft/ArrowRight on the closed trigger),
 * accept only a reasoning-level change on the exact same provider and model.
 * Keeps null for fields that remain at the provider default.
 */
export function acceptPickerChange<TExec extends PickerExec>(
  guard: PickerGuard,
  params: {
    exec: TExec;
    defaultModel: string | null;
    defaultReasoning: string | null;
    next: PickerValue;
  },
): { providerId: string; model: string | null; reasoningLevel: string | null } | null {
  const mode = guard.mode;
  if (mode === "none") return null;
  guard.mode = "none";
  const { exec, defaultModel, defaultReasoning, next } = params;
  const displayedModel = exec.model ?? defaultModel ?? "";
  const displayedReasoning = exec.reasoningLevel ?? defaultReasoning ?? "medium";
  const sameProvider = next.providerId === exec.providerId;
  const changed = {
    providerId: next.providerId,
    model: sameProvider && exec.model === null && next.model === displayedModel ? null : next.model,
    reasoningLevel: sameProvider && exec.reasoningLevel === null && next.reasoningLevel === displayedReasoning ? null : next.reasoningLevel,
  };
  if (changed.providerId === exec.providerId && changed.model === exec.model && changed.reasoningLevel === exec.reasoningLevel) {
    return null;
  }
  if (mode === "reasoning-only") {
    if (changed.providerId !== exec.providerId || changed.model !== exec.model || changed.reasoningLevel === exec.reasoningLevel) {
      return null;
    }
  }
  return changed;
}
