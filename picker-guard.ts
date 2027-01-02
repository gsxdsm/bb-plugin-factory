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

export type PickerGuard = {
  armed: boolean;
};

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "NumLock", "ScrollLock"]);

export function createPickerGuard(): PickerGuard {
  return { armed: false };
}

/**
 * Only arm on pointer/touch input inside the popover portal (outside the trigger wrapper).
 * Clicking the trigger button merely opens the picker and must not authorize an
 * auto-emitted provider switch when the catalog finishes loading.
 */
export function armPickerFromPointerDown(guard: PickerGuard, insideTriggerWrapper: boolean): void {
  if (!insideTriggerWrapper) guard.armed = true;
}

export function armPickerFromTouchStart(guard: PickerGuard, insideTriggerWrapper: boolean): void {
  if (!insideTriggerWrapper) guard.armed = true;
}

/**
 * Arm on any non-modifier, non-navigation key that can change the picker selection,
 * including ArrowLeft/ArrowRight on both the closed trigger button and inside the popover.
 * Enter/Space on the closed trigger only opens/closes the popover, and Escape disarms.
 */
export function armPickerFromKeyDown(
  guard: PickerGuard,
  insideTriggerWrapper: boolean,
  key: string,
  hasModifier = false,
): void {
  if (key === "Escape") {
    guard.armed = false;
    return;
  }
  if (hasModifier || key === "Tab" || MODIFIER_KEYS.has(key)) return;
  if (insideTriggerWrapper && (key === "Enter" || key === " ")) return;
  guard.armed = true;
}

export function armPickerFromNativeChange(guard: PickerGuard): void {
  guard.armed = true;
}

export function resetPickerGuard(guard: PickerGuard): void {
  guard.armed = false;
}

/**
 * Filter ProviderModelPicker's onChange callback so unsolicited mount/load emissions
 * cannot overwrite saved agent choices (such as Shadow security's provider or custom model).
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
  if (!guard.armed) return null;
  guard.armed = false;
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
  return changed;
}
