import { useEffect, useRef, useState } from "react";
import {
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useProviders,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { Agent, BoardTask, Column, FactoryDoctorReport, FactorySummary, PrSummary } from "./server";
import { ROLES } from "./roles";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export type MetricKey = "working" | "attention" | "in_flight" | "blocked" | "done";
export type ClickableMetricKey = "working" | "attention" | "in_flight";
export type MetricTone = "working" | "attention" | "error" | "idle";
export type MetricAgentState = { label: string; tone: MetricTone };

export type MetricLiveThread = {
  id: string;
  status: string;
  runtimeStatus: string | null;
  statusChangedAt?: number | null;
  hasPendingInteraction: boolean;
  pendingPrompt?: { text: string; createdAt: number | null } | null;
  displayTitle: string;
  latestAttentionAt: number;
  indicator: PluginSidebarThread["indicator"];
  indicatorLabel?: string | null;
  host?: { id: string; name: string } | null;
  createdAt?: number;
  updatedAt?: number;
};

export type MetricLiveAgent = {
  agent: Agent;
  thread: MetricLiveThread;
};

export type MetricTarget =
  | { kind: "thread"; threadId: string; note: string }
  | { kind: "task"; taskId: string; note: string };

export type MetricAgentRow = {
  kind: "agent";
  key: string;
  roleLabel: string;
  role: Agent["role"];
  taskKey: string | null;
  taskTitle: string | null;
  prNumber: number | null;
  displayTitle: string;
  factoryLabel: string;
  machineName: string | null;
  providerId: string;
  model: string | null;
  state: MetricAgentState;
  attentionReason: string | null;
  sinceMs: number | null;
  sinceKind: "working" | "waiting" | "started" | null;
  indicator: PluginSidebarThread["indicator"];
  target: MetricTarget;
};

export type MetricTaskRow = {
  kind: "task";
  key: string;
  taskKey: string;
  taskTitle: string;
  prNumber: number | null;
  prState: string | null;
  column: Column;
  columnLabel: string;
  factoryLabel: string;
  agentSummary: string;
  selectedAgentIndicator: PluginSidebarThread["indicator"] | null;
  target: MetricTarget;
};

export type MetricDialogRow = MetricAgentRow | MetricTaskRow;

export type MetricView = {
  key: MetricKey;
  label: string;
  title: string;
  description: string;
  emptyMessage: string;
  usesLiveThreads: boolean;
  count: number;
  tone?: string;
  rows: MetricDialogRow[];
};

const COLUMN_LABELS: Record<Column, string> = {
  backlog: "Backlog",
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
  blocked: "Blocked",
};

const TONE_TEXT: Record<MetricTone, string> = {
  working: "text-sky-600 dark:text-sky-400",
  attention: "text-amber-600 dark:text-amber-400",
  error: "text-destructive",
  idle: "text-muted-foreground",
};

export const CLICKABLE_METRICS: ReadonlySet<MetricKey> = new Set<ClickableMetricKey>([
  "working",
  "attention",
  "in_flight",
]);

function parseTimeMs(value: string | number | null | undefined): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "<1 min";
  const totalMinutes = Math.floor(ms / 60_000);
  if (totalMinutes < 1) return "<1 min";
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 24) return mins === 0 ? `${hours} h` : `${hours} h ${mins} min`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours === 0 ? `${days} d` : `${days} d ${remHours} h`;
}

function formatSinceLabel(sinceKind: MetricAgentRow["sinceKind"], elapsed: string): string {
  if (sinceKind === "working") return `working for ${elapsed}`;
  if (sinceKind === "waiting") return `waiting for ${elapsed}`;
  return `started ${elapsed} ago`;
}

function prStateLabel(pr: PrSummary): string {
  if (pr.state === "merged") return "merged";
  if (pr.state === "closed") return "closed";
  return pr.isDraft ? "draft" : "ready";
}

function agentTimestamp(entry: MetricLiveAgent): number {
  return (
    parseTimeMs(entry.agent.createdAt) ??
    parseTimeMs(entry.thread.createdAt) ??
    parseTimeMs(entry.thread.latestAttentionAt) ??
    0
  );
}

function compareNewestAgent(a: MetricLiveAgent, b: MetricLiveAgent): number {
  const diff = agentTimestamp(b) - agentTimestamp(a);
  if (diff !== 0) return diff;
  return a.agent.threadId.localeCompare(b.agent.threadId);
}

