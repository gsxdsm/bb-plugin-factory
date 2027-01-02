// SF-13 Factory settings screen: one clear place for defaults and per-project overrides.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import type { AgentKey, RosterPreset } from "./roster";
import { REASONING_LEVELS, ROSTER_PRESETS, ROSTER_PRESET_LABELS, ROSTER_PRESET_NOTES, showExec } from "./roster";
import { MERGE_CHOICES, MERGE_POLICIES } from "./roles";
import type { QuotaPolicy, SettingsSection } from "./settings";
import type {
  SettingsCatalogProvider,
  SettingsChallengeDto,
  SettingsErrorDto,
  SettingsHostQuotaDto,
  SettingsImpactDto,
  SettingsNowDto,
  SettingsOutcomeDto,
  SettingsPageRoleValue,
  SettingsPresetPreviewDto,
  SettingsRowDto,
  SettingsScopeInput,
  SettingsSnapshotDto,
} from "./settings-rpc";
import {
  HELPER_ROLES,
  MAIN_AGENT_ROLES,
  MERGE_CHOICE_LABELS,
  PERMISSION_EXPLANATIONS,
  PERMISSION_LABELS,
  PROJECT_MODE_LABELS,
  QUOTA_SPARE_OPTIONS,
  SETTINGS_NAV_ITEMS,
  SHADOW_MODE_LABELS,
  TRIAL_ROLES,
  auxiliaryFallbackHint,
  buildDraftApplyPayload,
  buildRoleDraftFromRow,
  checkProviderPermissionMode,
  countSectionOverrides,
  decomposeQuotaPolicy,
  describeProviderReadiness,
  describeQuotaPolicy,
  draftChoice,
  editRoleDraft,
  formatChainSummary,
  formatPlainMessage,
  formatQuotaAge,
  formatResetTime,
  formatScalarValueForReset,
  getEffectiveDisplayEntries,
  getRow,
  isSingleProviderChain,
  normalizeRoleEntries,
  projectRoleDraft,
  providerDisplayName,
  providerInitial,
  quotaSparePercent,
  roleDisplayLabel,
  safeReasoningForModel,
  type PermissionMode,
  sectionSummaryText,
  terminalCommandForReset,
  terminalHelpForSet,
  unknownQuotaRuleText,
  type MergeChoice,
  type NormalizedDisplayEntry,
  type QuotaMode,
  type QuotaSpare,
  type RoleDraft,
  type RoleRowValue,
} from "./settings-page-helpers";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const NATIVE_BANNER_TEXT = "bb\u2019s plugin settings still edit these same defaults. Reload this page to see changes made there.";
// Slightly above the server's 15 s abort deadline so a dropped/hung request can never stick "Checking…".
const QUOTA_CLIENT_TIMEOUT_MS = 18_000;

function raceClientTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(message));
    }, timeoutMs);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export type SettingsPageProps = {
  scope: SettingsScopeInput;
  section: SettingsSection | null;
  onSelectScope: (scope: SettingsScopeInput) => void;
  onSelectSection: (section: SettingsSection | null) => void;
  onBackToBoard: (prefix: string) => void;
  onNewFactory: () => void;
};

type SaveResult =
  | { ok: true; snapshot: SettingsSnapshotDto; impact: SettingsImpactDto }
  | { ok: false; kind: "preview"; impact: SettingsImpactDto; challenge?: SettingsChallengeDto }
  | { ok: false; kind: "invalid"; errors: SettingsErrorDto[] }
  | { ok: false; kind: "conflict"; latest: SettingsSnapshotDto }
  | { ok: false; kind: "error"; message: string };

type ChangePayload =
  | { kind: "set"; key: string; value: unknown }
  | { kind: "reset"; key: string }
  | { kind: "preset"; preset: RosterPreset; seats: Array<{ key: AgentKey; proposed: { providerId: string; model: string | null; reasoningLevel: string | null } }> };

function scopeKey(scope: SettingsScopeInput): string {
  return scope.kind === "defaults" ? "defaults" : `project:${scope.prefix}`;
}

// Preserved across key={scopeKey} remounts in app.tsx so keyboard tab navigation keeps focus.
let pendingScopeTabFocusKey: string | null = null;

function formatError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  if (/Failed to fetch|NetworkError|Load failed|ERR_CONNECTION/i.test(raw)) {
    return "Couldn\u2019t reach the server. Check your connection and try again.";
  }
  if (/rpc "[^"]+" failed \(HTTP 5\d\d\)/i.test(raw)) {
    return "The server hit an error while saving. Your draft is still here; try again in a moment.";
  }
  if (/rpc input at .* is not a JSON value/i.test(raw) || /^rpc\s/i.test(raw)) {
    return "The change wasn\u2019t saved because of a problem sending it to the server. Your draft is still here; try again or cancel.";
  }
  return raw;
}

function formatImpactNotice(impact: SettingsImpactDto, projectNames: Map<string, string>): string | null {
  const parts: string[] = [];
  const nameOf = (p: string) => projectNames.get(p) ?? p;
  if (impact.affectedProjects.length > 0) {
    parts.push(`Saved for ${impact.affectedProjects.map(nameOf).join(", ")}.`);
  }
  if (impact.unchangedProjects.length > 0 && impact.affectedProjects.length > 0) {
    parts.push(`${impact.unchangedProjects.map(nameOf).join(", ")} keep${impact.unchangedProjects.length === 1 ? "s" : ""} ${impact.unchangedProjects.length === 1 ? "its" : "their"} own.`);
  }
  if (impact.displacedChoices.length > 0) {
    parts.push(`Cleared previous choice${impact.displacedChoices.length === 1 ? "" : "s"}: ${impact.displacedChoices.join(", ")}.`);
  }
  if (impact.trialChange) parts.push(impact.trialChange);
  if (impact.warnings.length > 0) {
    const unique = [...new Set(impact.warnings)];
    parts.push(`Warning: ${unique.join(" ")}`);
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

function useCompactSettings(): boolean {
  const [compact, setCompact] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 767px)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(max-width: 767px)");
    const listener = (event: MediaQueryListEvent) => setCompact(event.matches);
    setCompact(mql.matches);
    mql.addEventListener?.("change", listener);
    return () => mql.removeEventListener?.("change", listener);
  }, []);
  return compact;
}

function SourceBadge({ scope, source, projectName }: { scope: SettingsScopeInput; source: SettingsRowDto["source"]; projectName: string | null }) {
  if (source === "shared") {
    return <span className="inline-flex items-center rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">Shared</span>;
  }
  if (scope.kind === "defaults") return null;
  if (source === "project") {
    return (
      <span className="inline-flex items-center rounded-md border border-foreground/25 bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
        Set for {projectName ?? scope.prefix}
      </span>
    );
  }
  return <span className="text-xs text-muted-foreground">Default</span>;
}

function CommandBox({ command, reason }: { command: string | null; reason: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    if (!command) return;
    void navigator.clipboard?.writeText(command).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };
  return (
    <div className="mt-2 space-y-1.5">
      <p className="text-xs text-muted-foreground">{reason}</p>
      {command ? (
        <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5">
          <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-xs">{command}</code>
          <Button type="button" size="sm" variant="outline" className="min-h-10 shrink-0 px-3 text-xs" onClick={copy}>
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function CollapsibleCommand({ label, command, reason }: { label: string; command: string | null; reason: string }) {
  const [open, setOpen] = useState(false);
  if (open) return <CommandBox command={command} reason={reason} />;
  return (
    <button
      type="button"
      className="mt-1.5 min-h-10 text-left text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => setOpen(true)}
    >
      {label}
    </button>
  );
}

function ToggleSwitch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        "min-h-[40px] bg-transparent p-0",
      )}
    >
      <span
        className={cn(
          "relative inline-flex h-6 w-11 items-center rounded-full transition-colors",
          checked ? "bg-foreground" : "bg-muted-foreground/30",
        )}
      >
        <span
          className={cn(
            "inline-block size-5 transform rounded-full bg-background shadow transition-transform",
            checked ? "translate-x-5" : "translate-x-0.5",
          )}
        />
      </span>
    </button>
  );
}

function ResetRowControl({
  row,
  scope,
  snapshot,
  busy,
  onReset,
}: {
  row: SettingsRowDto;
  scope: SettingsScopeInput;
  snapshot: SettingsSnapshotDto;
  busy: boolean;
  onReset: (key: string) => void;
}) {
  if (scope.kind !== "project" || row.source !== "project") return null;
  const blocked = terminalCommandForReset(row, scope);
  if (blocked !== null) {
    return (
      <CollapsibleCommand
        label="Why can’t this use the default here?"
        command={blocked.command}
        reason={blocked.reason}
      />
    );
  }
  const defaultText = formatScalarValueForReset(row.key, row.default, snapshot.machines);
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="min-h-10 text-xs"
      disabled={busy}
      onClick={() => onReset(row.key)}
    >
      Use default: {defaultText}
    </Button>
  );
}

function InheritorHint({ row, scope, projectNames }: { row: SettingsRowDto; scope: SettingsScopeInput; projectNames: Map<string, string> }) {
  if (scope.kind !== "defaults") return null;
  const own = row.affectedProjects;
  // Show projects that have their own value (all active projects minus inheritors).
  const activePrefixes = [...projectNames.keys()];
  const overrides = activePrefixes.filter((p) => !own.includes(p));
  if (overrides.length === 0) return null;
  const names = overrides.map((p) => projectNames.get(p) ?? p);
  return (
    <p className="mt-1 text-xs text-muted-foreground">
      {names.join(", ")} {names.length === 1 ? "has its" : "have their"} own value.
    </p>
  );
}