function compareWorkingRows(a: MetricAgentRow, b: MetricAgentRow): number {
  const aExact = a.sinceKind === "working" ? 0 : 1;
  const bExact = b.sinceKind === "working" ? 0 : 1;
  if (aExact !== bExact) return aExact - bExact;
  const aTime = a.sinceMs ?? Number.MAX_SAFE_INTEGER;
  const bTime = b.sinceMs ?? Number.MAX_SAFE_INTEGER;
  if (aTime !== bTime) return aTime - bTime;
  return a.key.localeCompare(b.key);
}

function compareOldestRow(a: MetricAgentRow, b: MetricAgentRow): number {
  const aTime = a.sinceMs ?? Number.MAX_SAFE_INTEGER;
  const bTime = b.sinceMs ?? Number.MAX_SAFE_INTEGER;
  if (aTime !== bTime) return aTime - bTime;
  return a.key.localeCompare(b.key);
}

function waitingReason(
  entry: MetricLiveAgent,
  pendingText: string | null,
  quiet: { last: string; since: string } | undefined,
): string {
  if (entry.agent.relayFinal === true) {
    return "QA needs you. Open the thread to answer or approve.";
  }
  if (pendingText !== null) return pendingText;
  if (quiet !== undefined) {
    const trimmed = quiet.last.trim();
    if (trimmed === "" || trimmed.toLowerCase() === "a question") {
      return "Open the thread to answer the agent's question";
    }
    return `Waiting for your answer: ${trimmed}`;
  }
  if (entry.thread.hasPendingInteraction) {
    return "Open the thread to answer or approve";
  }
  return "Open the thread to respond";
}

export function buildMetricViews({
  factory,
  tasks,
  live,
  doctor,
  liveThreadsError = false,
  getAgentState,
}: {
  factory: Pick<FactorySummary, "name" | "prefix">;
  tasks: BoardTask[];
  live: MetricLiveAgent[];
  doctor: FactoryDoctorReport | null;
  liveThreadsError?: boolean;
  getAgentState: (thread: MetricLiveThread) => MetricAgentState;
}): MetricView[] {
  const factoryLabel = `${factory.name} (${factory.prefix})`;
  const tasksByKey = new Map<string, BoardTask>(tasks.map((task) => [task.key, task]));
  const agentsByTask = new Map<string, MetricLiveAgent[]>();
  for (const entry of live) {
    if (entry.agent.taskKey === null) continue;
    const list = agentsByTask.get(entry.agent.taskKey);
    if (list === undefined) {
      agentsByTask.set(entry.agent.taskKey, [entry]);
    } else {
      list.push(entry);
    }
  }
  const quietWaitingByThread = new Map<string, { last: string; since: string }>();
  if (doctor !== null) {
    for (const quiet of doctor.boardHealth.quietAgents) {
      if (quiet.state === "waiting") {
        quietWaitingByThread.set(quiet.threadId, { last: quiet.last, since: quiet.since });
      }
    }
  }

  const toAgentRow = (entry: MetricLiveAgent, mode: "working" | "attention"): MetricAgentRow => {
    const state = getAgentState(entry.thread);
    const task = entry.agent.taskKey === null ? undefined : tasksByKey.get(entry.agent.taskKey);
    const createdMs = parseTimeMs(entry.agent.createdAt) ?? parseTimeMs(entry.thread.createdAt);

    let quiet: { last: string; since: string } | undefined;
    let pendingText: string | null = null;
    let sinceMs: number | null;
    let sinceKind: MetricAgentRow["sinceKind"];
    if (mode === "working") {
      const workingSinceMs = parseTimeMs(entry.thread.statusChangedAt);
      if (workingSinceMs !== null) {
        sinceMs = workingSinceMs;
        sinceKind = "working";
      } else {
        sinceMs = createdMs;
        sinceKind = createdMs === null ? null : "started";
      }
    } else {
      const latestAttentionMs = parseTimeMs(entry.thread.latestAttentionAt);
      const isRelayFinal = entry.agent.relayFinal === true;
      const pending = isRelayFinal ? null : entry.thread.pendingPrompt;
      if (pending !== undefined && pending !== null && pending.text.trim() !== "") {
        pendingText = pending.text.trim();
      }
      const candidate = isRelayFinal ? undefined : quietWaitingByThread.get(entry.agent.threadId);
      const candidateMs = parseTimeMs(candidate?.since);
      // Never show a question recorded before the current wait began.
      if (
        pendingText === null &&
        candidate !== undefined &&
        candidateMs !== null &&
        (latestAttentionMs === null || candidateMs >= latestAttentionMs)
      ) {
        quiet = candidate;
      }
      const waitMs = parseTimeMs(pending?.createdAt) ?? parseTimeMs(quiet?.since) ?? latestAttentionMs;
      sinceMs = waitMs ?? createdMs;
      sinceKind = sinceMs === null ? null : waitMs !== null ? "waiting" : "started";
    }

    return {
      kind: "agent",
      key: entry.agent.threadId,
      roleLabel: ROLES[entry.agent.role].label,
      role: entry.agent.role,
      taskKey: entry.agent.taskKey,
      taskTitle: task?.title ?? null,
      prNumber: entry.agent.pr ?? task?.pr?.number ?? null,
      displayTitle: entry.thread.displayTitle,
      factoryLabel,
      machineName: entry.agent.machine?.name ?? entry.thread.host?.name ?? null,
      providerId: entry.agent.providerId,
      model: entry.agent.model ?? null,
      state,
      attentionReason: mode === "attention" ? waitingReason(entry, pendingText, quiet) : null,
      sinceMs,
      sinceKind,
      indicator: entry.thread.indicator,
      target: {
        kind: "thread",
        threadId: entry.agent.threadId,
        note: "Opens thread",
      },
    };
  };

  const toTaskRow = (task: BoardTask): MetricTaskRow => {
    const eligibleAgents = (agentsByTask.get(task.key) ?? []).filter(
      (entry) => !ROLES[entry.agent.role].factoryStarted,
    );
    const workingAgents = eligibleAgents.filter((entry) => getAgentState(entry.thread).tone === "working");
    const waitingAgents = eligibleAgents.filter((entry) => getAgentState(entry.thread).tone === "attention");
    const hasWorking = workingAgents.length > 0;
    const hasWaiting = !hasWorking && waitingAgents.length > 0;
    const chosen = hasWorking
      ? [...workingAgents].sort(compareNewestAgent)[0]
      : hasWaiting
        ? [...waitingAgents].sort(compareNewestAgent)[0]
        : eligibleAgents.length > 0
          ? [...eligibleAgents].sort(compareNewestAgent)[0]
          : undefined;
    const chosenState = chosen === undefined ? null : getAgentState(chosen.thread);
    const chosenRole = chosen === undefined ? null : ROLES[chosen.agent.role].label;

    let agentSummary = liveThreadsError ? "Agent status unknown" : "No active agent";
    let target: MetricTarget = {
      kind: "task",
      taskId: task.id,
      note: liveThreadsError ? "Agent status unknown · opens task" : "No active thread · opens task",
    };
    if (chosen !== undefined && chosenState !== null && chosenRole !== null) {
      const stateWord = chosenState.label.toLowerCase();
      if (eligibleAgents.length === 1) {
        agentSummary = `${chosenRole} (${stateWord})`;
        target = {
          kind: "thread",
          threadId: chosen.agent.threadId,
          note: hasWorking
            ? `Opens ${chosenRole} thread (working)`
            : hasWaiting
              ? `Opens ${chosenRole} thread (needs you)`
              : `Opens ${chosenRole} thread`,
        };
      } else if (hasWorking) {
        agentSummary = `${chosenRole} (${stateWord} · ${eligibleAgents.length} threads)`;
        target = {
          kind: "thread",
          threadId: chosen.agent.threadId,
          note: `Opens ${chosenRole} thread (working)`,
        };
      } else if (hasWaiting) {
        agentSummary = `${chosenRole} (${stateWord} · ${eligibleAgents.length} threads)`;
        target = {
          kind: "thread",
          threadId: chosen.agent.threadId,
          note: `Opens ${chosenRole} thread (needs you)`,
        };
      } else {
        agentSummary = `${chosenRole} (${stateWord} · newest of ${eligibleAgents.length} threads)`;
        target = {
          kind: "thread",
          threadId: chosen.agent.threadId,
          note: `Opens ${chosenRole} thread (newest)`,
        };
      }
    }

    return {
      kind: "task",
      key: task.id,
      taskKey: task.key,
      taskTitle: task.title,
      prNumber: task.pr?.number ?? null,
      prState: task.pr === null ? null : prStateLabel(task.pr),
      column: task.column,
      columnLabel: COLUMN_LABELS[task.column],
      factoryLabel,
      agentSummary,
      selectedAgentIndicator: chosen === undefined ? null : chosen.thread.indicator,
      target,
    };
  };

  const workingRows = live
    .filter((entry) => getAgentState(entry.thread).tone === "working")
    .map((entry) => toAgentRow(entry, "working"))
    .sort(compareWorkingRows);

  const attentionRows = live
    .filter((entry) => getAgentState(entry.thread).tone === "attention")
    .map((entry) => toAgentRow(entry, "attention"))
    .sort(compareOldestRow);

  const inFlightRows = tasks
    .filter((task) => task.column === "in_progress" || task.column === "in_review")
    .map(toTaskRow);

  const blockedCount = tasks.filter((task) => task.column === "blocked").length;
  const doneCount = tasks.filter((task) => task.column === "done").length;

  return [
    {
      key: "working",
      label: "agents working",
      title: "Agents working",
      description: "Live agents currently working on tasks.",
      emptyMessage: "No agents are working right now.",
      usesLiveThreads: true,
      count: workingRows.length,
      tone: workingRows.length > 0 ? TONE_TEXT.working : undefined,
      rows: workingRows,
    },
    {
      key: "attention",
      label: "need you",
      title: "Need you",
      description: "Live agents waiting for your answer or approval.",
      emptyMessage: "Nothing needs you right now.",
      usesLiveThreads: true,
      count: attentionRows.length,
      tone: attentionRows.length > 0 ? TONE_TEXT.attention : undefined,
      rows: attentionRows,
    },
    {
      key: "in_flight",
      label: "in flight",
      title: "In flight",
      description: "Tasks currently in progress or in review.",
      emptyMessage: "No tasks are in progress or in review.",
      usesLiveThreads: false,
      count: inFlightRows.length,
      rows: inFlightRows,
    },
    {
      key: "blocked",
      label: "blocked",
      title: "Blocked",
      description: "Tasks currently marked blocked.",
      emptyMessage: "No tasks are blocked.",
      usesLiveThreads: false,
      count: blockedCount,
      tone: blockedCount > 0 ? "text-destructive" : undefined,
      rows: [],
    },
    {
      key: "done",
      label: "done",
      title: "Done",
      description: "Completed tasks on this board.",
      emptyMessage: "No tasks are done yet.",
      usesLiveThreads: false,
      count: doneCount,
      rows: [],
    },
  ];
}