export function SettingsPage({
  scope,
  section,
  onSelectScope,
  onSelectSection,
  onBackToBoard,
  onNewFactory,
}: SettingsPageProps) {
  const rpc = useRpc<typeof rpcContract>();
  const isCompact = useCompactSettings();
  const activeSection: SettingsSection | null = isCompact ? section : (section ?? "providers");

  const [snapshot, setSnapshot] = useState<SettingsSnapshotDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [resetSeqByKey, setResetSeqByKey] = useState<Record<string, number>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingChallenge, setPendingChallenge] = useState<{
    change: ChangePayload;
    challenge: SettingsChallengeDto;
    impact: SettingsImpactDto;
  } | null>(null);
  const [nowData, setNowData] = useState<SettingsNowDto | null>(null);
  const [nowReceivedAtMs, setNowReceivedAtMs] = useState<number>(() => Date.now());
  const [nowLoading, setNowLoading] = useState(false);
  const [nowHostId, setNowHostId] = useState<string | undefined>(undefined);
  const [nowError, setNowError] = useState<string | null>(null);
  const [hostQuotaById, setHostQuotaById] = useState<Record<string, { data: SettingsHostQuotaDto; receivedAtMs: number }>>({});
  const [checkingHosts, setCheckingHosts] = useState<Record<string, boolean>>({});
  const [hostQuotaErrors, setHostQuotaErrors] = useState<Record<string, string | null>>({});
  const [quotaClockMs, setQuotaClockMs] = useState<number>(() => Date.now());

  const errorBannerRef = useRef<HTMLDivElement | null>(null);
  const challengeRef = useRef<HTMLDivElement | null>(null);
  const lastActionRowRef = useRef<string | null>(null);
  const lastFocusedElRef = useRef<HTMLElement | null>(null);
  const lastFocusedSelectorRef = useRef<string | null>(null);
  const challengeOriginRef = useRef<{ rowKey: string; el: HTMLElement | null; selector: string | null } | null>(null);
  const prevBusyRef = useRef<string | null>(null);
  const readReqRef = useRef(0);
  const nowReqRef = useRef(0);
  const snapshotReqRef = useRef(0);
  const fullLoadGenRef = useRef(0);
  const saveReqRef = useRef(0);
  const quotaInFlightRef = useRef<Set<string>>(new Set());
  const hostQuotaSeqRef = useRef<Record<string, number>>({});
  const currentScopeKey = scopeKey(scope);
  const scopeKeyRef = useRef(currentScopeKey);
  scopeKeyRef.current = currentScopeKey;
  const nowHostIdRef = useRef<string | undefined>(nowHostId);
  nowHostIdRef.current = nowHostId;
  const activeSectionRef = useRef<SettingsSection | null>(activeSection);
  activeSectionRef.current = activeSection;

  const focusError = useCallback(() => {
    setTimeout(() => errorBannerRef.current?.focus(), 0);
  }, []);

  const loadSnapshot = useCallback(async (targetScope: SettingsScopeInput) => {
    const reqId = ++readReqRef.current;
    const targetKey = scopeKey(targetScope);
    setLoading(true);
    setLoadError(null);
    try {
      const next = await rpc.call("settings_read", { scope: targetScope });
      if (readReqRef.current !== reqId || scopeKeyRef.current !== targetKey) return;
      setSnapshot(next);
      setLoadError(null);
    } catch (cause) {
      if (readReqRef.current !== reqId || scopeKeyRef.current !== targetKey) return;
      setLoadError(formatError(cause));
    } finally {
      if (readReqRef.current === reqId && scopeKeyRef.current === targetKey) {
        setLoading(false);
      }
    }
  }, [rpc]);

  const refreshNowSnapshotOnly = useCallback(async (prefix: string, hostId?: string) => {
    const reqId = ++snapshotReqRef.current;
    const genAtStart = fullLoadGenRef.current;
    try {
      const res = await rpc.call("settings_now", {
        prefix,
        ...(hostId ? { hostId } : {}),
        waitMs: 0,
        startReads: false,
      });
      // Never cancel or overwrite a newer full loadNow request.
      if (snapshotReqRef.current !== reqId || fullLoadGenRef.current !== genAtStart) return;
      const receivedAtMs = Date.now();
      setNowData(res);
      setNowReceivedAtMs(receivedAtMs);
      setQuotaClockMs(receivedAtMs);
      setNowError(res.error);
    } catch (cause) {
      if (snapshotReqRef.current !== reqId || fullLoadGenRef.current !== genAtStart) return;
      setNowError(formatError(cause));
    }
  }, [rpc]);

  const loadHostQuota = useCallback(async (
    hostId: string,
    options?: { refresh?: boolean; projectPrefix?: string },
  ) => {
    if (!options?.refresh && quotaInFlightRef.current.has(hostId)) return;
    quotaInFlightRef.current.add(hostId);
    const seq = (hostQuotaSeqRef.current[hostId] ?? 0) + 1;
    hostQuotaSeqRef.current[hostId] = seq;
    setCheckingHosts((prev) => ({ ...prev, [hostId]: true }));
    setHostQuotaErrors((prev) => ({ ...prev, [hostId]: null }));
    try {
      const res = await raceClientTimeout(
        rpc.call("settings_quota", {
          hostId,
          ...(options?.projectPrefix ? { prefix: options.projectPrefix } : {}),
          ...(options?.refresh ? { refresh: true } : {}),
          waitMs: 15_000,
        }),
        QUOTA_CLIENT_TIMEOUT_MS,
        "Couldn\u2019t reach the server to check quota. It took too long to answer. Try again.",
      );
      if (hostQuotaSeqRef.current[hostId] !== seq) return;
      if (!res || !Array.isArray(res.providers)) return;
      const receivedAtMs = Date.now();
      setHostQuotaById((prev) => ({ ...prev, [hostId]: { data: res, receivedAtMs } }));
      setQuotaClockMs(receivedAtMs);
      setHostQuotaErrors((prev) => ({ ...prev, [hostId]: res.error }));
      if (options?.projectPrefix && activeSectionRef.current === "quota" && scopeKeyRef.current === `project:${options.projectPrefix}`) {
        void refreshNowSnapshotOnly(options.projectPrefix, nowHostIdRef.current);
      }
    } catch (cause) {
      if (hostQuotaSeqRef.current[hostId] !== seq) return;
      setHostQuotaErrors((prev) => ({ ...prev, [hostId]: formatError(cause) }));
    } finally {
      if (hostQuotaSeqRef.current[hostId] === seq) {
        quotaInFlightRef.current.delete(hostId);
        setCheckingHosts((prev) => ({ ...prev, [hostId]: false }));
      }
    }
  }, [rpc, refreshNowSnapshotOnly]);

  const loadNow = useCallback(async (prefix: string, hostId?: string, options?: { refresh?: boolean }) => {
    const reqId = ++nowReqRef.current;
    fullLoadGenRef.current += 1;
    setNowLoading(true);
    setNowError(null);
    try {
      const res = await rpc.call("settings_now", {
        prefix,
        ...(hostId ? { hostId } : {}),
        waitMs: 0,
        startReads: options?.refresh !== false,
      });
      if (nowReqRef.current !== reqId) return;
      const receivedAtMs = Date.now();
      setNowData(res);
      setNowReceivedAtMs(receivedAtMs);
      setQuotaClockMs(receivedAtMs);
      setNowError(res.error);
      const pending = res.checkingHostIds ?? [];
      for (const hid of pending) {
        void loadHostQuota(hid, { projectPrefix: prefix });
      }
    } catch (cause) {
      if (nowReqRef.current !== reqId) return;
      setNowError(formatError(cause));
    } finally {
      if (nowReqRef.current === reqId) setNowLoading(false);
    }
  }, [rpc, loadHostQuota]);

  useEffect(() => {
    if (activeSection !== "quota") return;
    setQuotaClockMs(Date.now());
    const timer = setInterval(() => setQuotaClockMs(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [activeSection]);

  // When the browser comes back online, retry once for any selected machine whose quota check failed.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleOnline = () => {
      if (activeSectionRef.current !== "quota") return;
      const hid = nowHostIdRef.current ?? nowData?.hostId ?? snapshot?.hostId ?? snapshot?.machines[0]?.id;
      if (!hid || quotaInFlightRef.current.has(hid)) return;
      if (!hostQuotaErrors[hid]) return;
      const prefix = scope.kind === "project" ? scope.prefix : undefined;
      void loadHostQuota(hid, { refresh: true, ...(prefix ? { projectPrefix: prefix } : {}) });
    };
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [hostQuotaErrors, nowData?.hostId, snapshot?.hostId, snapshot?.machines, scope, loadHostQuota]);

  useEffect(() => {
    setActionError(null);
    setNotice(null);
    setPendingChallenge(null);
    setNowData(null);
    setNowError(null);
    setNowHostId(undefined);
    void loadSnapshot(scope);
  }, [currentScopeKey, loadSnapshot]);

  useRealtime("board-changed", () => {
    void loadSnapshot(scope);
  });
  useRealtime("agents-changed", () => {
    void loadSnapshot(scope);
  });

  useEffect(() => {
    if (activeSection !== "quota") return;
    if (scope.kind === "project") {
      void loadNow(scope.prefix, nowHostId);
      return;
    }
    const defaultHost = nowHostId
      ?? snapshot?.hostId
      ?? snapshot?.machines.find((m) => m.connected)?.id
      ?? snapshot?.machines[0]?.id;
    if (defaultHost) {
      void loadHostQuota(defaultHost);
    }
  }, [
    activeSection,
    scope.kind,
    scope.kind === "project" ? scope.prefix : "",
    nowHostId,
    snapshot?.hostId,
    snapshot?.machines.length ?? 0,
    loadNow,
    loadHostQuota,
  ]);

  const projectNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of snapshot?.factories ?? []) {
      if (!f.archived) map.set(f.prefix, f.name);
    }
    return map;
  }, [snapshot]);

  const activeFactories = useMemo(
    () => (snapshot?.factories ?? []).filter((f) => !f.archived),
    [snapshot],
  );

  const applyChange = useCallback(async (
    change: ChangePayload,
    options?: { confirm?: string; revision?: string; ownedByDialog?: boolean },
  ): Promise<SaveResult> => {
    if (!snapshot) return { ok: false, kind: "error", message: "Settings are still loading." };
    const reqId = ++saveReqRef.current;
    const targetScopeKey = scopeKey(scope);
    const keyLabel = change.kind === "preset" ? "preset" : change.key;
    if (!options?.ownedByDialog) {
      if (options?.confirm && challengeOriginRef.current !== null) {
        lastActionRowRef.current = challengeOriginRef.current.rowKey;
        lastFocusedElRef.current = challengeOriginRef.current.el;
        lastFocusedSelectorRef.current = challengeOriginRef.current.selector;
      } else {
        const activeEl = typeof document !== "undefined" && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
        const aria = activeEl?.getAttribute("aria-label");
        const quotaModeAttr = activeEl?.getAttribute("data-quota-mode");
        const selector = quotaModeAttr
          ? `input[data-quota-mode="${quotaModeAttr.replace(/"/g, '\\"')}"]`
          : aria
            ? `[aria-label="${aria.replace(/"/g, '\\"')}"]`
            : null;
        lastActionRowRef.current = keyLabel;
        lastFocusedElRef.current = activeEl;
        lastFocusedSelectorRef.current = selector;
      }
    }
    setBusyKey(keyLabel);
    setActionError(null);
    setNotice(null);
    try {
      const outcome: SettingsOutcomeDto = await rpc.call("settings_apply", {
        scope,
        revision: options?.revision ?? snapshot.revision,
        change,
        ...(options?.confirm ? { confirm: options.confirm } : {}),
      });
      // Ignore results from superseded saves or scope changes so old challenges never reappear.
      if (saveReqRef.current !== reqId || scopeKeyRef.current !== targetScopeKey) {
        return { ok: false, kind: "error", message: "Superseded by a newer change." };
      }
      if (outcome.kind === "ok") {
        setSnapshot(outcome.snapshot);
        if (change.kind === "reset") {
          setResetSeqByKey((prev) => ({ ...prev, [change.key]: (prev[change.key] ?? 0) + 1 }));
        }
        if (!options?.ownedByDialog) {
          setPendingChallenge(null);
          challengeOriginRef.current = null;
        }
        const msg = formatImpactNotice(outcome.impact, projectNames);
        if (msg) setNotice(msg);
        if (activeSection === "quota" && scope.kind === "project") {
          void loadNow(scope.prefix, nowHostId);
        }
        return { ok: true, snapshot: outcome.snapshot, impact: outcome.impact };
      }
      if (outcome.kind === "preview") {
        if (outcome.challenge && !options?.ownedByDialog) {
          challengeOriginRef.current = {
            rowKey: lastActionRowRef.current ?? keyLabel,
            el: lastFocusedElRef.current,
            selector: lastFocusedSelectorRef.current,
          };
          setPendingChallenge({ change, challenge: outcome.challenge, impact: outcome.impact });
        }
        return { ok: false, kind: "preview", impact: outcome.impact, challenge: outcome.challenge };
      }
      if (outcome.kind === "invalid") {
        if (!options?.ownedByDialog) {
          setPendingChallenge(null);
          const msg = outcome.errors.map((e) => (e.command ? `${e.message} Run: ${e.command}` : e.message)).join(" ");
          setActionError(msg);
          focusError();
        }
        return { ok: false, kind: "invalid", errors: outcome.errors };
      }
      // Conflict: retain draft in callers and show fresh snapshot.
      setSnapshot(outcome.latest);
      if (!options?.ownedByDialog) {
        setPendingChallenge(null);
        setActionError("Settings changed elsewhere while you were editing. Your draft was kept; check the updated values and save again.");
        focusError();
      }
      return { ok: false, kind: "conflict", latest: outcome.latest };
    } catch (cause) {
      if (saveReqRef.current !== reqId || scopeKeyRef.current !== targetScopeKey) {
        return { ok: false, kind: "error", message: "Superseded by a newer change." };
      }
      const message = formatError(cause);
      if (!options?.ownedByDialog) {
        setActionError(message);
        focusError();
      }
      return { ok: false, kind: "error", message };
    } finally {
      if (saveReqRef.current === reqId) setBusyKey(null);
    }
  }, [rpc, snapshot, scope, projectNames, activeSection, loadNow, nowHostId, focusError]);

  const handleScalarChange = useCallback(async (key: string, value: unknown, revision?: string): Promise<SaveResult> => {
    lastActionRowRef.current = key;
    return applyChange({ kind: "set", key, value }, revision ? { revision } : undefined);
  }, [applyChange]);

  const handleResetKey = useCallback(async (key: string) => {
    lastActionRowRef.current = key;
    await applyChange({ kind: "reset", key });
  }, [applyChange]);

  useEffect(() => {
    if (pendingChallenge !== null) {
      challengeRef.current?.scrollIntoView?.({ block: "center" });
      challengeRef.current?.focus();
    }
  }, [pendingChallenge]);

  useEffect(() => {
    const wasBusy = prevBusyRef.current !== null;
    prevBusyRef.current = busyKey;
    if (wasBusy && busyKey === null && lastActionRowRef.current !== null) {
      const targetKey = lastActionRowRef.current;
      const savedEl = lastFocusedElRef.current;
      const savedSelector = lastFocusedSelectorRef.current;
      lastActionRowRef.current = null;
      lastFocusedElRef.current = null;
      lastFocusedSelectorRef.current = null;
      if (pendingChallenge !== null || actionError !== null) return;
      const timer = setTimeout(() => {
        if (typeof document === "undefined") return;
        const container = document.querySelector(`[data-setting-row="${targetKey}"]`);
        const stillFocusedElsewhere = document.activeElement !== document.body && document.activeElement !== null;
        if (stillFocusedElsewhere && savedEl !== document.activeElement) return;
        if (savedEl && document.contains(savedEl) && !(savedEl as HTMLButtonElement).disabled) {
          savedEl.focus();
          return;
        }
        if (savedSelector) {
          const bySel = (container ?? document).querySelector<HTMLElement>(`${savedSelector}:not([disabled])`);
          if (bySel) {
            bySel.focus();
            return;
          }
        }
        const focusable = container?.querySelector<HTMLElement>(
          '[role="switch"]:not([disabled]), [role="checkbox"]:not([disabled]), input[type="radio"]:not([disabled]), button:not([disabled]), select:not([disabled]), input:not([disabled])',
        );
        focusable?.focus();
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [busyKey, pendingChallenge, actionError]);

  const projectDisplayName = scope.kind === "project"
    ? (snapshot?.projectName ?? projectNames.get(scope.prefix) ?? scope.prefix)
    : null;

  const scopeTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const scopeTabs: SettingsScopeInput[] = [
    { kind: "defaults" },
    ...activeFactories.map((f) => ({ kind: "project" as const, prefix: f.prefix })),
  ];
  const activeScopeTabIndex = Math.max(
    0,
    scopeTabs.findIndex((t) => t.kind === scope.kind && (t.kind === "defaults" || (scope.kind === "project" && t.prefix === scope.prefix))),
  );
  const handleScopeTabKeyDown = (index: number, e: React.KeyboardEvent<HTMLButtonElement>) => {
    let nextIndex = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      nextIndex = (index + 1) % scopeTabs.length;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      nextIndex = (index - 1 + scopeTabs.length) % scopeTabs.length;
    } else if (e.key === "Home") {
      nextIndex = 0;
    } else if (e.key === "End") {
      nextIndex = scopeTabs.length - 1;
    }
    if (nextIndex === -1) return;
    e.preventDefault();
    const target = scopeTabs[nextIndex];
    if (target) {
      pendingScopeTabFocusKey = scopeKey(target);
      onSelectScope(target);
    }
    scopeTabRefs.current[nextIndex]?.focus();
  };

  useEffect(() => {
    if (snapshot === null) return;
    if (pendingScopeTabFocusKey !== scopeKey(scope)) return;
    const targetEl = scopeTabRefs.current[activeScopeTabIndex];
    if (!targetEl) return;
    pendingScopeTabFocusKey = null;
    targetEl.focus();
  }, [snapshot, scope, activeScopeTabIndex, activeFactories.length]);

  const scopeSelector = (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted-foreground">Settings for</span>
      {isCompact ? (
        <select
          aria-label="Settings for"
          value={scope.kind === "defaults" ? "__defaults__" : scope.prefix}
          onChange={(e) => {
            const val = e.target.value;
            onSelectScope(val === "__defaults__" ? { kind: "defaults" } : { kind: "project", prefix: val });
          }}
          className="min-h-10 rounded-md border border-input bg-background px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="__defaults__">Defaults (all projects)</option>
          {activeFactories.map((f) => (
            <option key={f.prefix} value={f.prefix}>
              {f.name}{f.overrideCount > 0 ? ` (${f.overrideCount} own)` : ""}
            </option>
          ))}
        </select>
      ) : (
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Settings scope">
          <button
            ref={(el) => { scopeTabRefs.current[0] = el; }}
            type="button"
            role="tab"
            aria-selected={scope.kind === "defaults"}
            tabIndex={activeScopeTabIndex === 0 ? 0 : -1}
            onKeyDown={(e) => handleScopeTabKeyDown(0, e)}
            onClick={() => { pendingScopeTabFocusKey = null; onSelectScope({ kind: "defaults" }); }}
            className={cn(
              "inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              scope.kind === "defaults"
                ? "border-foreground bg-foreground text-background font-medium"
                : "border-border bg-background text-foreground hover:bg-muted",
            )}
          >
            <span>Defaults</span>
            <span className={cn("text-xs", scope.kind === "defaults" ? "text-background/80" : "text-muted-foreground")}>all projects</span>
          </button>
          {activeFactories.map((f, idx) => {
            const active = scope.kind === "project" && scope.prefix === f.prefix;
            const tabIdx = idx + 1;
            return (
              <button
                ref={(el) => { scopeTabRefs.current[tabIdx] = el; }}
                key={f.prefix}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={activeScopeTabIndex === tabIdx ? 0 : -1}
                onKeyDown={(e) => handleScopeTabKeyDown(tabIdx, e)}
                onClick={() => { pendingScopeTabFocusKey = null; onSelectScope({ kind: "project", prefix: f.prefix }); }}
                className={cn(
                  "inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "border-foreground bg-foreground text-background font-medium"
                    : "border-border bg-background text-foreground hover:bg-muted",
                )}
              >
                <span>{f.name}</span>
                {f.overrideCount > 0 ? (
                  <span className={cn("text-xs", active ? "text-background/80" : "text-muted-foreground")}>
                    {f.overrideCount} own
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );

  const navList = (
    <nav aria-label="Settings sections" className={cn("space-y-0.5", isCompact ? "w-full" : "w-64 shrink-0")}>
      {SETTINGS_NAV_ITEMS.filter((item) => item.group === "everyday").map((item) => {
        const selected = !isCompact && activeSection === item.slug;
        const ownCount = countSectionOverrides(snapshot, item.slug);
        return (
          <button
            key={item.slug}
            type="button"
            aria-current={selected ? "page" : undefined}
            onClick={() => onSelectSection(item.slug)}
            className={cn(
              "flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              selected ? "bg-muted text-foreground" : "text-foreground hover:bg-muted/60",
              isCompact ? "border-b border-border rounded-none px-1 py-3" : "",
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className={cn("text-sm", selected ? "font-semibold" : "font-medium")}>{item.label}</span>
                {ownCount > 0 ? (
                  <span className="inline-flex shrink-0 items-center rounded-md border border-border bg-background px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {ownCount} own
                  </span>
                ) : null}
              </div>
              <div className="mt-0.5 truncate text-xs text-muted-foreground">
                {sectionSummaryText(snapshot, item.slug)}
              </div>
            </div>
            {isCompact ? <Icon name="ChevronRight" className="size-4 shrink-0 text-muted-foreground" /> : null}
          </button>
        );
      })}
      <div className="px-3 pb-1 pt-4 text-xs font-medium text-muted-foreground">Advanced</div>
      {SETTINGS_NAV_ITEMS.filter((item) => item.group === "advanced").map((item) => {
        const selected = !isCompact && activeSection === item.slug;
        const ownCount = countSectionOverrides(snapshot, item.slug);
        return (
          <button
            key={item.slug}
            type="button"
            aria-current={selected ? "page" : undefined}
            onClick={() => onSelectSection(item.slug)}
            className={cn(
              "flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              selected ? "bg-muted text-foreground" : "text-foreground hover:bg-muted/60",
              isCompact ? "border-b border-border rounded-none px-1 py-3" : "",
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className={cn("text-sm", selected ? "font-semibold" : "font-medium")}>{item.label}</span>
                {ownCount > 0 ? (
                  <span className="inline-flex shrink-0 items-center rounded-md border border-border bg-background px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {ownCount} own
                  </span>
                ) : null}
              </div>
              <div className="mt-0.5 truncate text-xs text-muted-foreground">
                {sectionSummaryText(snapshot, item.slug)}
              </div>
            </div>
            {isCompact ? <Icon name="ChevronRight" className="size-4 shrink-0 text-muted-foreground" /> : null}
          </button>
        );
      })}
    </nav>
  );

  const renderSectionContent = () => {
    if (loadError !== null && snapshot === null) {
      return (
        <div role="alert" className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <div className="font-medium text-destructive">Couldn&apos;t load settings</div>
          <p className="text-xs text-muted-foreground">{loadError}</p>
          <Button size="sm" variant="outline" className="min-h-10" onClick={() => void loadSnapshot(scope)}>
            Try again
          </Button>
        </div>
      );
    }
    if (snapshot === null) {
      return (
        <div className="space-y-3" aria-busy="true" aria-label="Loading settings">
          {[1, 2, 3].map((i) => (
            <div key={i} className="space-y-2 rounded-lg border border-border p-4">
              <div className="h-4 w-32 animate-pulse rounded bg-muted" />
              <div className="h-3 w-64 animate-pulse rounded bg-muted" />
            </div>
          ))}
          <p className="text-xs text-muted-foreground">Loading providers… The names of the roles and settings show at once.</p>
        </div>
      );
    }

    switch (activeSection) {
      case "providers":
        return (
          <ProvidersSection
            snapshot={snapshot}
            scope={scope}
            projectName={projectDisplayName}
            projectNames={projectNames}
            busy={busyKey !== null}
            onApply={applyChange}
            onReset={handleResetKey}
            onRetryCatalog={() => void loadSnapshot(scope)}
            onGoQuota={() => onSelectSection("quota")}
          />
        );
      case "quota": {
        const defaultDefaultsHost = snapshot.hostId
          ?? snapshot.machines.find((m) => m.connected)?.id
          ?? snapshot.machines[0]?.id;
        const resolvedHostId = scope.kind === "project"
          ? (nowHostId ?? nowData?.hostId ?? defaultDefaultsHost ?? undefined)
          : (nowHostId ?? defaultDefaultsHost ?? undefined);
        return (
          <QuotaSection
            snapshot={snapshot}
            scope={scope}
            projectName={projectDisplayName}
            activeFactories={activeFactories}
            busy={busyKey !== null}
            nowData={nowData}
            nowReceivedAtMs={nowReceivedAtMs}
            nowLoading={nowLoading}
            nowError={nowError}
            hostQuotaEntry={resolvedHostId ? (hostQuotaById[resolvedHostId] ?? null) : null}
            hostChecking={resolvedHostId ? Boolean(checkingHosts[resolvedHostId]) : false}
            hostQuotaError={resolvedHostId ? (hostQuotaErrors[resolvedHostId] ?? null) : null}
            checkingHostsMap={checkingHosts}
            hostQuotaErrorsMap={hostQuotaErrors}
            quotaClockMs={quotaClockMs}
            selectedHostId={resolvedHostId}
            onSelectHost={(hid) => setNowHostId(hid)}
            onRefreshNow={() => {
              if (!resolvedHostId) {
                if (scope.kind === "project") void loadNow(scope.prefix, nowHostId);
                return;
              }
              void loadHostQuota(resolvedHostId, {
                refresh: true,
                ...(scope.kind === "project" ? { projectPrefix: scope.prefix } : {}),
              });
            }}
            onApply={applyChange}
            onReset={handleResetKey}
            onSelectProject={(prefix) => onSelectScope({ kind: "project", prefix })}
          />
        );
      }
      case "machines":
        return (
          <MachinesSection
            snapshot={snapshot}
            scope={scope}
            projectName={projectDisplayName}
            projectNames={projectNames}
            busy={busyKey !== null}
            onSet={handleScalarChange}
            onReset={handleResetKey}
          />
        );
      case "reviews":
        return (
          <ReviewsSection
            snapshot={snapshot}
            scope={scope}
            projectName={projectDisplayName}
            projectNames={projectNames}
            busy={busyKey !== null}
            resetSeqByKey={resetSeqByKey}
            onSet={handleScalarChange}
            onReset={handleResetKey}
          />
        );
      case "planning":
        return (
          <PlanningSection
            snapshot={snapshot}
            scope={scope}
            projectName={projectDisplayName}
            projectNames={projectNames}
            busy={busyKey !== null}
            onSet={handleScalarChange}
            onReset={handleResetKey}
          />
        );
      case "upkeep":
        return (
          <UpkeepSection
            snapshot={snapshot}
            scope={scope}
            projectName={projectDisplayName}
            projectNames={projectNames}
            busy={busyKey !== null}
            resetSeqByKey={resetSeqByKey}
            onSet={handleScalarChange}
            onReset={handleResetKey}
          />
        );
      case "trial":
        return (
          <TrialSection
            snapshot={snapshot}
            scope={scope}
            projectName={projectDisplayName}
            projectNames={projectNames}
            busy={busyKey !== null}
            resetSeqByKey={resetSeqByKey}
            onApply={applyChange}
            onSet={handleScalarChange}
            onReset={handleResetKey}
          />
        );
      case "keys":
        return <KeysSection snapshot={snapshot} />;
      case "migration":
        return <MigrationSection snapshot={snapshot} />;
      default:
        return null;
    }
  };

  const [confirmSectionReset, setConfirmSectionReset] = useState(false);

  const sectionOverrides = useMemo(() => {
    if (!snapshot || scope.kind !== "project" || activeSection === null) return [];
    return snapshot.rows.filter((row) => row.section === activeSection && row.source === "project");
  }, [snapshot, scope.kind, activeSection]);

  const resetSectionOverrides = useCallback(async () => {
    if (!snapshot || scope.kind !== "project" || activeSection === null) return;
    const targetScopeKey = scopeKey(scope);
    const sectionRows = snapshot.rows.filter((row) => row.section === activeSection && row.source === "project");
    const resettable = sectionRows.filter((row) => terminalCommandForReset(row, scope) === null);
    const blocked = sectionRows.filter((row) => terminalCommandForReset(row, scope) !== null);
    setConfirmSectionReset(false);
    let rev = snapshot.revision;
    let resetCount = 0;
    let failedLabel: string | null = null;
    let failedReason: string | null = null;
    for (const row of resettable) {
      if (scopeKeyRef.current !== targetScopeKey) return;
      const res = await applyChange({ kind: "reset", key: row.key }, { revision: rev });
      if (scopeKeyRef.current !== targetScopeKey) return;
      if (!res.ok) {
        failedLabel = row.label;
        failedReason = res.kind === "invalid"
          ? res.errors.map((e) => e.message).join(" ")
          : res.kind === "error"
            ? res.message
            : res.kind === "conflict"
              ? "settings changed while resetting"
              : "needs confirmation before resetting";
        break;
      }
      resetCount += 1;
      rev = res.snapshot.revision;
    }
    if (scopeKeyRef.current !== targetScopeKey) return;
    if (failedLabel !== null) {
      const remaining = resettable.length - resetCount;
      setNotice(null);
      setActionError(
        `Reset ${resetCount} setting${resetCount === 1 ? "" : "s"}. Stopped at ${failedLabel}: ${failedReason ?? "failed"}. ${remaining} setting${remaining === 1 ? " was" : "s were"} not reset.`,
      );
      focusError();
      return;
    }
    if (blocked.length > 0) {
      setNotice(`Reset ${resetCount} setting${resetCount === 1 ? "" : "s"} in this section. ${blocked.length} protected override${blocked.length === 1 ? "" : "s"} cannot be reset from the page.`);
    } else if (resetCount > 0) {
      setNotice(`All ${resetCount} setting${resetCount === 1 ? "" : "s"} in this section now use the defaults.`);
    }
  }, [snapshot, scope, activeSection, applyChange, focusError]);

  const showPhoneList = isCompact && section === null;
  const activeNavMeta = SETTINGS_NAV_ITEMS.find((item) => item.slug === activeSection);
  const hasSectionOverrides = scope.kind === "project" && sectionOverrides.length > 0;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 px-4 py-4 md:px-6 md:py-5 overflow-x-hidden">
      {/* Back navigation */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {isCompact && !showPhoneList ? (
          <button
            type="button"
            className="inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onSelectSection(null)}
          >
            <Icon name="ChevronLeft" className="size-4" />
            Factory settings
          </button>
        ) : scope.kind === "project" ? (
          <button
            type="button"
            className="inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onBackToBoard(scope.prefix)}
          >
            <Icon name="ChevronLeft" className="size-4" />
            {projectDisplayName} board
          </button>
        ) : activeFactories.length > 0 ? (
          <button
            type="button"
            className="inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onBackToBoard(activeFactories[0]!.prefix)}
          >
            <Icon name="ChevronLeft" className="size-4" />
            Back to board
          </button>
        ) : <span />}
        {loading && snapshot !== null ? (
          <span className="text-xs text-muted-foreground">Refreshing…</span>
        ) : null}
      </div>

      {/* Heading & Scope Switcher */}
      <div className="space-y-2.5">
        <h1 className="text-xl font-semibold tracking-tight">
          {isCompact && !showPhoneList && activeNavMeta ? activeNavMeta.label : "Factory settings"}
        </h1>
        {scopeSelector}
        <p className="text-xs text-muted-foreground">
          {scope.kind === "defaults"
            ? "Every project uses these unless it has its own value."
            : `${projectDisplayName} uses the defaults, except where a setting is marked \u201cSet for ${projectDisplayName}\u201d.`}
        </p>
      </div>

      {/* Temporary PR 2-3 native plugin settings banner */}
      <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        {NATIVE_BANNER_TEXT}
      </div>

      {/* Empty factories banner when editing Defaults */}
      {snapshot !== null && activeFactories.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border p-4 text-sm">
          <div>
            <div className="font-medium">No factories yet</div>
            <div className="text-xs text-muted-foreground">You can set the defaults now. New factories will use them.</div>
          </div>
          <Button type="button" size="sm" className="min-h-10" onClick={onNewFactory}>
            New factory
          </Button>
        </div>
      ) : null}

      {/* Load error when older values are still on screen */}
      {loadError !== null && snapshot !== null ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-sm text-destructive">
          <span>Couldn&apos;t refresh settings: {loadError}. Showing the last loaded values.</span>
          <Button type="button" size="sm" variant="outline" className="min-h-10" onClick={() => void loadSnapshot(scope)}>
            Try again
          </Button>
        </div>
      ) : null}

      {/* Feedback banners */}
      {actionError === null ? null : (
        <div
          ref={errorBannerRef}
          role="alert"
          tabIndex={-1}
          className="rounded-lg border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-sm text-destructive focus:outline-none focus:ring-2 focus:ring-destructive"
        >
          {formatPlainMessage(actionError, snapshot?.catalog.providers ?? [])}
        </div>
      )}
      {notice === null ? null : (
        <div role="status" className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-sm">
          {formatPlainMessage(notice, snapshot?.catalog.providers ?? [])}
        </div>
      )}
      {snapshot !== null && snapshot.warnings.length > 0 ? (() => {
        const uniqueWarnings = [...new Set(snapshot.warnings)].map((w) => formatPlainMessage(w, snapshot.catalog.providers));
        const permWarnings = uniqueWarnings.filter((w) => /does not support "|permission support unknown/i.test(w));
        const leadWarning = permWarnings[0] ?? uniqueWarnings[0]!;
        return (
          <div role="note" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
            {uniqueWarnings.length <= 2 ? (
              <ul className="space-y-1">
                {uniqueWarnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            ) : (
              <details>
                <summary className="cursor-pointer font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {uniqueWarnings.length} warnings — {leadWarning}
                </summary>
                <ul className="mt-2 list-disc space-y-1 pl-4">
                  {uniqueWarnings.map((w, i) => <li key={i}>{w}</li>)}
                </ul>
              </details>
            )}
          </div>
        );
      })() : null}
      {pendingChallenge === null ? null : (
        <div
          ref={challengeRef}
          role="alert"
          tabIndex={-1}
          className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3.5 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
        >
          <div className="font-medium">
            {pendingChallenge.challenge.reasons.map((r) => formatPlainMessage(r, snapshot?.catalog.providers ?? [])).join(" ")}
          </div>
          {pendingChallenge.challenge.suggestions.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              {pendingChallenge.challenge.suggestions.map((s) => formatPlainMessage(s, snapshot?.catalog.providers ?? [])).join(" ")}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              className="min-h-10"
              disabled={busyKey !== null}
              onClick={() => void applyChange(pendingChallenge.change, { confirm: pendingChallenge.challenge.token })}
            >
              Save anyway
            </Button>
            <Button type="button" size="sm" variant="outline" className="min-h-10" onClick={() => setPendingChallenge(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {/* Main layout: desktop split, phone list OR detail */}
      {showPhoneList ? (
        navList
      ) : (
        <div className="flex flex-col gap-6 md:flex-row md:items-start">
          {isCompact ? null : navList}
          <div className="min-w-0 flex-1 space-y-5">
            {renderSectionContent()}
            {scope.kind === "project" && hasSectionOverrides && activeSection === "providers" ? (
              <div className="pt-2">
                {confirmSectionReset ? (
                  <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3 text-xs">
                    <div className="font-medium">
                      Reset {sectionOverrides.length} setting{sectionOverrides.length === 1 ? "" : "s"} in Providers and fallback to the defaults?
                    </div>
                    <p className="text-muted-foreground">
                      {sectionOverrides.map((row) => row.label).join(", ")}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" className="min-h-10" disabled={busyKey !== null} onClick={() => void resetSectionOverrides()}>
                        Reset {sectionOverrides.length} setting{sectionOverrides.length === 1 ? "" : "s"}
                      </Button>
                      <Button type="button" size="sm" variant="outline" className="min-h-10" onClick={() => setConfirmSectionReset(false)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => setConfirmSectionReset(true)}
                    className="min-h-10 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    Use the defaults for this section
                  </button>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- Providers and fallback ----------

function ProvidersSection({
  snapshot,
  scope,
  projectName,
  projectNames,
  busy,
  onApply,
  onReset,
  onRetryCatalog,
  onGoQuota,
}: {
  snapshot: SettingsSnapshotDto;
  scope: SettingsScopeInput;
  projectName: string | null;
  projectNames: Map<string, string>;
  busy: boolean;
  onApply: (change: ChangePayload, options?: { confirm?: string }) => Promise<SaveResult>;
  onReset: (key: string) => void;
  onRetryCatalog: () => void;
  onGoQuota: () => void;
}) {
  const quotaPolicy = (getRow(snapshot, "quotaPolicy")?.effective as QuotaPolicy | undefined) ?? "off";
  const agentPermissions = (getRow(snapshot, "agentPermissions")?.effective as PermissionMode | undefined) ?? "auto";
  const spare = quotaSparePercent(quotaPolicy);
  const catalogDown = snapshot.catalog.status === "unavailable";
  const [editingRole, setEditingRole] = useState<AgentKey | null>(null);
  const [presetOpen, setPresetOpen] = useState(false);
  const editButtonRefs = useRef<Partial<Record<AgentKey, HTMLButtonElement | null>>>({});

  const closeRoleEditor = useCallback(() => {
    const role = editingRole;
    setEditingRole(null);
    if (role) setTimeout(() => editButtonRefs.current[role]?.focus(), 0);
  }, [editingRole]);

  const renderRoleCard = (role: AgentKey, isHelper = false) => {
    const row = getRow(snapshot, role);
    if (!row) return null;
    const value = row.effective as SettingsPageRoleValue;
    const defaultValue = row.default as SettingsPageRoleValue;
    const entries = getEffectiveDisplayEntries(row, quotaPolicy);
    const singleProvider = isSingleProviderChain(value, quotaPolicy, row.effectiveChain);
    const overlapFlag = (role === "build" || role === "review1") && snapshot.overlap.overlaps;
    const defaultSummary = formatChainSummary(defaultValue, snapshot.catalog.providers, {
      quotaPolicy,
      effectiveChain: row.defaultEffectiveChain,
    });
    const otherRole = role === "build" ? "Reviewer 1" : "Builder";
    const hostName = snapshot.machines.find((m) => m.id === snapshot.hostId)?.name ?? snapshot.hostId ?? "this machine";
    const unusableNotes = entries
      .map((e) => {
        const prov = snapshot.catalog.providers.find((p) => p.id === e.provider);
        if (!prov) return null;
        const issue = describeProviderReadiness(prov, hostName);
        if (!issue) return null;
        const name = providerDisplayName(e.provider, snapshot.catalog.providers);
        return { kind: issue.kind, text: `${name}: ${issue.remedy(name)}` };
      })
      .filter((x): x is { kind: "signed_out" | "not_installed" | "unsupported_version" | "unavailable"; text: string } => x !== null);
    const hasSignedOutOnly = unusableNotes.length > 0 && unusableNotes.every((n) => n.kind === "signed_out");
    const permissionNotes = entries
      .map((e) => {
        const prov = snapshot.catalog.providers.find((p) => p.id === e.provider);
        if (!prov) return null;
        const name = providerDisplayName(e.provider, snapshot.catalog.providers);
        const compat = checkProviderPermissionMode(e.provider, agentPermissions, prov.permissionModes, name);
        if (compat.state === "incompatible") return `${compat.message} ${compat.remedy}`;
        if (compat.state === "unknown") return compat.message;
        return null;
      })
      .filter((x): x is string => x !== null)
      .filter((v, i, arr) => arr.indexOf(v) === i);

    return (
      <div key={role} data-setting-row={role} className="border-b border-border p-4 last:border-b-0">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="font-medium text-sm">{roleDisplayLabel(role)}</div>
            <div className="flex flex-wrap items-center gap-1.5">
              {entries.map((entry, idx) => {
                const pName = providerDisplayName(entry.provider, snapshot.catalog.providers);
                const prov = snapshot.catalog.providers.find((p) => p.id === entry.provider);
                const isUnknown = !catalogDown && snapshot.catalog.providers.length > 0 && !prov;
                const readinessIssue = prov ? describeProviderReadiness(prov, hostName) : null;
                const permCompat = prov ? checkProviderPermissionMode(entry.provider, agentPermissions, prov.permissionModes, pName) : null;
                const permIncompatible = permCompat?.state === "incompatible";
                const modelText = entry.model
                  ? `${entry.model}${entry.reasoningLevel ? `, ${entry.reasoningLevel}` : ""}`
                  : idx === 0 && value.providerId === entry.provider && value.model
                    ? `${value.model}${value.reasoningLevel ? `, ${value.reasoningLevel}` : ""}`
                    : "its default model";
                return (
                  <span key={`${entry.provider}-${idx}`} className="inline-flex flex-wrap items-center gap-1.5">
                    {idx > 0 ? <span className="text-xs text-muted-foreground">then</span> : null}
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs",
                        isUnknown
                          ? "border-destructive/60 bg-destructive/5 text-destructive"
                          : readinessIssue || permIncompatible
                            ? "border-dashed border-amber-500/70 bg-amber-500/5"
                            : "border-border bg-muted/30",
                      )}
                    >
                      <span className="inline-flex size-4 shrink-0 items-center justify-center rounded bg-muted text-[10px] font-semibold">
                        {providerInitial(pName)}
                      </span>
                      <span className="font-medium">{pName}</span>
                      {isUnknown ? (
                        <span className="text-destructive">unknown</span>
                      ) : readinessIssue ? (
                        <span className="text-amber-700 dark:text-amber-400">{readinessIssue.shortLabel}</span>
                      ) : permIncompatible && permCompat ? (
                        <span className="text-amber-700 dark:text-amber-400">no &ldquo;{PERMISSION_LABELS[permCompat.requiredMode]}&rdquo;</span>
                      ) : (
                        <span className="text-muted-foreground">{modelText}</span>
                      )}
                      {entry.quotaSource && entry.quotaSource !== entry.provider ? (
                        <span className="text-muted-foreground">(quota: {providerDisplayName(entry.quotaSource, snapshot.catalog.providers)})</span>
                      ) : null}
                    </span>
                  </span>
                );
              })}
              {isHelper && !value.entries?.length ? (
                <span className="text-xs text-muted-foreground">{auxiliaryFallbackHint(role)}</span>
              ) : null}
            </div>

            {quotaPolicy !== "off" && row.chainSource === "builtin" && !isHelper ? (
              <p className="text-xs text-muted-foreground">Built-in fallback list (not customized yet).</p>
            ) : null}

            {unusableNotes.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                {hasSignedOutOnly
                  ? `Signed-out providers are skipped until you sign in on ${hostName} (Settings \u2192 Providers).`
                  : unusableNotes.map((n) => n.text).filter((v, i, arr) => arr.indexOf(v) === i).join(" ")}
              </p>
            ) : null}

            {permissionNotes.length > 0 ? (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {permissionNotes.join(" ")}
              </p>
            ) : null}

            {singleProvider && !isHelper ? (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                No fallback. If {providerDisplayName(entries[0]!.provider, snapshot.catalog.providers)} runs out, {roleDisplayLabel(role)} can&apos;t start until it resets.
              </p>
            ) : null}

            {overlapFlag ? (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                Shares {snapshot.overlap.sharedProviders.map((id) => providerDisplayName(id, snapshot.catalog.providers)).join(", ")} with {otherRole}.
              </p>
            ) : null}

            {row.warning ? (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {formatPlainMessage(row.warning, snapshot.catalog.providers)}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <SourceBadge scope={scope} source={row.source} projectName={projectName} />
              {scope.kind === "project" && row.source === "project" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="min-h-10 text-xs"
                  disabled={busy}
                  onClick={() => onReset(role)}
                >
                  Use default: {defaultSummary}
                </Button>
              ) : null}
            </div>
            <InheritorHint row={row} scope={scope} projectNames={projectNames} />
          </div>
          <Button
            ref={(el) => { editButtonRefs.current[role] = el; }}
            type="button"
            size="sm"
            variant="outline"
            className="min-h-10 shrink-0 px-3"
            disabled={busy || catalogDown}
            onClick={() => setEditingRole(role)}
          >
            Edit
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Quota summary bar */}
      <div className="rounded-lg border border-border bg-muted/20 px-4 py-3 text-sm">
        <span className="font-medium">Now: {describeQuotaPolicy(quotaPolicy)}.</span>{" "}
        <span className="text-muted-foreground">
          {quotaPolicy === "off"
            ? "Every role uses only its first choice, so fallbacks in these lists aren\u2019t used."
            : quotaPolicy === "most_quota"
              ? "A role picks the signed-in provider with the most quota left."
              : `A role gets the first provider in its list that is signed in${spare ? ` and has at least ${spare}% left` : ""}.`}
        </span>{" "}
        <button type="button" className="inline-flex min-h-10 items-center underline underline-offset-4 hover:text-foreground" onClick={onGoQuota}>
          Change in Quota
        </button>
      </div>

      {/* Catalog unavailable error */}
      {catalogDown ? (
        <div role="alert" className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <div className="font-medium text-destructive">Couldn&apos;t read the providers on {snapshot.machines.find((m) => m.id === snapshot.hostId)?.name ?? "this machine"}</div>
          <p className="text-xs text-muted-foreground">
            Your saved lists are shown below and are still in use. Editing is off until this works.
          </p>
          <Button type="button" size="sm" variant="outline" className="min-h-10" onClick={onRetryCatalog}>
            Try again
          </Button>
        </div>
      ) : null}

      {/* Presets card */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4">
        <div>
          <div className="text-sm font-medium">Start from a preset</div>
          <div className="text-xs text-muted-foreground">Balanced, Lower cost or Maximum depth. You see every change before it is applied.</div>
        </div>
        <Button type="button" size="sm" variant="outline" className="min-h-10" disabled={busy || catalogDown} onClick={() => setPresetOpen(true)}>
          Choose
        </Button>
      </div>

      {/* Main agents */}
      <div className="space-y-2">
        <div>
          <h2 className="text-base font-semibold">Main agents</h2>
          <p className="text-xs text-muted-foreground">
            {scope.kind === "defaults"
              ? "Who does each job, and who takes over."
              : `Editing a list here changes ${projectName} only.`}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-card">
          {MAIN_AGENT_ROLES.map((role) => renderRoleCard(role, false))}
        </div>
      </div>

      {/* Helpers */}
      <div className="space-y-2">
        <div>
          <h2 className="text-base font-semibold">Helpers</h2>
          <p className="text-xs text-muted-foreground">
            These don&apos;t use quota rules unless you give them a list. If the provider isn&apos;t available, they run on the role named here.
          </p>
        </div>
        <div className="rounded-lg border border-border bg-card">
          {HELPER_ROLES.map((role) => renderRoleCard(role, true))}
        </div>
      </div>

      {editingRole !== null ? (
        <RoleEditDialog
          open={true}
          role={editingRole}
          scope={scope}
          projectName={projectName}
          snapshot={snapshot}
          onClose={closeRoleEditor}
          onApply={onApply}
          onReset={onReset}
        />
      ) : null}

      <PresetDialog
        open={presetOpen}
        scope={scope}
        projectName={projectName}
        snapshot={snapshot}
        onClose={() => setPresetOpen(false)}
        onApply={onApply}
      />
    </div>
  );
}

// ---------- Role Edit Dialog / Bottom Sheet ----------

function RoleEditDialog({
  open,
  role,
  scope,
  projectName,
  snapshot,
  onClose,
  onApply,
  onReset,
}: {
  open: boolean;
  role: AgentKey;
  scope: SettingsScopeInput;
  projectName: string | null;
  snapshot: SettingsSnapshotDto;
  onClose: () => void;
  onApply: (change: ChangePayload, options?: { confirm?: string; revision?: string; ownedByDialog?: boolean }) => Promise<SaveResult>;
  onReset: (key: string) => void;
}) {
  const row = getRow(snapshot, role)!;
  const quotaPolicy = (getRow(snapshot, "quotaPolicy")?.effective as QuotaPolicy | undefined) ?? "off";
  const agentPermissions = (getRow(snapshot, "agentPermissions")?.effective as PermissionMode | undefined) ?? "auto";
  const initialValue = row.effective as SettingsPageRoleValue;
  const openedRevisionRef = useRef(snapshot.revision);
  const initialDraft = useMemo(
    () => buildRoleDraftFromRow(role, row, quotaPolicy),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [draft, setDraft] = useState<RoleDraft>(initialDraft);
  const projection = useMemo(() => projectRoleDraft(draft), [draft]);
  const entries = projection.rows;
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<{ token: string; reasons: string[]; suggestions: string[]; sharedProvider: string | null } | null>(null);
  const [conflictLatest, setConflictLatest] = useState<SettingsSnapshotDto | null>(null);
  const [typedCustomCleared, setTypedCustomCleared] = useState<{ model: string; from: string; to: string } | null>(null);
  const errorRef = useRef<HTMLDivElement | null>(null);
  const upRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const downRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const customInputValue = projection.customDisabled ? "" : (projection.custom ?? "");

  const focusErr = () => setTimeout(() => errorRef.current?.focus(), 0);

  const applyDraftEdit = (next: (prev: RoleDraft) => RoleDraft) => {
    setDraft((prev) => {
      const updated = next(prev);
      const prevProv = projectRoleDraft(prev).role.provider;
      const nextProv = projectRoleDraft(updated).role.provider;
      if (role === "shadow" && prev.base.role.custom == null && prev.custom !== null && updated.custom === null && prevProv !== nextProv) {
        setTypedCustomCleared({ model: prev.custom, from: prevProv, to: nextProv });
      } else {
        setTypedCustomCleared((curr) => (curr !== null && (nextProv === curr.from || updated.custom !== null) ? null : curr));
      }
      return updated;
    });
    setDirty(true);
    setChallenge(null);
    setError(null);
  };

  const moveEntry = (idx: number, delta: -1 | 1) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= entries.length) return;
    const total = entries.length;
    applyDraftEdit((prev) => editRoleDraft(prev, ["move", idx, nextIdx]));
    // Keep focus on the moved row; never focus a newly disabled button at an end of the list.
    setTimeout(() => {
      if (delta === -1) {
        (nextIdx > 0 ? upRefs.current[nextIdx] : downRefs.current[nextIdx])?.focus();
      } else {
        (nextIdx < total - 1 ? downRefs.current[nextIdx] : upRefs.current[nextIdx])?.focus();
      }
    }, 0);
  };

  const removeEntry = (idx: number) => {
    applyDraftEdit((prev) => editRoleDraft(prev, ["remove", idx]));
  };

  const addProvider = () => {
    const used = new Set(entries.map((e) => e.provider));
    const candidate = snapshot.catalog.providers.find((p) => p.available && !used.has(p.id))
      ?? snapshot.catalog.providers.find((p) => p.available)
      ?? snapshot.catalog.providers[0];
    if (!candidate) return;
    applyDraftEdit((prev) => editRoleDraft(prev, ["add", prev.rows.length, candidate.id]));
  };

  const save = async (nextDraft: RoleDraft = draft, confirm?: string, revision?: string) => {
    setError(null);
    if (nextDraft.rows.length === 0) {
      setError(`Add at least one provider. ${roleDisplayLabel(role)} can\u2019t start without one. To go back to the default list, choose Use default.`);
      focusErr();
      return;
    }
    const unknown = nextDraft.rows.find((e) => !snapshot.catalog.providers.some((p) => p.id === e.provider));
    if (unknown) {
      setError(`Remove ${unknown.provider} before saving. It was saved earlier and is no longer installed.`);
      focusErr();
      return;
    }
    if (!dirty && confirm === undefined && revision === undefined) {
      onClose();
      return;
    }
    const packed = buildDraftApplyPayload(nextDraft, { role });
    if (!packed.ok) {
      setError(`Row ${packed.index + 1}: ${packed.error}`);
      focusErr();
      return;
    }
    setSaving(true);
    try {
      const result = await onApply(
        { kind: "set", key: role, value: packed.payload },
        { ...(confirm ? { confirm } : {}), revision: revision ?? openedRevisionRef.current, ownedByDialog: true },
      );
      if (result.ok) {
        onClose();
        return;
      }
      if (result.kind === "preview" && result.challenge) {
        const sharedProvider = result.impact.overlaps[0]?.result.sharedProviders[0] ?? null;
        setChallenge({
          token: result.challenge.token,
          reasons: result.challenge.reasons,
          suggestions: result.challenge.suggestions,
          sharedProvider,
        });
        focusErr();
        return;
      }
      if (result.kind === "conflict") {
        setConflictLatest(result.latest);
        setError("Settings changed while you were editing. Your list is kept here.");
        focusErr();
        return;
      }
      if (result.kind === "invalid") {
        setError(result.errors.map((e) => e.message).join(" "));
        focusErr();
        return;
      }
      if (result.kind === "error") {
        setError(result.message);
        focusErr();
      }
    } finally {
      setSaving(false);
    }
  };

  const removeSharedProviderAndSave = () => {
    if (!challenge?.sharedProvider) return;
    const shared = challenge.sharedProvider;
    const indices = draft.rows
      .map((e, i) => (e.provider === shared ? i : -1))
      .filter((i) => i >= 0)
      .reverse();
    let nextDraft = draft;
    for (const i of indices) nextDraft = editRoleDraft(nextDraft, ["remove", i]);
    setDraft(nextDraft);
    setChallenge(null);
    void save(nextDraft);
  };

  const scopeTitle = scope.kind === "defaults" ? `${roleDisplayLabel(role)} default` : `${roleDisplayLabel(role)} in ${projectName ?? scope.prefix}`;

  const renderModelAndReasoning = (
    entry: RoleRowValue,
    rowIndex: number,
    pName: string,
    models: SettingsSnapshotDto["catalog"]["providers"][number]["models"],
    modelsStatus: "ok" | "unavailable" | undefined,
    isUnknown: boolean,
    labelSuffix = "",
  ) => {
    const selectedModel = models.find((m) => m.id === entry.model || m.model === entry.model);
    const defaultModel = models.find((m) => m.isDefault);
    const efforts = selectedModel?.efforts
      ?? (entry.model === null && defaultModel ? defaultModel.efforts : []);
    const showReasoning = (entry.model !== null && efforts.length > 0) || entry.reasoningLevel !== null;
    const reasoningOptions = efforts.length > 0
      ? (entry.reasoningLevel && !efforts.includes(entry.reasoningLevel) ? [entry.reasoningLevel, ...efforts] : efforts)
      : (selectedModel
        ? (entry.reasoningLevel ? [entry.reasoningLevel] : [])
        : (entry.reasoningLevel ? [entry.reasoningLevel, ...REASONING_LEVELS.filter((l) => l !== entry.reasoningLevel)] : [...REASONING_LEVELS]));
    const showModelMismatch = entry.model !== null && models.length > 0 && !selectedModel;

    if (isUnknown) return null;
    if (models.length === 0 && entry.reasoningLevel === null) {
      return modelsStatus === "unavailable"
        ? <p className="text-xs text-amber-700 dark:text-amber-400">Couldn&apos;t load models for {pName}.</p>
        : null;
    }
    return (
      <div className="grid gap-1.5 sm:grid-cols-2">
        {models.length > 0 ? (
          <select
            aria-label={`Model for ${pName}${labelSuffix}`}
            disabled={saving}
            value={selectedModel ? selectedModel.id : (entry.model ?? "")}
            onChange={(e) => {
              const nextModelId = e.target.value || null;
              if (nextModelId === null) {
                applyDraftEdit((prev) => editRoleDraft(prev, ["default", rowIndex]));
                return;
              }
              const modelMeta = models.find((m) => m.id === nextModelId || m.model === nextModelId);
              applyDraftEdit((prev) => editRoleDraft(
                editRoleDraft(prev, ["model", rowIndex, nextModelId]),
                ["reasoningLevel", rowIndex, safeReasoningForModel(modelMeta, entry.reasoningLevel)],
              ));
            }}
            className="min-h-10 w-full rounded-md border border-input bg-background px-2 text-xs"
          >
            <option value="">Its default model</option>
            {showModelMismatch ? (
              <option value={entry.model!}>{entry.model}</option>
            ) : null}
            {models.map((m) => (
              <option key={m.id} value={m.id}>{m.id}</option>
            ))}
          </select>
        ) : null}
        {showReasoning ? (() => {
          const defaultEffortLabel = selectedModel?.defaultReasoningEffort
            ?? (entry.model === null ? defaultModel?.defaultReasoningEffort : null)
            ?? null;
          return (
            <select
              aria-label={`Reasoning level for ${pName}${labelSuffix}`}
              disabled={saving}
              value={entry.reasoningLevel ?? ""}
              onChange={(e) => applyDraftEdit((prev) => editRoleDraft(prev, ["reasoningLevel", rowIndex, e.target.value || null]))}
              className="min-h-10 w-full rounded-md border border-input bg-background px-2 text-xs"
            >
              <option value="">{defaultEffortLabel ? `Default reasoning (${defaultEffortLabel})` : "Default reasoning"}</option>
              {reasoningOptions.map((effort) => {
                const unverified = selectedModel !== undefined && !efforts.includes(effort);
                return (
                  <option key={effort} value={effort}>
                    {unverified ? `${effort} (unverified)` : effort}
                  </option>
                );
              })}
            </select>
          );
        })() : null}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto bg-background text-foreground shadow-lg sm:max-w-lg max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:max-h-[85dvh] max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:rounded-t-2xl max-sm:border-t max-sm:border-border [&>button.absolute]:right-2 [&>button.absolute]:top-2 [&>button.absolute]:flex [&>button.absolute]:size-10 [&>button.absolute]:items-center [&>button.absolute]:justify-center">
        <DialogHeader>
          <DialogTitle>{scopeTitle}</DialogTitle>
          <DialogDescription>Tried from top to bottom. Nothing is saved until you click Save.</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {projection.active ? (
            (() => {
              const active = projection.active;
              const prov = snapshot.catalog.providers.find((p) => p.id === active.provider);
              const isUnknown = !prov;
              const pName = providerDisplayName(active.provider, snapshot.catalog.providers);
              return (
                <div className="space-y-2 rounded-lg border border-foreground/40 bg-muted/20 p-3">
                  <div className="text-xs font-medium">Runs now (fallback is off)</div>
                  <select
                    aria-label={`Active provider for ${roleDisplayLabel(role)}`}
                    disabled={saving}
                    value={active.provider}
                    onChange={(e) => applyDraftEdit((prev) => editRoleDraft(prev, ["provider", -1, e.target.value]))}
                    className="min-h-10 w-full rounded-md border border-input bg-background px-2.5 text-sm font-medium"
                  >
                    {isUnknown ? (
                      <option value={active.provider}>{active.provider} (not installed)</option>
                    ) : null}
                    {snapshot.catalog.providers.map((p) => {
                      const issue = describeProviderReadiness(p);
                      const pCompat = checkProviderPermissionMode(p.id, agentPermissions, p.permissionModes, p.name);
                      const tags = [
                        issue?.shortLabel ?? null,
                        pCompat.state === "incompatible" ? `no "${PERMISSION_LABELS[pCompat.requiredMode]}"` : null,
                      ].filter((x): x is string => x !== null);
                      return (
                        <option key={p.id} value={p.id}>
                          {p.name}{tags.length > 0 ? ` (${tags.join(", ")})` : ""}
                        </option>
                      );
                    })}
                  </select>
                  {isUnknown ? (
                    <div className="text-xs text-destructive">bb has no provider with this name</div>
                  ) : null}
                  {(() => {
                    if (!prov) return null;
                    const pCompat = checkProviderPermissionMode(active.provider, agentPermissions, prov.permissionModes, pName);
                    if (pCompat.state === "incompatible") {
                      return <p className="text-[11px] text-amber-700 dark:text-amber-400">{pCompat.message} {pCompat.remedy}</p>;
                    }
                    if (pCompat.state === "unknown") {
                      return <p className="text-[11px] text-muted-foreground">{pCompat.message}</p>;
                    }
                    return null;
                  })()}
                  {renderModelAndReasoning(active, -1, pName, prov?.models ?? [], prov?.modelsStatus, isUnknown, " (active)")}
                  <p className="text-[11px] text-muted-foreground">The saved list below is inactive while fallback is off.</p>
                </div>
              );
            })()
          ) : null}

          {entries.length === 0 ? (
            <div className="rounded-lg border border-border p-4 text-sm text-muted-foreground">No providers</div>
          ) : (
            <div className="divide-y divide-border rounded-lg border border-border">
              {entries.map((entry, idx) => {
                const prov = snapshot.catalog.providers.find((p) => p.id === entry.provider);
                const isUnknown = !prov;
                const pName = providerDisplayName(entry.provider, snapshot.catalog.providers);
                const models = prov?.models ?? [];
                const isInactive = draft.base.off && (draft.active !== null || idx > 0);

                return (
                  <div key={`${entry.provider}-${idx}`} className="space-y-2 p-3">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <span className="mt-1 w-4 shrink-0 text-xs font-medium text-muted-foreground">{idx + 1}</span>
                        <div className="min-w-0 flex-1 space-y-1.5">
                          {isUnknown ? (
                            <div>
                              <div className="text-sm font-medium">{entry.provider}</div>
                              <div className="text-xs text-destructive">bb has no provider with this name</div>
                            </div>
                          ) : (
                            <select
                              aria-label={`Provider ${idx + 1} for ${roleDisplayLabel(role)}`}
                              disabled={saving}
                              value={entry.provider}
                              onChange={(e) => applyDraftEdit((prev) => editRoleDraft(prev, ["provider", idx, e.target.value]))}
                              className="min-h-10 w-full rounded-md border border-input bg-background px-2.5 text-sm font-medium"
                            >
                              {snapshot.catalog.providers.map((p) => {
                                const issue = describeProviderReadiness(p);
                                const pCompat = checkProviderPermissionMode(p.id, agentPermissions, p.permissionModes, p.name);
                                const tags = [
                                  issue?.shortLabel ?? null,
                                  pCompat.state === "incompatible" ? `no "${PERMISSION_LABELS[pCompat.requiredMode]}"` : null,
                                ].filter((x): x is string => x !== null);
                                return (
                                  <option key={p.id} value={p.id}>
                                    {p.name}{tags.length > 0 ? ` (${tags.join(", ")})` : ""}
                                  </option>
                                );
                              })}
                            </select>
                          )}
                          {(() => {
                            if (!prov) return null;
                            const pCompat = checkProviderPermissionMode(entry.provider, agentPermissions, prov.permissionModes, pName);
                            if (pCompat.state === "incompatible") {
                              return <p className="text-[11px] text-amber-700 dark:text-amber-400">{pCompat.message} {pCompat.remedy}</p>;
                            }
                            if (pCompat.state === "unknown") {
                              return <p className="text-[11px] text-muted-foreground">{pCompat.message}</p>;
                            }
                            return null;
                          })()}
                          {isInactive ? (
                            <p className="text-[11px] text-muted-foreground">Inactive while fallback is off</p>
                          ) : null}
                          {entry.custom !== null ? (
                            <p className="text-[11px] text-muted-foreground">
                              Custom model: {entry.custom} (separate from catalog model)
                            </p>
                          ) : projection.customCleared
                            && draft.rows[idx]?.originIndex !== undefined
                            && draft.base.rows[draft.rows[idx]!.originIndex!]?.custom != null ? (
                              <p className="text-[11px] text-muted-foreground">
                                Custom model: {draft.base.role.custom} (will be cleared on Save)
                              </p>
                            ) : null}
                          {entry.followsRole && draft.active !== null ? (
                            <p className="text-[11px] text-muted-foreground">
                              Follows Runs now while untouched
                            </p>
                          ) : null}

                          {renderModelAndReasoning(entry, idx, pName, models, prov?.modelsStatus, isUnknown)}

                          {!isUnknown && (entry.quotaSource || (entry.model !== null && snapshot.catalog.providers.length > 1)) ? (
                            <label className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                              <span>Quota source</span>
                              <select
                                aria-label={`Quota source for ${pName}`}
                                disabled={saving}
                                value={entry.quotaSource ?? ""}
                                onChange={(e) => applyDraftEdit((prev) => editRoleDraft(prev, ["quotaSource", idx, e.target.value || null]))}
                                className="min-h-10 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                              >
                                <option value="">Same as {pName}</option>
                                {snapshot.catalog.providers.map((p) => (
                                  <option key={p.id} value={p.id}>{p.name}</option>
                                ))}
                              </select>
                            </label>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center justify-end gap-1">
                        <Button
                          ref={(el) => { upRefs.current[idx] = el; }}
                          type="button"
                          size="sm"
                          variant="outline"
                          className="size-10 p-0"
                          aria-label={`Move ${pName} up`}
                          disabled={idx === 0 || saving}
                          onClick={() => moveEntry(idx, -1)}
                        >
                          ↑
                        </Button>
                        <Button
                          ref={(el) => { downRefs.current[idx] = el; }}
                          type="button"
                          size="sm"
                          variant="outline"
                          className="size-10 p-0"
                          aria-label={`Move ${pName} down`}
                          disabled={idx === entries.length - 1 || saving}
                          onClick={() => moveEntry(idx, 1)}
                        >
                          ↓
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="size-10 p-0"
                          aria-label={`Remove ${pName}`}
                          disabled={saving}
                          onClick={() => removeEntry(idx)}
                        >
                          ×
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-10"
              disabled={saving || entries.length >= 8 || snapshot.catalog.providers.length === 0}
              onClick={addProvider}
            >
              + Add provider
            </Button>
          </div>

          {role === "shadow" ? (
            <div className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3">
              <label className="block space-y-1 text-xs">
                <span className="font-medium">Custom model ID (optional)</span>
                <Input
                  value={customInputValue}
                  maxLength={200}
                  onChange={(e) => {
                    const nextVal = e.target.value.trim() === "" ? null : e.target.value;
                    setTypedCustomCleared(null);
                    applyDraftEdit((prev) => editRoleDraft(prev, ["custom", -1, nextVal]));
                  }}
                  placeholder="Overrides the ordinary model for the trial reviewer only"
                  disabled={saving || projection.customDisabled}
                  className="min-h-10 text-xs"
                />
              </label>
              {projection.customCleared ? (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  {projection.customClearedReason === "moved_first"
                    ? `Moving ${providerDisplayName(draft.base.role.provider, snapshot.catalog.providers)} out of first place will clear its custom model (${draft.base.role.custom}).`
                    : `Replacing ${providerDisplayName(draft.base.role.provider, snapshot.catalog.providers)} will clear its custom model (${draft.base.role.custom}).`}
                </p>
              ) : typedCustomCleared !== null ? (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  Cleared custom model ({typedCustomCleared.model}) because the running provider changed from{" "}
                  {providerDisplayName(typedCustomCleared.from, snapshot.catalog.providers)} to{" "}
                  {providerDisplayName(typedCustomCleared.to, snapshot.catalog.providers)}.
                </p>
              ) : projection.customInactive ? (
                <p className="text-xs text-muted-foreground">
                  Inactive until {providerDisplayName(projection.role.provider, snapshot.catalog.providers)} runs from a plain entry in the list.
                </p>
              ) : null}
            </div>
          ) : null}

          {error === null ? null : (
            <div
              ref={errorRef}
              role="alert"
              tabIndex={-1}
              className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive focus:outline-none focus:ring-2 focus:ring-destructive"
            >
              {formatPlainMessage(error, snapshot.catalog.providers)}
            </div>
          )}

          {conflictLatest !== null ? (() => {
            const latestQuotaPolicy = (getRow(conflictLatest, "quotaPolicy")?.effective as QuotaPolicy | undefined) ?? quotaPolicy;
            const quotaModeChanged = draft.base.off !== (latestQuotaPolicy === "off");
            return (
              <div className="space-y-2">
                {quotaModeChanged ? (
                  <p className="text-xs text-muted-foreground">
                    Quota fallback changed while you were editing. Show the latest saved value before saving again.
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="min-h-10"
                    disabled={saving}
                    onClick={() => {
                      const latestRow = getRow(conflictLatest, role);
                      if (latestRow) {
                        setDraft(buildRoleDraftFromRow(role, latestRow, latestQuotaPolicy));
                      }
                      openedRevisionRef.current = conflictLatest.revision;
                      setDirty(false);
                      setTypedCustomCleared(null);
                      setConflictLatest(null);
                      setChallenge(null);
                      setError(null);
                    }}
                  >
                    {scope.kind === "project" && getRow(conflictLatest, role)?.source === "project"
                      ? "Show the latest saved value"
                      : "Show the new default"}
                  </Button>
                  {quotaModeChanged ? null : (
                    <Button
                      type="button"
                      size="sm"
                      className="min-h-10"
                      disabled={saving}
                      onClick={() => {
                        const rev = conflictLatest.revision;
                        openedRevisionRef.current = rev;
                        setConflictLatest(null);
                        void save(draft, undefined, rev);
                      }}
                    >
                      Save mine{scope.kind === "project" ? ` for ${projectName ?? scope.prefix}` : ""}
                    </Button>
                  )}
                </div>
              </div>
            );
          })() : null}

          {challenge !== null ? (
            <div
              ref={errorRef}
              role="alert"
              tabIndex={-1}
              className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs focus:outline-none focus:ring-2 focus:ring-destructive"
            >
              <div className="font-medium text-foreground">Not saved: {challenge.reasons.join(" ")}</div>
              <p className="text-muted-foreground">
                If both run on the same provider, Reviewer 1 checks work from its own provider and can miss the same mistakes.
              </p>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <Button type="button" size="sm" variant="ghost" className="min-h-10" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            {scope.kind === "project" && row.source === "project" && entries.length === 0 ? (
              <Button type="button" size="sm" variant="outline" className="min-h-10" disabled={saving} onClick={() => { onReset(role); onClose(); }}>
                Use default
              </Button>
            ) : null}
            {challenge !== null ? (
              <>
                <Button type="button" size="sm" variant="outline" className="min-h-10" disabled={saving} onClick={() => void save(draft, challenge.token)}>
                  Save anyway
                </Button>
                {challenge.sharedProvider && entries.length > 1 ? (
                  <Button type="button" size="sm" className="min-h-10" disabled={saving} onClick={removeSharedProviderAndSave}>
                    Remove {providerDisplayName(challenge.sharedProvider, snapshot.catalog.providers)}
                  </Button>
                ) : null}
              </>
            ) : (
              <Button type="button" size="sm" className="min-h-10" disabled={saving} onClick={() => void save()}>
                {saving ? "Saving…" : "Save"}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------- Preset Dialog ----------

function PresetDialog({
  open,
  scope,
  projectName,
  snapshot,
  onClose,
  onApply,
}: {
  open: boolean;
  scope: SettingsScopeInput;
  projectName: string | null;
  snapshot: SettingsSnapshotDto;
  onClose: () => void;
  onApply: (change: ChangePayload, options?: { confirm?: string; revision?: string; ownedByDialog?: boolean }) => Promise<SaveResult>;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [preview, setPreview] = useState<SettingsPresetPreviewDto | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [loadingPreset, setLoadingPreset] = useState<RosterPreset | null>(null);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<SettingsChallengeDto | null>(null);
  const reqRef = useRef(0);

  useEffect(() => {
    if (!open) {
      setPreview(null);
      setTicked(new Set());
      setError(null);
      setChallenge(null);
    }
  }, [open]);

  const loadPreset = async (preset: RosterPreset) => {
    const reqId = ++reqRef.current;
    setLoadingPreset(preset);
    setError(null);
    setChallenge(null);
    try {
      const next = await rpc.call("settings_preset_preview", { scope, preset });
      if (reqRef.current !== reqId) return;
      setPreview(next);
      setTicked(new Set(next.seats.filter((s) => s.ticked).map((s) => s.key)));
    } catch (cause) {
      if (reqRef.current !== reqId) return;
      setError(formatError(cause));
    } finally {
      if (reqRef.current === reqId) setLoadingPreset(null);
    }
  };

  const applyPreset = async (confirm?: string) => {
    if (!preview) return;
    setApplying(true);
    setError(null);
    try {
      const seats = preview.seats
        .filter((s) => ticked.has(s.key))
        .map((s) => ({ key: s.key, proposed: s.proposed }));
      const result = await onApply(
        { kind: "preset", preset: preview.preset, seats },
        { revision: preview.revision, ...(confirm ? { confirm } : {}), ownedByDialog: true },
      );
      if (result.ok) {
        setChallenge(null);
        onClose();
        return;
      }
      if (result.kind === "preview" && result.challenge) {
        setChallenge(result.challenge);
        return;
      }
      if (result.kind === "invalid") {
        setError(result.errors.map((e) => e.message).join(" "));
        return;
      }
      if (result.kind === "conflict") {
        setError("Settings changed while previewing. Reload this preset to apply.");
        setChallenge(null);
        return;
      }
      if (result.kind === "error") setError(result.message);
    } finally {
      setApplying(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl [&>button.absolute]:right-2 [&>button.absolute]:top-2 [&>button.absolute]:flex [&>button.absolute]:size-10 [&>button.absolute]:items-center [&>button.absolute]:justify-center">
        <DialogHeader>
          <DialogTitle>Start from a preset{scope.kind === "project" ? ` in ${projectName ?? scope.prefix}` : ""}</DialogTitle>
          <DialogDescription>Choose a preset to preview every change before applying. Reviewer seats start unticked.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {ROSTER_PRESETS.map((preset) => (
              <Button
                key={preset}
                type="button"
                size="sm"
                variant={preview?.preset === preset ? "default" : "outline"}
                className="min-h-10"
                disabled={loadingPreset !== null || applying}
                onClick={() => void loadPreset(preset)}
              >
                {loadingPreset === preset ? "Loading…" : ROSTER_PRESET_LABELS[preset]}
              </Button>
            ))}
          </div>
          {preview === null ? (
            <p className="text-xs text-muted-foreground">Built from the providers and models on this machine. Nothing changes until you apply it.</p>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">{ROSTER_PRESET_NOTES[preview.preset]}</p>
              <ul className="divide-y divide-border rounded-lg border border-border text-xs">
                {preview.seats.map((seat) => {
                  const fmtExec = (ex: { providerId: string; model: string | null; reasoningLevel: string | null }) =>
                    showExec({ ...ex, providerId: providerDisplayName(ex.providerId, snapshot.catalog.providers) });
                  const fmtList = (list: NonNullable<typeof seat.listBefore>) =>
                    list
                      .map((entry) => {
                        const provId = typeof entry === "string" ? entry : entry.provider;
                        const name = providerDisplayName(provId, snapshot.catalog.providers);
                        if (typeof entry === "string") return name;
                        return `${name} (${entry.model}${entry.reasoningLevel ? `, ${entry.reasoningLevel}` : ""})`;
                      })
                      .join(", then ");
                  const listChanged = Boolean(
                    seat.listBefore
                    && seat.listAfter
                    && JSON.stringify(seat.listBefore) !== JSON.stringify(seat.listAfter),
                  );
                  return (
                    <li key={seat.key} className="flex items-start gap-2.5 p-3">
                      <Checkbox
                        checked={ticked.has(seat.key)}
                        disabled={!seat.changed || applying}
                        aria-label={`Apply to ${seat.label}`}
                        onCheckedChange={(checked) => {
                          setChallenge(null);
                          setTicked((curr) => {
                            const next = new Set(curr);
                            if (checked === true) next.add(seat.key);
                            else next.delete(seat.key);
                            return next;
                          });
                        }}
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="font-medium">{seat.label}{seat.reviewer ? " (reviewer: your choice)" : ""}</div>
                        <div className="text-muted-foreground">
                          {seat.changed ? `${fmtExec(seat.current)} \u2192 ${fmtExec(seat.proposed)}` : `No change (${fmtExec(seat.current)})`}
                        </div>
                        {listChanged ? (
                          <div className="text-amber-700 dark:text-amber-400">
                            List: {fmtList(seat.listBefore!)} &rarr; {fmtList(seat.listAfter!)}
                          </div>
                        ) : null}
                        {seat.why.length > 0 ? (
                          <div className="text-muted-foreground">
                            {seat.why.map((w) => formatPlainMessage(w, snapshot.catalog.providers)).join(". ")}.
                          </div>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {error === null ? null : (
            <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
              {formatPlainMessage(error, snapshot.catalog.providers)}
            </div>
          )}
          {challenge !== null ? (
            <div role="alert" className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-xs">
              <div className="font-medium">
                {challenge.reasons.map((r) => formatPlainMessage(r, snapshot.catalog.providers)).join(" ")}
              </div>
              {challenge.suggestions.length > 0 ? (
                <p className="text-muted-foreground">
                  {challenge.suggestions.map((s) => formatPlainMessage(s, snapshot.catalog.providers)).join(" ")}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" className="min-h-10" disabled={applying} onClick={() => void applyPreset(challenge.token)}>Save anyway</Button>
                <Button type="button" size="sm" variant="outline" className="min-h-10" onClick={() => setChallenge(null)}>Dismiss</Button>
              </div>
            </div>
          ) : null}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" size="sm" variant="ghost" className="min-h-10" disabled={applying} onClick={onClose}>Cancel</Button>
            {preview !== null ? (
              <Button type="button" size="sm" className="min-h-10" disabled={applying || ticked.size === 0} onClick={() => void applyPreset()}>
                {applying ? "Applying…" : `Apply to ${ticked.size} seat${ticked.size === 1 ? "" : "s"}`}
              </Button>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------- Quota ----------

function QuotaSection({
  snapshot,
  scope,
  projectName,
  activeFactories,
  busy,
  nowData,
  nowReceivedAtMs,
  nowLoading,
  nowError,
  hostQuotaEntry,
  hostChecking,
  hostQuotaError,
  checkingHostsMap,
  hostQuotaErrorsMap,
  quotaClockMs,
  selectedHostId,
  onSelectHost,
  onRefreshNow,
  onApply,
  onReset,
  onSelectProject,
}: {
  snapshot: SettingsSnapshotDto;
  scope: SettingsScopeInput;
  projectName: string | null;
  activeFactories: SettingsSnapshotDto["factories"];
  busy: boolean;
  nowData: SettingsNowDto | null;
  nowReceivedAtMs: number;
  nowLoading: boolean;
  nowError: string | null;
  hostQuotaEntry: { data: SettingsHostQuotaDto; receivedAtMs: number } | null;
  hostChecking: boolean;
  hostQuotaError: string | null;
  checkingHostsMap: Record<string, boolean>;
  hostQuotaErrorsMap: Record<string, string | null>;
  quotaClockMs: number;
  selectedHostId: string | undefined;
  onSelectHost: (hostId: string) => void;
  onRefreshNow: () => void;
  onApply: (change: ChangePayload) => Promise<SaveResult>;
  onReset: (key: string) => void;
  onSelectProject: (prefix: string) => void;
}) {
  const row = getRow(snapshot, "quotaPolicy")!;
  const currentPolicy = (row.effective as QuotaPolicy | undefined) ?? "off";
  const { mode, spare } = decomposeQuotaPolicy(currentPolicy);
  const spareOption = QUOTA_SPARE_OPTIONS.find((o) => o.value === spare) ?? QUOTA_SPARE_OPTIONS[2]!;
  const spareLinePercent = quotaSparePercent(currentPolicy);

  const selectMode = (nextMode: QuotaMode) => {
    const nextPolicy: QuotaPolicy = nextMode === "off" ? "off" : nextMode === "most_quota" ? "most_quota" : spare;
    void onApply({ kind: "set", key: "quotaPolicy", value: nextPolicy });
  };

  const selectSpare = (nextSpare: QuotaSpare) => {
    void onApply({ kind: "set", key: "quotaPolicy", value: nextSpare });
  };

  const quotaHosts = nowData && nowData.hosts.length > 0
    ? nowData.hosts
    : snapshot.machines.map((m) => ({ id: m.id, name: m.name, status: m.status }));
  const hostQuota = hostQuotaEntry && hostQuotaEntry.data.hostId === selectedHostId ? hostQuotaEntry : null;
  const nowMatchesHost = nowData !== null && nowData.hostId === selectedHostId;
  // Show whichever answer is newer (by server observedAtMs) so returning to Quota never displays an older reading.
  const useNowData = nowMatchesHost && (!hostQuota || nowData.observedAtMs > hostQuota.data.observedAtMs);
  const displayProviders = useNowData
    ? nowData.providers
    : (hostQuota ? hostQuota.data.providers : []);
  const displayObservedAtMs = useNowData
    ? nowData.observedAtMs
    : (hostQuota ? hostQuota.data.observedAtMs : quotaClockMs);
  const displayReceivedAtMs = useNowData
    ? nowReceivedAtMs
    : (hostQuota ? hostQuota.receivedAtMs : quotaClockMs);
  // A machine counts as checking ONLY while a request for it is really running on this page.
  // Never keep "Checking…" stuck because a failed request left an old host ID in nowData.checkingHostIds.
  const isChecking = hostChecking || (scope.kind === "project" && nowLoading);
  const displayError = hostQuotaError ?? nowError;
  const canRefreshTop = isChecking
    || displayError !== null
    || displayProviders.length === 0
    || displayProviders.some((p) => p.status === "ok" || p.canRetry === true || p.status === "error" || p.status === "timeout");

  return (
    <div className="space-y-6">
      {/* When a provider runs low */}
      <div className="space-y-2">
        <div>
          <h2 className="text-base font-semibold">When a provider runs low</h2>
          <p className="text-xs text-muted-foreground">Checked each time an agent starts. This is not a spending limit.</p>
        </div>
        <div data-setting-row="quotaPolicy" className="divide-y divide-border rounded-lg border border-border bg-card">
          <label className="flex min-h-10 cursor-pointer items-start gap-3 p-4">
            <input
              type="radio"
              name="quota-mode"
              data-quota-mode="off"
              checked={mode === "off"}
              disabled={busy}
              onChange={() => selectMode("off")}
              className="mt-1 size-4"
            />
            <div>
              <div className="text-sm font-medium">Always use the first choice</div>
              <div className="text-xs text-muted-foreground">Fallbacks are never used. If the first choice runs out, work waits until it resets.</div>
            </div>
          </label>

          <label className="flex min-h-10 cursor-pointer items-start gap-3 p-4">
            <input
              type="radio"
              name="quota-mode"
              data-quota-mode="ordered"
              checked={mode === "ordered"}
              disabled={busy}
              onChange={() => selectMode("ordered")}
              className="mt-1 size-4"
            />
            <div className="min-w-0 flex-1 space-y-2">
              <div>
                <div className="text-sm font-medium">Go in order</div>
                <div className="text-xs text-muted-foreground">
                  Use the first provider in the list with quota to spare, and skip the rest. If none qualifies, the agent doesn&apos;t start and you see why.
                </div>
              </div>
              {mode === "ordered" ? (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium">Keep spare</span>
                  <select
                    aria-label="Keep spare"
                    value={spare}
                    disabled={busy}
                    onChange={(e) => selectSpare(e.target.value as QuotaSpare)}
                    className="min-h-10 rounded-md border border-input bg-background px-2.5 text-xs"
                  >
                    {QUOTA_SPARE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                  <span className="text-muted-foreground">{spareOption.explanation}</span>
                </div>
              ) : null}
            </div>
          </label>

          <label className="flex min-h-10 cursor-pointer items-start gap-3 p-4">
            <input
              type="radio"
              name="quota-mode"
              data-quota-mode="most_quota"
              checked={mode === "most_quota"}
              disabled={busy}
              onChange={() => selectMode("most_quota")}
              className="mt-1 size-4"
            />
            <div>
              <div className="text-sm font-medium">Use the most quota left</div>
              <div className="text-xs text-muted-foreground">
                Compare every provider in the list by its tightest limit. Order only breaks ties, and unknown quota comes last.
              </div>
            </div>
          </label>

          {scope.kind === "project" ? (
            <div className="flex flex-wrap items-center gap-2 px-4 py-3">
              <SourceBadge scope={scope} source={row.source} projectName={projectName} />
              <ResetRowControl row={row} scope={scope} snapshot={snapshot} busy={busy} onReset={onReset} />
            </div>
          ) : null}
        </div>
      </div>

      {/* Quota left (shown for both All projects and individual projects) */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">Quota left</h2>
            {isChecking && displayProviders.length > 0 ? (
              <span className="text-xs text-muted-foreground">Checking…</span>
            ) : null}
          </div>
          {canRefreshTop ? (
            <Button type="button" size="sm" variant="outline" className="min-h-10 text-xs" disabled={isChecking} onClick={onRefreshNow}>
              {isChecking ? "Checking…" : "Check again"}
            </Button>
          ) : null}
        </div>
        {quotaHosts.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>On</span>
            <select
              aria-label="Quota machine"
              value={selectedHostId ?? quotaHosts[0]?.id ?? ""}
              onChange={(e) => onSelectHost(e.target.value)}
              className="min-h-10 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
            >
              {quotaHosts.map((h) => (
                <option key={h.id} value={h.id}>{h.name}</option>
              ))}
            </select>
            {spareLinePercent !== null && spareLinePercent > 0 ? (
              <span>The line marks your {spareLinePercent}% spare.</span>
            ) : null}
          </div>
        ) : null}

        {displayError ? (
          <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
            {displayError}
          </div>
        ) : null}

        {isChecking && displayProviders.length === 0 ? (
          <div className="rounded-lg border border-border p-4 text-xs text-muted-foreground">Checking quota readings…</div>
        ) : displayProviders.length > 0 ? (
          <div className="divide-y divide-border rounded-lg border border-border bg-card">
            {displayProviders.map((p) => {
              const serverAgeAtReceipt = p.ageMs ?? (p.observedAtMs !== null ? Math.max(0, displayObservedAtMs - p.observedAtMs) : null);
              const liveAgeMs = serverAgeAtReceipt !== null
                ? serverAgeAtReceipt + Math.max(0, quotaClockMs - displayReceivedAtMs)
                : null;
              const age = formatQuotaAge(liveAgeMs);
              const belowSpare = spareLinePercent !== null && p.remainingPercent !== null && p.remainingPercent < spareLinePercent;
              const ruleText = `${unknownQuotaRuleText(currentPolicy)}.`;
              const formatWithRule = (note: string) => {
                const trimmed = note.trim();
                if (!trimmed) return ruleText;
                return trimmed.includes(unknownQuotaRuleText(currentPolicy)) ? trimmed : `${trimmed} ${ruleText}`;
              };
              const rowChecking = isChecking && p.checking === true;
              const notCurrent = p.status === "ok" && (
                p.reused === true
                || rowChecking
                || isChecking
                || (p.liveReason !== null && p.liveReason !== undefined)
                || age.stale
              );
              const rowCanRetry = !rowChecking && !isChecking && (
                p.canRetry === true
                || (p.checking === true && !isChecking)
                || (p.canRetry === undefined && (p.status === "error" || p.status === "timeout"))
              );
              return (
                <div key={p.providerId} className="space-y-2 p-4">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">{p.providerName}</span>
                        {p.sharedWithHosts.length > 0 ? (
                          <span className="text-xs text-muted-foreground">Shared account with {p.sharedWithHosts.join(", ")}</span>
                        ) : null}
                      </div>

                      {p.status === "signed_out" ? (
                        <p className="text-xs text-muted-foreground">{p.note ?? "Signed out."} Sign in on this machine to use it.</p>
                      ) : p.status === "unavailable" ? (
                        <p className="text-xs text-muted-foreground">{p.note ?? "Unavailable."}</p>
                      ) : p.status === "unsupported" ? (
                        <p className="text-xs text-muted-foreground">
                          {formatWithRule(p.note ?? `${p.providerName} doesn\u2019t report quota here.`)}
                        </p>
                      ) : p.status === "timeout" ? (
                        <div className="space-y-1 text-xs">
                          <p className="text-amber-700 dark:text-amber-400">
                            <strong className="text-foreground">Unknown</strong>{" "}
                            {formatWithRule(p.note ?? `Checking ${p.providerName}\u2019s quota was too slow.`)}
                          </p>
                          {rowCanRetry ? (
                            <Button type="button" size="sm" variant="outline" className="min-h-10 text-xs" onClick={onRefreshNow}>
                              Check again
                            </Button>
                          ) : null}
                        </div>
                      ) : p.status === "error" ? (
                        <div className="space-y-1 text-xs">
                          <p className="text-amber-700 dark:text-amber-400">
                            <strong className="text-foreground">Unknown</strong>{" "}
                            {formatWithRule(p.note && /couldn.?t|fail|error|unable/i.test(p.note) ? p.note : `Couldn\u2019t check ${p.providerName}\u2019s quota.`)}
                          </p>
                          {rowCanRetry ? (
                            <Button type="button" size="sm" variant="outline" className="min-h-10 text-xs" onClick={onRefreshNow}>
                              Check again
                            </Button>
                          ) : null}
                        </div>
                      ) : (p.status === "unknown" || p.windows.length === 0) ? (
                        <div className="space-y-1 text-xs">
                          <p className="text-muted-foreground">
                            {rowChecking ? (
                              "Checking quota…"
                            ) : p.checking ? (
                              <span className="text-amber-700 dark:text-amber-400">
                                {displayError ?? `Couldn\u2019t check ${p.providerName}\u2019s quota.`}
                              </span>
                            ) : (
                              <>
                                <strong className="text-foreground">Unknown</strong>{" "}
                                {formatWithRule(p.note ?? `${p.providerName} doesn\u2019t report its quota right now.`)}
                              </>
                            )}
                          </p>
                          {p.checking && !rowChecking && rowCanRetry ? (
                            <Button type="button" size="sm" variant="outline" className="min-h-10 text-xs" onClick={onRefreshNow}>
                              Check again
                            </Button>
                          ) : null}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {notCurrent && p.note ? (
                            <p className="text-xs text-amber-700 dark:text-amber-400">{p.note}</p>
                          ) : null}
                          {p.windows.map((w, wi) => {
                            const reset = formatResetTime(w.resetsAtMs, displayObservedAtMs);
                            const wBelow = spareLinePercent !== null && w.remainingPercent < spareLinePercent;
                            return (
                              <div key={wi} className="space-y-1">
                                <div className="flex items-baseline justify-between gap-2 text-xs">
                                  <span className="min-w-0 truncate text-muted-foreground">
                                    {w.label}{reset ? `, ${reset}` : ""}
                                  </span>
                                  <span className={cn("shrink-0 font-medium", wBelow ? "text-amber-700 dark:text-amber-400" : "text-foreground")}>
                                    {w.remainingPercent}% left
                                  </span>
                                </div>
                                <div className="relative h-2 w-full overflow-hidden rounded-full bg-muted">
                                  <div
                                    className="h-full rounded-full"
                                    style={{
                                      width: `${Math.max(0, Math.min(100, w.usedPercent))}%`,
                                      backgroundColor: wBelow ? "var(--chart-4, #d97706)" : "var(--foreground)",
                                    }}
                                  />
                                  {spareLinePercent !== null && spareLinePercent > 0 ? (
                                    <div
                                      aria-hidden="true"
                                      className="absolute bottom-0 top-0 w-0.5"
                                      style={{
                                        left: `${100 - spareLinePercent}%`,
                                        backgroundColor: "#b45309",
                                      }}
                                    />
                                  ) : null}
                                </div>
                              </div>
                            );
                          })}
                          {notCurrent && rowCanRetry ? (
                            <Button type="button" size="sm" variant="outline" className="min-h-10 text-xs" onClick={onRefreshNow}>
                              Check again
                            </Button>
                          ) : null}
                        </div>
                      )}
                    </div>
                    <div className="shrink-0 text-left text-xs sm:text-right">
                      {p.observedAtMs !== null ? (
                        <div className={cn((age.stale || notCurrent) ? "text-amber-700 dark:text-amber-400 font-medium" : "text-muted-foreground")}>
                          {age.text}
                        </div>
                      ) : null}
                      {notCurrent ? (
                        <div className="text-amber-700 dark:text-amber-400">Not current</div>
                      ) : null}
                      {age.stale && p.status === "ok" ? (
                        <div className="text-muted-foreground">May have changed</div>
                      ) : null}
                      {belowSpare && spareLinePercent !== null ? (
                        <div className="text-amber-700 dark:text-amber-400">Below your {spareLinePercent}% spare</div>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-lg border border-border p-4 text-xs text-muted-foreground">No quota readings available.</div>
        )}
      </div>

      {/* Who would start now (requires a project) */}
      {scope.kind === "defaults" ? (
        <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-4">
          <h2 className="text-base font-semibold">Who would start now</h2>
          <p className="text-xs text-muted-foreground">
            Pick a project to see who would start now, since machines and provider lists differ per project.
          </p>
          {activeFactories.length > 0 ? (
            <div className="flex flex-wrap gap-2 pt-1">
              {activeFactories.map((f) => (
                <Button key={f.prefix} type="button" size="sm" variant="outline" className="min-h-10" onClick={() => onSelectProject(f.prefix)}>
                  View {f.name}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="space-y-2">
          <div>
            <h2 className="text-base font-semibold">Who would start now in {projectName ?? scope.prefix}</h2>
            <p className="text-xs text-muted-foreground">If an agent started this minute. Checking doesn&apos;t start anything.</p>
          </div>
          {nowLoading && nowData === null ? (
            <div className="rounded-lg border border-border p-4 text-xs text-muted-foreground">Checking roles…</div>
          ) : nowData && nowData.roles.length > 0 ? (
            <div className="divide-y divide-border rounded-lg border border-border bg-card">
              {nowData.roles.map((r) => (
                <div key={r.role} className="grid gap-1 p-3.5 text-sm sm:grid-cols-[8rem_10rem_1fr] sm:items-baseline sm:gap-3">
                  <div className="font-medium">{r.label}</div>
                  <div>
                    {r.outcome === "cannot_start" ? (
                      <span className="font-medium text-destructive">Can&apos;t start</span>
                    ) : (
                      <div>
                        <div className="font-medium">{r.providerName ?? r.providerId}</div>
                        {r.hostName ? <div className="text-xs text-muted-foreground">on {r.hostName}</div> : null}
                      </div>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {(() => {
                      const roleHostFailed = r.hostId !== null
                        && !checkingHostsMap[r.hostId]
                        && Boolean(hostQuotaErrorsMap[r.hostId]);
                      const reasonText = roleHostFailed && /still checking/i.test(r.reason)
                        ? r.reason.replace(/still checking/gi, "quota check failed")
                        : r.reason;
                      return (
                        <>
                          {reasonText}
                          {r.remedy ? ` ${r.remedy}` : ""}
                        </>
                      );
                    })()}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">
            If a provider cuts off a running agent at its limit, a replacement continues on the next provider in the same worktree. It applies to the Lead, Planner, Builder, QA, Designer, Security and both reviewers.
          </p>
        </div>
      )}
    </div>
  );
}

// ---------- Machines and permissions ----------

function MachinesSection({
  snapshot,
  scope,
  projectName,
  projectNames,
  busy,
  onSet,
  onReset,
}: {
  snapshot: SettingsSnapshotDto;
  scope: SettingsScopeInput;
  projectName: string | null;
  projectNames: Map<string, string>;
  busy: boolean;
  onSet: (key: string, value: unknown) => Promise<SaveResult>;
  onReset: (key: string) => void;
}) {
  const poolRow = getRow(snapshot, "machinePool")!;
  const permRow = getRow(snapshot, "agentPermissions")!;
  const currentPool = (poolRow.effective as string[] | undefined) ?? [];
  const currentPerm = (permRow.effective as "auto" | "accept-edits" | "full" | undefined) ?? "auto";
  const permRank: Record<string, number> = { auto: 0, "accept-edits": 1, full: 2 };
  const [blockedPerm, setBlockedPerm] = useState<"auto" | "accept-edits" | "full" | null>(null);

  const toggleMachine = (hostId: string, checked: boolean) => {
    const next = checked
      ? [...new Set([...currentPool, hostId])]
      : currentPool.filter((id) => id !== hostId);
    void onSet("machinePool", next);
  };

  const changePerm = (next: "auto" | "accept-edits" | "full") => {
    if ((permRank[next] ?? 0) > (permRank[currentPerm] ?? 0)) {
      setBlockedPerm(next);
      return;
    }
    setBlockedPerm(null);
    void onSet("agentPermissions", next);
  };

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div>
          <h2 className="text-base font-semibold">Machines for new worktrees</h2>
          <p className="text-xs text-muted-foreground">
            New Builder, Explorer and Designer work is shared between the machines you tick. Everything else stays on the project&apos;s own machine.
          </p>
        </div>
        <div data-setting-row="machinePool" className="divide-y divide-border rounded-lg border border-border bg-card">
          {snapshot.machines.length === 0 ? (
            <div className="p-4 text-xs text-muted-foreground">No machines reported.</div>
          ) : (
            snapshot.machines.map((m) => {
              const checked = currentPool.includes(m.id);
              const disabled = busy || (scope.kind === "project" && !m.hasCheckout && !checked);
              return (
                <label
                  key={m.id}
                  className={cn("flex min-h-10 items-start gap-3 p-4", disabled ? "opacity-60" : "cursor-pointer")}
                >
                  <Checkbox
                    checked={checked}
                    disabled={disabled}
                    aria-label={m.name}
                    onCheckedChange={(val) => toggleMachine(m.id, val === true)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">{m.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {!m.hasCheckout
                        ? `Can\u2019t be picked: it has no ${scope.kind === "project" ? scope.prefix : "project"} checkout.`
                        : m.connected
                          ? `Connected.${m.isProjectHost ? ` ${projectName ?? (scope.kind === "project" ? scope.prefix : "Project")}\u2019s own machine.` : " Has a checkout."}`
                          : "Offline right now. You can tick it, but it\u2019s skipped until it connects."}
                    </div>
                  </div>
                </label>
              );
            })
          )}
          <div className="flex flex-wrap items-center gap-2 px-4 py-3">
            <SourceBadge scope={scope} source={poolRow.source} projectName={projectName} />
            <ResetRowControl row={poolRow} scope={scope} snapshot={snapshot} busy={busy} onReset={onReset} />
          </div>
          {scope.kind === "defaults" ? (
            <div className="px-4 pb-3"><InheritorHint row={poolRow} scope={scope} projectNames={projectNames} /></div>
          ) : null}
        </div>
      </div>

      <div className="space-y-2">
        <h2 className="text-base font-semibold">What agents may do without asking</h2>
        <div className="space-y-2 rounded-lg border border-border bg-card p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">Agent permissions</div>
              <div className="text-xs text-muted-foreground">
                {PERMISSION_LABELS[currentPerm]}: {PERMISSION_EXPLANATIONS[currentPerm]}
              </div>
            </div>
            <select
              aria-label="Agent permissions"
              value={currentPerm}
              disabled={busy}
              onChange={(e) => changePerm(e.target.value as "auto" | "accept-edits" | "full")}
              className="min-h-10 rounded-md border border-input bg-background px-2.5 text-sm"
            >
              <option value="auto">Ask first</option>
              <option value="accept-edits">Edit files freely</option>
              <option value="full">Never ask</option>
            </select>
          </div>
          {blockedPerm !== null ? (() => {
            const help = terminalHelpForSet("agentPermissions", blockedPerm, scope);
            return <CommandBox reason={help.reason} command={help.command} />;
          })() : null}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <SourceBadge scope={scope} source={permRow.source} projectName={projectName} />
            <ResetRowControl row={permRow} scope={scope} snapshot={snapshot} busy={busy} onReset={onReset} />
          </div>
          <InheritorHint row={permRow} scope={scope} projectNames={projectNames} />
        </div>
      </div>
    </div>
  );
}

// ---------- Shared Guard / Boolean Row ----------

function GuardBoolRow({
  snapshot,
  rowKey,
  scope,
  projectName,
  projectNames,
  busy,
  onSet,
  onReset,
  turnOffHelp,
  turnOnHelp,
  terminalOnly,
}: {
  snapshot: SettingsSnapshotDto;
  rowKey: string;
  scope: SettingsScopeInput;
  projectName: string | null;
  projectNames: Map<string, string>;
  busy: boolean;
  onSet: (key: string, value: unknown, revision?: string) => Promise<SaveResult>;
  onReset: (key: string) => void;
  turnOffHelp?: { reason: string; command: string | null };
  turnOnHelp?: { reason: string; command: string | null };
  terminalOnly?: boolean;
}) {
  const row = getRow(snapshot, rowKey);
  if (!row) return null;
  const val = row.effective === true;
  const cannotToggle = busy || terminalOnly === true || (val && turnOffHelp !== undefined);
  return (
    <div data-setting-row={rowKey} className="space-y-2 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{row.label}</div>
          <div className="text-xs text-muted-foreground">{row.explanation}</div>
        </div>
        <ToggleSwitch
          checked={val}
          disabled={cannotToggle}
          label={row.label}
          onChange={(next) => void onSet(rowKey, next)}
        />
      </div>
      {terminalOnly ? (
        <CollapsibleCommand
          label={val ? "Why can\u2019t I turn this off here?" : "Why can\u2019t I turn this on here?"}
          command={val ? (turnOffHelp?.command ?? null) : (turnOnHelp?.command ?? null)}
          reason={val ? (turnOffHelp?.reason ?? "This setting is changed only from your own terminal.") : (turnOnHelp?.reason ?? "This setting is changed only from your own terminal.")}
        />
      ) : val && turnOffHelp ? (
        <CollapsibleCommand
          label={turnOffHelp.command ? "Show the command to turn it off" : "Why can\u2019t I turn this off here?"}
          command={turnOffHelp.command}
          reason={turnOffHelp.reason}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <SourceBadge scope={scope} source={row.source} projectName={projectName} />
        <ResetRowControl row={row} scope={scope} snapshot={snapshot} busy={busy} onReset={onReset} />
      </div>
      <InheritorHint row={row} scope={scope} projectNames={projectNames} />
    </div>
  );
}

function NumberSettingRow({
  snapshot,
  rowKey,
  unit,
  min,
  max,
  scope,
  projectName,
  projectNames,
  busy,
  onSet,
  onReset,
  tightenOnlyIncreaseBlocked,
  resetSeq = 0,
}: {
  snapshot: SettingsSnapshotDto;
  rowKey: string;
  unit: string;
  min: number;
  max: number;
  scope: SettingsScopeInput;
  projectName: string | null;
  projectNames: Map<string, string>;
  busy: boolean;
  onSet: (key: string, value: unknown, revision?: string) => Promise<SaveResult>;
  onReset: (key: string) => void;
  tightenOnlyIncreaseBlocked?: boolean;
  resetSeq?: number;
}) {
  const row = getRow(snapshot, rowKey);
  const current = Number(row?.effective ?? min);
  const [draft, setDraft] = useState(String(current));
  const [dirty, setDirty] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [blockedHelp, setBlockedHelp] = useState<{ reason: string; command: string | null } | null>(null);
  const draftRevisionRef = useRef<string | null>(null);
  const skipBlurCommitRef = useRef(false);
  const dirtyRef = useRef(false);
  const prevResetSeqRef = useRef(resetSeq);
  const prevCurrentRef = useRef(current);

  useEffect(() => {
    // Only clear a dirty draft when this page's own reset succeeded (never on an external reset or reload).
    if (resetSeq !== prevResetSeqRef.current) {
      prevResetSeqRef.current = resetSeq;
      prevCurrentRef.current = current;
      dirtyRef.current = false;
      setDirty(false);
      draftRevisionRef.current = null;
      skipBlurCommitRef.current = false;
      setDraft(String(current));
      setDraftError(null);
      setBlockedHelp(null);
      return;
    }
    if (current !== prevCurrentRef.current) {
      prevCurrentRef.current = current;
      // Check the live ref so a queued passive effect never overwrites a keystroke that just arrived.
      if (!dirtyRef.current) {
        setDraft(String(current));
        draftRevisionRef.current = null;
        skipBlurCommitRef.current = false;
      }
    }
  }, [current, resetSeq]);

  if (!row) return null;

  const commit = async (source: "blur" | "enter") => {
    if (busy) return;
    if (source === "blur" && skipBlurCommitRef.current) return;
    const trimmed = draft.trim();
    const num = trimmed === "" ? Number.NaN : Number(trimmed);
    if (!Number.isInteger(num) || num < min || num > max) {
      setDraftError(`Enter a whole number between ${min.toLocaleString()} and ${max.toLocaleString()}.`);
      return;
    }
    setDraftError(null);
    if (!dirty) {
      return;
    }
    if (num === current && row.source === "project") {
      dirtyRef.current = false;
      setDirty(false);
      draftRevisionRef.current = null;
      skipBlurCommitRef.current = false;
      return;
    }
    if (tightenOnlyIncreaseBlocked && num > current) {
      setBlockedHelp(terminalHelpForSet(rowKey, num, scope));
      return;
    }
    setBlockedHelp(null);
    const rev = draftRevisionRef.current ?? snapshot.revision;
    const result = await onSet(rowKey, num, rev);
    if (result.ok) {
      dirtyRef.current = false;
      setDirty(false);
      draftRevisionRef.current = null;
      skipBlurCommitRef.current = false;
    } else {
      skipBlurCommitRef.current = true;
      if (result.kind === "conflict") {
        draftRevisionRef.current = result.latest.revision;
      }
    }
  };

  return (
    <div data-setting-row={rowKey} className="space-y-2 p-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{row.label}</div>
          <div className="text-xs text-muted-foreground">{row.explanation}</div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Input
            type="number"
            min={min}
            max={max}
            aria-label={row.label}
            aria-invalid={draftError !== null || undefined}
            value={draft}
            disabled={busy}
            onFocus={() => {
              if (draftRevisionRef.current === null) draftRevisionRef.current = snapshot.revision;
            }}
            onChange={(e) => {
              if (draftRevisionRef.current === null) draftRevisionRef.current = snapshot.revision;
              dirtyRef.current = true;
              setDraft(e.target.value);
              setDirty(true);
              skipBlurCommitRef.current = false;
              setDraftError(null);
              setBlockedHelp(null);
            }}
            onBlur={() => void commit("blur")}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                void commit("enter");
              } else if (/^[0-9]$/.test(e.key) || e.key === "Backspace" || e.key === "Delete") {
                if (draftRevisionRef.current === null) draftRevisionRef.current = snapshot.revision;
                dirtyRef.current = true;
                setDirty(true);
                skipBlurCommitRef.current = false;
                setDraftError(null);
                setBlockedHelp(null);
              }
            }}
            className="min-h-10 w-24 text-right text-sm"
          />
          <span className="text-xs text-muted-foreground">{unit}</span>
        </div>
      </div>
      {draftError ? (
        <div role="alert" className="text-xs text-destructive">{draftError}</div>
      ) : null}
      {blockedHelp ? (
        <CommandBox command={blockedHelp.command} reason={blockedHelp.reason} />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <SourceBadge scope={scope} source={row.source} projectName={projectName} />
        <ResetRowControl row={row} scope={scope} snapshot={snapshot} busy={busy} onReset={onReset} />
      </div>
      {row.warning ? <p className="text-xs text-amber-700 dark:text-amber-400">{row.warning}</p> : null}
      <InheritorHint row={row} scope={scope} projectNames={projectNames} />
    </div>
  );
}

// ---------- Reviews and merging ----------

function ReviewsSection(props: {
  snapshot: SettingsSnapshotDto;
  scope: SettingsScopeInput;
  projectName: string | null;
  projectNames: Map<string, string>;
  busy: boolean;
  resetSeqByKey?: Record<string, number>;
  onSet: (key: string, value: unknown, revision?: string) => Promise<SaveResult>;
  onReset: (key: string) => void;
}) {
  const { snapshot, scope, busy, onSet, onReset, projectName, projectNames } = props;
  const mergeRow = getRow(snapshot, "mergePolicy")!;
  const mergeVal = (scope.kind === "project" ? (snapshot.mergeChoice ?? mergeRow.effective ?? "person") : (mergeRow.effective ?? "person")) as MergeChoice;
  const mergeOptions: readonly MergeChoice[] = scope.kind === "project" ? MERGE_CHOICES : MERGE_POLICIES;
  const delegateHelp = terminalHelpForSet("mergePolicy", "when-green", scope);
  const delegateAllHelp = terminalHelpForSet("mergePolicy", "when-green-all", scope);
  const stopHelp = terminalHelpForSet("mergePolicy", "person", scope);
  const mergeExplanation = mergeVal === "when-green-all"
    ? `${MERGE_CHOICE_LABELS["when-green-all"]}: the Lead also merges large, sensitive, rule and CI pull requests without asking, at any hour, including while you\u2019re away. Large or sensitive ones need a QA pass on that exact commit. The factory can\u2019t tell whether your GitHub checks run your tests. Each merge sends a notification and task comment with how to undo it.`
    : mergeVal === "when-green"
      ? `${MERGE_CHOICE_LABELS["when-green"]}: small non-sensitive green pull requests can be merged by the Lead. Large or sensitive ones stay yours.`
      : `${MERGE_CHOICE_LABELS.person}: the factory tells you when a pull request is ready.`;

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h2 className="text-base font-semibold">Reviews</h2>
        <div className="divide-y divide-border rounded-lg border border-border bg-card">
          <GuardBoolRow {...props} rowKey="prReviews" />
          <NumberSettingRow key={`${scopeKey(scope)}:deepReviewLines`} {...props} rowKey="deepReviewLines" unit="changed lines" min={1} max={100_000} tightenOnlyIncreaseBlocked resetSeq={props.resetSeqByKey?.deepReviewLines ?? 0} />
          <GuardBoolRow {...props} rowKey="evidenceContract" turnOffHelp={terminalHelpForSet("evidenceContract", false, scope)} />
          <GuardBoolRow {...props} rowKey="visualProofEnabled" turnOffHelp={terminalHelpForSet("visualProofEnabled", false, scope)} />
          <GuardBoolRow {...props} rowKey="rafterScans" turnOffHelp={terminalHelpForSet("rafterScans", false, scope)} />
        </div>
      </div>
      <div className="space-y-2">
        <h2 className="text-base font-semibold">Merging</h2>
        <div className="divide-y divide-border rounded-lg border border-border bg-card">
          <div data-setting-row="mergePolicy" className="space-y-2 p-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">Who merges</div>
                <div className="text-xs text-muted-foreground">{mergeExplanation}</div>
              </div>
              <select
                aria-label="Who merges"
                value={mergeVal}
                disabled={busy}
                onChange={(e) => {
                  const next = e.target.value as MergeChoice;
                  if (next !== "person") return;
                  void onSet("mergePolicy", "person");
                }}
                className="min-h-10 w-auto rounded-md border border-input bg-background px-2.5 text-sm"
              >
                {mergeOptions.map((choice) => (
                  <option key={choice} value={choice} disabled={choice !== mergeVal && choice !== "person"}>
                    {MERGE_CHOICE_LABELS[choice]}
                  </option>
                ))}
              </select>
            </div>
            {mergeVal === "person" ? (
              scope.kind === "project" ? (
                <div className="space-y-1">
                  <CollapsibleCommand
                    label="Show the command to let the Lead merge small PRs"
                    command={delegateHelp.command}
                    reason={delegateHelp.reason}
                  />
                  <CollapsibleCommand
                    label="Show the command to let the Lead merge every green PR"
                    command={delegateAllHelp.command}
                    reason="Letting the Lead merge large, sensitive, rule and CI pull requests without asking is set only from your own terminal."
                  />
                </div>
              ) : (
                <CollapsibleCommand
                  label="Why can’t I let the Lead merge here?"
                  command={delegateHelp.command}
                  reason={`${delegateHelp.reason} Letting the Lead merge every green PR (including large ones) is only available per project from your own terminal.`}
                />
              )
            ) : mergeVal === "when-green" ? (
              scope.kind === "project" ? (
                <CollapsibleCommand
                  label="Show the command to also let the Lead merge large PRs"
                  command={delegateAllHelp.command}
                  reason="To also let the Lead merge large and sensitive pull requests while you’re away, run this in your own terminal:"
                />
              ) : (
                <div className="text-xs text-muted-foreground">
                  Letting the Lead merge every green PR (including large ones) is only available per project from your own terminal.
                </div>
              )
            ) : (
              <CollapsibleCommand
                label="Show the command to stop automatic merging"
                command={stopHelp.command}
                reason="Pick You above or run this in your own terminal to stop the Lead from merging:"
              />
            )}
            <div className="flex flex-wrap items-center gap-2">
              <SourceBadge scope={scope} source={mergeRow.source} projectName={projectName} />
              <ResetRowControl row={mergeRow} scope={scope} snapshot={snapshot} busy={busy} onReset={onReset} />
            </div>
            <InheritorHint row={mergeRow} scope={scope} projectNames={projectNames} />
          </div>
          <GuardBoolRow {...props} rowKey="mergeCards" />
          <GuardBoolRow {...props} rowKey="riskSummaryEnabled" turnOffHelp={terminalHelpForSet("riskSummaryEnabled", false, scope)} />
        </div>
      </div>
    </div>
  );
}

// ---------- Planning ----------

function PlanningSection(props: {
  snapshot: SettingsSnapshotDto;
  scope: SettingsScopeInput;
  projectName: string | null;
  projectNames: Map<string, string>;
  busy: boolean;
  onSet: (key: string, value: unknown, revision?: string) => Promise<SaveResult>;
  onReset: (key: string) => void;
}) {
  const { snapshot, scope, busy, onSet, onReset, projectName, projectNames } = props;
  const modeRow = getRow(snapshot, "projectMode")!;
  const modeVal = String(modeRow.effective ?? "auto");

  return (
    <div className="space-y-2">
      <h2 className="text-base font-semibold">Planning</h2>
      <div className="divide-y divide-border rounded-lg border border-border bg-card">
        <GuardBoolRow {...props} rowKey="tracksEnabled" />
        <GuardBoolRow {...props} rowKey="designReviewEnabled" turnOffHelp={terminalHelpForSet("designReviewEnabled", false, scope)} />
        <GuardBoolRow
          {...props}
          rowKey="designFixChecksEnabled"
          terminalOnly
          turnOnHelp={terminalHelpForSet("designFixChecksEnabled", true, scope)}
          turnOffHelp={terminalHelpForSet("designFixChecksEnabled", false, scope)}
        />
        <GuardBoolRow {...props} rowKey="holdoutsEnabled" turnOffHelp={terminalHelpForSet("holdoutsEnabled", false, scope)} />
        <div data-setting-row="projectMode" className="space-y-2 p-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{modeRow.label}</div>
              <div className="text-xs text-muted-foreground">{PROJECT_MODE_LABELS[modeVal] ?? modeVal}</div>
            </div>
            <select
              aria-label="Project type"
              value={modeVal}
              disabled={busy}
              onChange={(e) => void onSet("projectMode", e.target.value)}
              className="min-h-10 rounded-md border border-input bg-background px-2.5 text-sm"
            >
              <option value="auto">Detect</option>
              <option value="greenfield">Greenfield</option>
              <option value="brownfield">Brownfield</option>
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SourceBadge scope={scope} source={modeRow.source} projectName={projectName} />
            <ResetRowControl row={modeRow} scope={scope} snapshot={snapshot} busy={busy} onReset={onReset} />
          </div>
          <InheritorHint row={modeRow} scope={scope} projectNames={projectNames} />
        </div>
      </div>
    </div>
  );
}

// ---------- Upkeep ----------

function UpkeepSection(props: {
  snapshot: SettingsSnapshotDto;
  scope: SettingsScopeInput;
  projectName: string | null;
  projectNames: Map<string, string>;
  busy: boolean;
  resetSeqByKey?: Record<string, number>;
  onSet: (key: string, value: unknown, revision?: string) => Promise<SaveResult>;
  onReset: (key: string) => void;
}) {
  const { scope } = props;
  return (
    <div className="space-y-2">
      <h2 className="text-base font-semibold">Upkeep</h2>
      <div className="divide-y divide-border rounded-lg border border-border bg-card">
        <GuardBoolRow {...props} rowKey="superviseAgents" />
        <GuardBoolRow {...props} rowKey="nightlyChecks" />
        <GuardBoolRow {...props} rowKey="outcomesEnabled" turnOffHelp={terminalHelpForSet("outcomesEnabled", false, scope)} />
        <GuardBoolRow {...props} rowKey="taskCleanupEnabled" />
        <NumberSettingRow key={`${scopeKey(scope)}:leadCompactAtTokens`} {...props} rowKey="leadCompactAtTokens" unit="tokens" min={0} max={2_000_000} resetSeq={props.resetSeqByKey?.leadCompactAtTokens ?? 0} />
      </div>
    </div>
  );
}

// ---------- Advanced: Security reviewer trial ----------

function TrialSection(props: {
  snapshot: SettingsSnapshotDto;
  scope: SettingsScopeInput;
  projectName: string | null;
  projectNames: Map<string, string>;
  busy: boolean;
  resetSeqByKey?: Record<string, number>;
  onApply: (change: ChangePayload, options?: { confirm?: string; revision?: string; ownedByDialog?: boolean }) => Promise<SaveResult>;
  onSet: (key: string, value: unknown, revision?: string) => Promise<SaveResult>;
  onReset: (key: string) => void;
}) {
  const { snapshot, scope, projectName, projectNames, busy, onApply, onSet, onReset } = props;
  const modeRow = getRow(snapshot, "shadowMode")!;
  const modeVal = String(modeRow.effective ?? "off") as "off" | "next" | "sensitive";
  const shadowRank: Record<string, number> = { off: 0, next: 1, sensitive: 2 };
  const [blockedMode, setBlockedMode] = useState<string | null>(null);
  const [editingRole, setEditingRole] = useState<AgentKey | null>(null);

  const changeMode = (next: "off" | "next" | "sensitive") => {
    if ((shadowRank[next] ?? 0) < (shadowRank[modeVal] ?? 0)) {
      setBlockedMode(next);
      return;
    }
    setBlockedMode(null);
    void onSet("shadowMode", next);
  };

  const sharedPrs = Number(getRow(snapshot, "shadowPrs")?.effective ?? 0);
  const showSeparateTrialHint = scope.kind === "project"
    && snapshot.trialSummary.scope === "shared"
    && modeVal === "next"
    && sharedPrs > 0;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-base font-semibold">Security reviewer trial</h2>
        <p className="text-xs text-muted-foreground">
          Runs a second Security reviewer next to the usual one and compares them.{" "}
          {snapshot.trialSummary.scope === "private"
            ? `This project uses its own private trial (${snapshot.trialSummary.runs} run${snapshot.trialSummary.runs === 1 ? "" : "s"}).`
            : `Uses the shared trial (${snapshot.trialSummary.runs} run${snapshot.trialSummary.runs === 1 ? "" : "s"}).`}
        </p>
      </div>
      {showSeparateTrialHint ? (
        <div role="note" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs">
          This project shares {sharedPrs} {sharedPrs === 1 ? "review" : "reviews"}. To start a separate trial, first set{" "}
          <span className="font-medium">Pull requests left</span> for this project to {sharedPrs} or more. That adds project reviews and leaves the shared {sharedPrs} available. Or wait for the shared count to reach zero.
        </div>
      ) : null}
      <div className="divide-y divide-border rounded-lg border border-border bg-card">
        <div data-setting-row="shadowMode" className="space-y-2 p-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{modeRow.label}</div>
              <div className="text-xs text-muted-foreground">{modeRow.explanation}</div>
            </div>
            <select
              aria-label="When it runs"
              value={modeVal}
              disabled={busy}
              onChange={(e) => changeMode(e.target.value as "off" | "next" | "sensitive")}
              className="min-h-10 rounded-md border border-input bg-background px-2.5 text-sm"
            >
              <option value="off">{SHADOW_MODE_LABELS.off}</option>
              <option value="next">{SHADOW_MODE_LABELS.next}</option>
              <option value="sensitive">{SHADOW_MODE_LABELS.sensitive}</option>
            </select>
          </div>
          {blockedMode !== null ? (() => {
            const help = terminalHelpForSet("shadowMode", blockedMode, scope);
            return <CommandBox reason={help.reason} command={help.command} />;
          })() : null}
          <div className="flex flex-wrap items-center gap-2">
            <SourceBadge scope={scope} source={modeRow.source} projectName={projectName} />
            <ResetRowControl row={modeRow} scope={scope} snapshot={snapshot} busy={busy} onReset={onReset} />
          </div>
          <InheritorHint row={modeRow} scope={scope} projectNames={projectNames} />
        </div>

        <NumberSettingRow key={`${scopeKey(scope)}:shadowPrs`} {...props} rowKey="shadowPrs" unit="PRs" min={0} max={50} resetSeq={props.resetSeqByKey?.shadowPrs ?? 0} />
        <GuardBoolRow {...props} rowKey="shadowBlocks" turnOffHelp={terminalHelpForSet("shadowBlocks", false, scope)} />

        {TRIAL_ROLES.map((role) => {
          const row = getRow(snapshot, role);
          if (!row) return null;
          const val = row.effective as SettingsPageRoleValue;
          const label = role === "shadow" ? "Trial reviewer model" : "Comparison model";
          return (
            <div key={role} className="flex items-start justify-between gap-3 p-4">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-sm font-medium">{label}</div>
                <div className="text-xs text-muted-foreground">
                  {providerDisplayName(val.providerId, snapshot.catalog.providers)}
                  {val.shadowCustomModel ? `, custom model ${val.shadowCustomModel}` : val.model ? `, ${val.model}` : ", its default model"}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <SourceBadge scope={scope} source={row.source} projectName={projectName} />
                  {scope.kind === "project" && row.source === "project" ? (
                    <Button type="button" size="sm" variant="outline" className="min-h-10 text-xs" disabled={busy} onClick={() => onReset(role)}>
                      Use default
                    </Button>
                  ) : null}
                </div>
              </div>
              <Button type="button" size="sm" variant="outline" className="min-h-10" disabled={busy || snapshot.catalog.status === "unavailable"} onClick={() => setEditingRole(role)}>
                Edit
              </Button>
            </div>
          );
        })}
      </div>

      {editingRole !== null ? (
        <RoleEditDialog
          open={true}
          role={editingRole}
          scope={scope}
          projectName={projectName}
          snapshot={snapshot}
          onClose={() => setEditingRole(null)}
          onApply={onApply}
          onReset={onReset}
        />
      ) : null}
    </div>
  );
}

// ---------- Advanced: Keys ----------

function KeysSection({ snapshot }: { snapshot: SettingsSnapshotDto }) {
  const href = `/settings/plugins/${encodeURIComponent(snapshot.pluginId)}`;
  const rows = [
    { key: "rafterApiKey", label: "Rafter key", emptyNote: "Used for Rafter security scans." },
    { key: "rafterGithubToken", label: "GitHub token for Rafter", emptyNote: "Only needed for private repositories." },
  ];
  return (
    <div className="space-y-2">
      <div>
        <h2 className="text-base font-semibold">Keys</h2>
        <p className="text-xs text-muted-foreground">Shared by every project. A saved key is never shown again.</p>
      </div>
      <div className="divide-y divide-border rounded-lg border border-border bg-card">
        {rows.map((item) => {
          const row = getRow(snapshot, item.key);
          const isSet = (row?.effective as { set?: boolean } | undefined)?.set === true;
          return (
            <div key={item.key} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <div className="text-sm font-medium">{item.label}</div>
                <div className="text-xs text-muted-foreground">{isSet ? "Saved." : `Not set. ${item.emptyNote}`}</div>
              </div>
              <a
                href={href}
                className="inline-flex min-h-10 items-center justify-center rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {isSet ? "Replace" : "Add"}
              </a>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------- Advanced: One-time migration ----------

function MigrationSection({ snapshot }: { snapshot: SettingsSnapshotDto }) {
  const hold = String(getRow(snapshot, "migrationHold")?.effective ?? "").trim();
  const rev = String(getRow(snapshot, "migrationReview")?.effective ?? "").trim();
  const stage = getRow(snapshot, "allowFactoryStage")?.effective === true;

  return (
    <div className="space-y-2">
      <div>
        <h2 className="text-base font-semibold">One-time migration</h2>
        <p className="text-xs text-muted-foreground">For moving records from the old plugin. Leave these alone unless a migration is under way. Changed only from your own terminal.</p>
      </div>
      <div className="divide-y divide-border rounded-lg border border-border bg-card">
        <div className="p-4">
          <div className="text-sm font-medium">Pause one factory during migration</div>
          <div className="text-xs text-muted-foreground">{hold ? `Holding ${hold}.` : "No factory is paused."}</div>
        </div>
        <div className="p-4">
          <div className="text-sm font-medium">Let reviewers finish one paused pull request</div>
          <div className="text-xs text-muted-foreground">{rev ? `Set: ${rev}.` : "None chosen."}</div>
        </div>
        <div className="p-4">
          <div className="text-sm font-medium">Allow copying from the old plugin</div>
          <div className="text-xs text-muted-foreground">{stage ? "On." : "Off."}</div>
        </div>
      </div>
    </div>
  );
}