export function MetricDialog({
  metric,
  showFactory,
  liveThreadsError = false,
  boardError = null,
  onOpenTask,
  onClose,
  getTriggerElement,
}: {
  metric: MetricView | null;
  showFactory: boolean;
  liveThreadsError?: boolean;
  boardError?: string | null;
  onOpenTask: (taskId: string) => void;
  onClose: () => void;
  getTriggerElement?: (key: MetricKey) => HTMLButtonElement | null;
}) {
  const navigate = useBbNavigate();
  const { providers } = experimental_useProviders();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const lastMetricKeyRef = useRef<MetricKey | null>(null);
  const restoreFocusRef = useRef(true);

  const isOpen = metric !== null;
  const activeKey = metric?.key ?? null;

  useEffect(() => {
    if (activeKey !== null) {
      lastMetricKeyRef.current = activeKey;
      restoreFocusRef.current = true;
      setNowMs(Date.now());
    }
  }, [activeKey]);

  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [isOpen]);

  const providerName = (providerId: string) =>
    providers.find((candidate) => candidate.id === providerId)?.displayName ?? providerId;

  const restoreFocus = () => {
    if (!restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    const key = lastMetricKeyRef.current;
    if (key === null) return;
    const trigger = getTriggerElement?.(key) ?? null;
    if (trigger?.isConnected) {
      trigger.focus({ preventScroll: true });
    }
  };

  const openTarget = (target: MetricTarget) => {
    restoreFocusRef.current = false;
    onClose();
    if (target.kind === "thread") {
      navigate.toThread(target.threadId, { split: true });
    } else {
      onOpenTask(target.taskId);
    }
  };

  const showLiveError = metric !== null && liveThreadsError;

  return (
    <Dialog open={isOpen} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        hideCloseButton
        className="flex max-h-[85dvh] min-h-0 flex-col gap-3 overflow-hidden sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          if (restoreFocusRef.current) {
            event.preventDefault();
            restoreFocus();
          }
        }}
        onAfterCloseAutoFocus={() => {
          restoreFocus();
        }}
      >
        {metric === null ? null : (
          <>
            <DialogHeader className="shrink-0 flex-row items-start justify-between gap-3 space-y-0">
              <div className="min-w-0 space-y-1">
                <DialogTitle className="flex flex-wrap items-baseline gap-2">
                  <span>{metric.title}</span>
                  <span className={cn("text-sm font-semibold tabular-nums text-muted-foreground", metric.tone)}>
                    {metric.count}
                  </span>
                </DialogTitle>
                <DialogDescription>{metric.description}</DialogDescription>
              </div>
              <DialogClose asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Close"
                  className="shrink-0"
                >
                  <Icon name="X" className="size-4" />
                </Button>
              </DialogClose>
            </DialogHeader>

            <div className="min-h-0 flex-1 space-y-2 overflow-x-hidden overflow-y-auto">
              {boardError === null ? null : (
                <p
                  role="alert"
                  className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive [overflow-wrap:anywhere]"
                >
                  Could not read the latest board data: {boardError}
                </p>
              )}

              {showLiveError ? (
                <p
                  role="alert"
                  className={cn(
                    "rounded-md border px-3 py-2 text-xs [overflow-wrap:anywhere]",
                    metric.usesLiveThreads
                      ? "border-destructive/40 bg-destructive/10 text-destructive"
                      : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
                  )}
                >
                  {metric.usesLiveThreads
                    ? "Could not read live agent status, so this list may be incomplete or unavailable."
                    : "Could not read live agent status, so active agent threads may be missing."}
                </p>
              ) : null}

              {metric.rows.length === 0 ? (
                metric.usesLiveThreads && liveThreadsError ? null : (
                  <div
                    role="status"
                    className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground"
                  >
                    {metric.emptyMessage}
                  </div>
                )
              ) : (
                <ul className="space-y-1.5" aria-label={metric.title}>
                  {metric.rows.map((row) =>
                    row.kind === "agent" ? (
                      <li key={row.key} className="min-w-0">
                        <button
                          type="button"
                          onClick={() => openTarget(row.target)}
                          className="flex w-full min-w-0 flex-col gap-1 rounded-md border border-border bg-card px-3 py-2.5 text-left transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                            <ThreadStatusGlyph indicator={row.indicator} size="compact" />
                            <span className="font-medium">{row.roleLabel}</span>
                            {row.taskKey === null ? null : (
                              <span className="font-mono text-xs text-muted-foreground">{row.taskKey}</span>
                            )}
                            {row.prNumber === null ? null : (
                              <span className="font-mono text-xs text-muted-foreground">PR #{row.prNumber}</span>
                            )}
                            <span className={cn("ml-auto shrink-0 text-xs font-medium", TONE_TEXT[row.state.tone])}>
                              {row.state.label}
                            </span>
                          </div>

                          <div className="min-w-0 text-sm text-foreground [overflow-wrap:anywhere]">
                            {row.taskTitle ?? row.displayTitle}
                          </div>

                          {row.attentionReason === null ? null : (
                            <div className="min-w-0 text-xs text-amber-700 dark:text-amber-300 [overflow-wrap:anywhere]">
                              {row.attentionReason}
                            </div>
                          )}

                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                            {showFactory ? <span>{row.factoryLabel}</span> : null}
                            {row.machineName === null ? null : <span>{row.machineName}</span>}
                            <span>
                              {providerName(row.providerId)}
                              {row.model === null ? "" : ` · ${row.model}`}
                            </span>
                            {row.sinceMs === null ? null : (
                              <span>{formatSinceLabel(row.sinceKind, formatElapsed(nowMs - row.sinceMs))}</span>
                            )}
                          </div>

                          <div className="text-[11px] font-medium text-muted-foreground">
                            {row.target.note}
                          </div>
                        </button>
                      </li>
                    ) : (
                      <li key={row.key} className="min-w-0">
                        <button
                          type="button"
                          onClick={() => openTarget(row.target)}
                          className="flex w-full min-w-0 flex-col gap-1 rounded-md border border-border bg-card px-3 py-2.5 text-left transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                            <span className="font-mono text-xs font-medium text-muted-foreground">{row.taskKey}</span>
                            {row.prNumber === null ? null : (
                              <span className="font-mono text-xs text-muted-foreground">
                                PR #{row.prNumber}
                                {row.prState === null ? "" : ` (${row.prState})`}
                              </span>
                            )}
                            <span className="ml-auto shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
                              {row.columnLabel}
                            </span>
                          </div>

                          <div className="min-w-0 text-sm text-foreground [overflow-wrap:anywhere]">
                            {row.taskTitle}
                          </div>

                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                            {row.selectedAgentIndicator === null ? null : (
                              <ThreadStatusGlyph indicator={row.selectedAgentIndicator} size="compact" />
                            )}
                            <span>{row.agentSummary}</span>
                            {showFactory ? <span>· {row.factoryLabel}</span> : null}
                          </div>

                          <div className="text-[11px] font-medium text-muted-foreground">
                            {row.target.note}
                          </div>
                        </button>
                      </li>
                    ),
                  )}
                </ul>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
