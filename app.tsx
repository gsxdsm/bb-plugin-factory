// bb-plugin-factory frontend: the Factory page in the left navigation rail.
//
// One page per factory (/plugins/desvio-factory/factory/<PREFIX>): the agents strip
// on top, with live status from the host's own thread cache, and the board
// below, read from the server and refetched on its "board-changed" signal.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent, FormEvent, ReactNode } from "react";
import {
  Markdown,
  definePluginApp,
  experimental_ProviderIcon as ProviderIcon,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useProviders,
  experimental_useSidebarThreads,
  useBbNavigate,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { PluginPendingInteractionProps, PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type {
  Agent,
  BoardTask,
  Column,
  FactoryDoctorReport,
  FactoryHealth,
  FactorySummary,
  LiveThread,
  MergeCardPayload,
  NightlyReport,
  PrSummary,
  RunReport,
  TaskComment,
  TokenProfile,
  rpcContract,
} from "./server";
import { describeClearedBlocker } from "./blockers";
import { describeQuietAgent, quietKey, type QuietAgent } from "./silence";
import type { RepoInspection } from "./host-contract";
import { DESIGN_LENS_LABELS, ROLES, TRACKS, WORKER_ROLE_IDS, type AssignableRoleId, type ProjectMode, type Track } from "./roles";
import { TOKEN_OUTCOME_LABELS, shareBarWidth, sharePercent } from "./token-profile";
import { holdoutCounts, holdoutPassRate } from "./holdout-text";
import { SettingsPage } from "./SettingsPage";
import { buildSettingsSubPath, parseFactorySubPath } from "./settings-page-helpers";
import { CLICKABLE_METRICS, MetricDialog, buildMetricViews, type MetricKey, type MetricView } from "./MetricDialog";
import { LeadAgentsRow, type LeadAgentsRowProps } from "./AgentsBar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const PANEL_PATH = "factory";

const COLUMNS: { id: Column; label: string; dot: string }[] = [
  { id: "backlog", label: "Backlog", dot: "bg-muted-foreground/50" },
  { id: "todo", label: "To do", dot: "bg-sky-500" },
  { id: "in_progress", label: "In progress", dot: "bg-amber-500" },
  { id: "in_review", label: "In review", dot: "bg-violet-500" },
  { id: "done", label: "Done", dot: "bg-emerald-500" },
  { id: "blocked", label: "Blocked", dot: "bg-red-500" },
];

const PRIORITY_STYLE: Record<string, string> = {
  urgent: "text-red-600 dark:text-red-400",
  high: "text-orange-600 dark:text-orange-400",
  medium: "text-amber-600 dark:text-amber-400",
  low: "text-muted-foreground",
};

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

// ---------- Agent status ----------

type AgentState = { label: string; tone: "working" | "attention" | "error" | "idle" };

export type LiveThreadView = Omit<LiveThread, "indicator" | "statusChangedAt" | "pendingPrompt"> & {
  indicator: PluginSidebarThread["indicator"];
  statusChangedAt?: number | null;
  pendingPrompt?: { text: string; createdAt: number | null } | null;
};

export function agentState(thread: LiveThreadView): AgentState {
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") {
    return { label: "Needs you", tone: "attention" };
  }
  if (thread.status === "error" || thread.runtimeStatus === "error" || thread.indicator === "unread-error") {
    return { label: "Error", tone: "error" };
  }
  if (
    thread.status === "active" ||
    thread.status === "starting" ||
    thread.status === "pending" ||
    thread.runtimeStatus === "provisioning"
  ) {
    return { label: "Working", tone: "working" };
  }
  if (thread.indicator === "unread-success") return { label: "Finished", tone: "idle" };
  return { label: "Idle", tone: "idle" };
}

const TONE_TEXT: Record<AgentState["tone"], string> = {
  working: "text-sky-600 dark:text-sky-400",
  attention: "text-amber-600 dark:text-amber-400",
  error: "text-destructive",
  idle: "text-muted-foreground",
};

/** Factory agents that are still unarchived (sidebar threads plus hidden agents from factory_board), with their live thread state. */
export function useLiveAgents(agents: Agent[], fallbackThreads: LiveThread[]) {
  const { threads } = experimental_useSidebarThreads();
  return useMemo(() => {
    const byId = new Map<string, LiveThreadView>(fallbackThreads.map((thread) => [thread.id, thread]));
    for (const thread of threads) {
      const fallback = byId.get(thread.id);
      const sameWait =
        fallback !== undefined &&
        fallback.hasPendingInteraction === thread.hasPendingInteraction &&
        fallback.latestAttentionAt === thread.latestAttentionAt;
      byId.set(thread.id, {
        ...thread,
        statusChangedAt:
          fallback !== undefined && fallback.status === thread.status
            ? (fallback.statusChangedAt ?? null)
            : null,
        pendingPrompt: sameWait ? (fallback.pendingPrompt ?? null) : null,
      });
    }
    return agents
      .map((agent) => ({ agent, thread: byId.get(agent.threadId) }))
      .filter((entry): entry is { agent: Agent; thread: LiveThreadView } => entry.thread !== undefined);
  }, [agents, fallbackThreads, threads]);
}
type LiveAgent = ReturnType<typeof useLiveAgents>[number];

// ---------- Pull request chips ----------

const VERDICT_STYLE: Record<PrSummary["checks"][number]["verdict"], { mark: string; className: string }> = {
  approve: { mark: "✓", className: "text-emerald-600 dark:text-emerald-400" },
  changes: { mark: "✗", className: "text-destructive" },
  pending: { mark: "…", className: "text-muted-foreground" },
  dismissed: { mark: "–", className: "text-muted-foreground" },
};

/** The latest verdict per role, in a fixed order. */
function latestChecks(pr: PrSummary) {
  const byRole = new Map<string, PrSummary["checks"][number]>();
  for (const check of pr.checks) byRole.set(check.role, check);
  return ["review1", "review2", "security", "shadow"].flatMap((role) => byRole.get(role) ?? []);
}

// ---------- Tracks and exploration ----------

const TRACK_LABEL: Record<Track, string> = { direct: "Direct", plan: "Plan", explore: "Explore" };
const TRACK_NOTE: Record<Track, string> = {
  direct: "Straight to a Builder.",
  plan: "The Planner's READY plan comes before a Builder.",
  explore: "An Explorer tries it first, with a time box and no PR. You decide what comes next.",
};

// ---------- Design review ----------

const DESIGN_STATE_LABEL: Record<NonNullable<BoardTask["design"]>["state"], string> = {
  reviewing: "Design review",
  clean: "Design passed",
  settled: "Design passed",
  resolving: "Design findings",
  escalated: "Design: your call",
  "needs-new-plan": "Design: plan being fixed",
  accepted: "Plan accepted",
  superseded: "Design review",
};

function DesignChip({ task }: { task: BoardTask }) {
  if (task.design === null) return null;
  const label = task.design.passed ? "Design passed" : DESIGN_STATE_LABEL[task.design.state];
  const warn = !task.design.passed && task.design.state === "escalated";
  return (
    <span className={cn("rounded border px-1.5 py-0.5", warn ? "border-amber-500/50 text-amber-600 dark:text-amber-400" : "border-border")} title={`Round ${task.design.round}, ${task.design.fixCheck ? "fix check" : task.design.focused ? "re-check" : `${task.design.depth} depth`}`}>
      {label}
    </span>
  );
}

/** The READY plan's questions only the person can answer: keep the plan's assumption, or answer differently. */
function PersonQuestionsPanel({ task }: { task: BoardTask }) {
  const rpc = useRpc<typeof rpcContract>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (task.personQuestions.length === 0) return null;
  const answer = async (questionId: string, choice: "keep" | "change") => {
    setPending(`${questionId}:${choice}`);
    setError(null);
    try {
      await rpc.call("task_plan_answer", { taskKey: task.key, questionId, choice, answer: choice === "change" ? (drafts[questionId] ?? "").trim() || null : null });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(null);
    }
  };
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">Questions for you in the plan</div>
      <ul className="space-y-1.5 text-xs">
        {task.personQuestions.map((question) => (
          <li key={question.id} className="space-y-1 rounded-md border border-border p-2">
            <div className="whitespace-pre-line"><span className="font-medium">{question.id}.</span> {question.text}</div>
            {question.assumed === null ? null : <div className="text-muted-foreground">The plan assumes: {question.assumed}</div>}
            {question.answer !== null ? (
              <div>{question.answer.choice === "keep" ? "You kept the plan's assumption." : `You answered: ${question.answer.text}`}</div>
            ) : (
              <div className="flex flex-wrap items-center gap-1">
                <Button size="sm" variant="outline" disabled={pending !== null} onClick={() => void answer(question.id, "keep")}>
                  {pending === `${question.id}:keep` ? "Saving…" : "Keep the assumption"}
                </Button>
                <Input
                  className="h-8 min-w-40 flex-1 text-xs"
                  value={drafts[question.id] ?? ""}
                  onChange={(event) => setDrafts((current) => ({ ...current, [question.id]: event.target.value }))}
                  placeholder="Or your answer"
                  aria-label={`Your answer to ${question.id}`}
                />
                <Button size="sm" variant="outline" disabled={pending !== null || (drafts[question.id] ?? "").trim() === ""} onClick={() => void answer(question.id, "change")}>
                  {pending === `${question.id}:change` ? "Sending…" : "Answer differently"}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {error === null ? null : <Alert>{error}</Alert>}
    </div>
  );
}

/** The latest round's lenses and findings, with Keep or Fix for each finding escalated to the person. */
function DesignReviewPanel({ task }: { task: BoardTask }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const design = task.design;
  if (design === null) return null;
  const decide = async (findingId: string, choice: "keep" | "fix") => {
    setPending(`${findingId}:${choice}`);
    setError(null);
    try {
      await rpc.call("task_design_decide", { taskKey: task.key, findingId, choice });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(null);
    }
  };
  const severityTone = (severity: string) => (severity === "blocker" ? "text-destructive" : severity === "major" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground");
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">
        Design review · round {design.round} · {design.fixCheck ? "fix check" : design.focused ? "re-check" : design.depth === "full" ? "full depth" : "core lenses"} · {design.passed ? "passed" : DESIGN_STATE_LABEL[design.state].replace(/^Design:? ?/, "").toLowerCase() || "in progress"}
      </div>
      <div className="flex flex-wrap gap-1 text-[10px]">
        {design.lenses.map((entry) => (
          <button key={entry.threadId} type="button" className="rounded border border-border px-1.5 py-0.5 hover:bg-state-hover" onClick={() => navigate.toThread(entry.threadId, { split: true })}>
            {DESIGN_LENS_LABELS[entry.lens]} {entry.recorded ? "✓" : "…"}
          </button>
        ))}
      </div>
      {design.findings.length === 0 ? (
        <p className="text-xs text-muted-foreground">{design.lenses.every((entry) => entry.recorded) ? "No findings." : "Reviewers are reading the plan."}</p>
      ) : (
        <ul className="space-y-1.5 text-xs">
          {design.findings.map((finding) => (
            <li key={finding.id} className="rounded-md border border-border p-2">
              <div className="flex items-baseline gap-2">
                <span className={cn("font-medium capitalize", severityTone(finding.severity))}>{finding.severity}</span>
                <span className="font-medium">{finding.title}</span>
                <span className="ml-auto shrink-0 text-muted-foreground">{DESIGN_LENS_LABELS[finding.lens]}</span>
              </div>
              {finding.resolution === null ? (
                <div className="text-muted-foreground">{finding.severity === "nit" ? "Optional" : design.fixCheck && finding.severity === "major" ? "Goes to the Builder" : "Waiting for the Planner"}</div>
              ) : (
                <div>
                  <span className="font-medium capitalize">{finding.resolution.as}</span>
                  {finding.resolution.note === "" ? null : <span className="text-muted-foreground"> · {finding.resolution.note}</span>}
                  {finding.decision === null ? null : <span> · you chose to {finding.decision.choice === "keep" ? "keep the plan" : "fix it"}</span>}
                </div>
              )}
              {finding.resolution?.as === "escalate" && finding.decision === null ? (
                <div className="mt-1.5 flex gap-1">
                  <Button size="sm" variant="outline" disabled={pending !== null} onClick={() => void decide(finding.id, "keep")}>{pending === `${finding.id}:keep` ? "Saving…" : "Keep the plan"}</Button>
                  <Button size="sm" variant="outline" disabled={pending !== null} onClick={() => void decide(finding.id, "fix")}>{pending === `${finding.id}:fix` ? "Saving…" : "Fix it"}</Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {error === null ? null : <Alert>{error}</Alert>}
    </div>
  );
}

type Holdouts = NonNullable<BoardTask["holdouts"]>;
/** The counts in words: never the scenarios themselves. */
function holdoutLabel(holdouts: Holdouts): string {
  if (holdouts.state === "writing") return "Holdouts being written";
  if (holdouts.state === "none") return "No holdouts";
  if (holdouts.sha === null) return `${holdouts.total} holdouts, not run`;
  return `Holdouts ${holdouts.pass}/${holdouts.total}`;
}
/** The same words as status and the merge card. */
const holdoutDetail = (holdouts: Holdouts): string => holdoutCounts(holdouts);

function HoldoutChip({ task }: { task: BoardTask }) {
  const holdouts = task.holdouts;
  if (holdouts === null || holdouts.state === "none") return null;
  const warn = holdouts.fail > 0 || holdouts.invalid > 0;
  return (
    <span className={cn("rounded border px-1.5 py-0.5", warn ? "border-amber-500/50 text-amber-600 dark:text-amber-400" : "border-border text-muted-foreground")} title={holdoutDetail(holdouts)}>
      {holdoutLabel(holdouts)}
    </span>
  );
}

const HOLDOUT_TEMPLATE = "## S1. <one-line title>\nStart: <the state before the steps>\nSteps:\n1. <what the person does>\nExpect: <what the person observes>\n";
const HOLDOUT_RESULT_TONE: Record<string, string> = {
  pass: "text-emerald-600 dark:text-emerald-400",
  fail: "text-destructive",
  invalid: "text-amber-600 dark:text-amber-400",
};

/** The task's holdout scenarios, which only QA and the person read: loaded on request, and editable. */
function HoldoutsPanel({ task, enabled }: { task: BoardTask; enabled: boolean }) {
  const rpc = useRpc<typeof rpcContract>();
  type View = Awaited<ReturnType<typeof rpc.call<"task_scenarios_get">>>;
  const [view, setView] = useState<View | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const holdouts = task.holdouts;
  if (holdouts === null && !enabled) return null;
  const load = async () => {
    setPending(true);
    setError(null);
    try {
      setView(await rpc.call("task_scenarios_get", { taskKey: task.key }));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(false);
    }
  };
  const save = async () => {
    if (draft === null) return;
    setPending(true);
    setError(null);
    try {
      await rpc.call("task_scenarios_save", { taskKey: task.key, text: draft });
      setDraft(null);
      setView(await rpc.call("task_scenarios_get", { taskKey: task.key }));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">
        Holdout scenarios{holdouts === null ? " · none yet: a Scenario writer starts with the Builder" : ` · ${holdoutDetail(holdouts)}`}
      </div>
      {view === null ? (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => void load()}>{pending ? "Loading…" : "Show scenarios"}</Button>
      ) : draft !== null ? (
        <div className="space-y-1.5">
          <textarea
            className="min-h-48 w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-label={`Holdout scenarios for ${task.key}`}
          />
          <p className="text-xs text-muted-foreground">Each scenario starts with a heading like "## S1. Title". Saving makes a new version: QA's earlier results stop counting, and the Lead is asked to run QA again.</p>
          <div className="flex gap-1">
            <Button size="sm" disabled={pending || draft.trim() === ""} onClick={() => void save()}>{pending ? "Saving…" : "Save"}</Button>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          {view.scenarios.length === 0 ? (
            <p className="text-xs text-muted-foreground">{view.summary?.state === "writing" ? "The Scenario writer is still writing them." : "None saved."}</p>
          ) : (
            <ul className="space-y-1 text-xs">
              {view.scenarios.map((scenario) => (
                <li key={scenario.id} className="rounded-md border border-border p-2">
                  <div className="flex items-baseline gap-2">
                    <span className="font-medium">{scenario.id}.</span>
                    <span>{scenario.title}</span>
                    {scenario.latest === null ? (
                      <span className="ml-auto shrink-0 text-muted-foreground">not run</span>
                    ) : (
                      <span className={cn("ml-auto shrink-0 font-medium", HOLDOUT_RESULT_TONE[scenario.latest.result])}>{scenario.latest.result} at {scenario.latest.sha.slice(0, 7)}</span>
                    )}
                  </div>
                  {scenario.latest?.note == null ? null : <div className="text-muted-foreground">QA: {scenario.latest.note}</div>}
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-1">
            <Button size="sm" variant="outline" disabled={pending} onClick={() => setDraft(view.text ?? HOLDOUT_TEMPLATE)}>{view.text === null ? "Write them" : "Edit"}</Button>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => setView(null)}>Hide</Button>
          </div>
          <p className="text-xs text-muted-foreground">Only QA and you read these. The Builder never sees them, so keep them out of task comments.</p>
        </div>
      )}
      {error === null ? null : <Alert>{error}</Alert>}
    </div>
  );
}

/** The track, how far exploring has got, and advice to close, as chips on a card. */
function TrackChips({ task }: { task: BoardTask }) {
  const unanswered = task.personQuestions.filter((question) => question.answer === null).length;
  const holdoutChip = task.holdouts !== null && task.holdouts.state !== "none";
  if (task.track === null && task.closeAdvice === null && task.design === null && unanswered === 0 && !holdoutChip) return null;
  const reported = task.exploration?.filter((entry) => entry.recommendation !== null).length ?? 0;
  const total = task.exploration?.length ?? 0;
  return (
    <div className="flex flex-wrap items-center gap-1 text-[10px]">
      {task.track === null ? null : (
        <span className="rounded border border-border px-1.5 py-0.5" title={TRACK_NOTE[task.track]}>{TRACK_LABEL[task.track]}</span>
      )}
      {task.track !== "explore" || total === 0 ? null : (
        <span className="rounded border border-border px-1.5 py-0.5 text-muted-foreground">
          {reported === total ? (total === 1 ? "Reported" : `${total} reported, compare`) : `${reported} of ${total} reported`}
        </span>
      )}
      <DesignChip task={task} />
      <HoldoutChip task={task} />
      {unanswered === 0 ? null : (
        <span className="rounded border border-amber-500/50 px-1.5 py-0.5 text-amber-600 dark:text-amber-400">{unanswered === 1 ? "A question for you" : `${unanswered} questions for you`}</span>
      )}
      {task.closeAdvice === null ? null : (
        <span className="rounded border border-amber-500/50 px-1.5 py-0.5 text-amber-600 dark:text-amber-400">Close advised</span>
      )}
    </div>
  );
}

/** The latest exploration round, one column per candidate, so the person can compare them and pick. */
function ExplorationCompare({ task }: { task: BoardTask }) {
  const navigate = useBbNavigate();
  const round = task.exploration;
  if (round === null || round.length === 0) return null;
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">
        {round.length === 1 ? "Exploration" : `Exploration: ${round.length} candidates side by side`}
      </div>
      <div className={cn("grid gap-2", round.length === 1 ? "grid-cols-1" : round.length === 2 ? "sm:grid-cols-2" : "sm:grid-cols-3")}>
        {round.map((entry) => (
          <div key={entry.threadId} className="space-y-1.5 rounded-md border border-border p-2 text-xs">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-medium">{round.length === 1 ? "Explorer" : `Candidate ${entry.candidate}`}</span>
              <button type="button" className="text-muted-foreground underline-offset-2 hover:underline" onClick={() => navigate.toThread(entry.threadId, { split: true })}>
                Open thread
              </button>
            </div>
            {entry.approach === null ? null : <div className="text-muted-foreground">{entry.approach}</div>}
            {entry.recommendation === null ? (
              <div className="text-muted-foreground">Exploring, {entry.timeboxMinutes}-minute time box</div>
            ) : (
              <>
                <div className="font-medium">Recommends {entry.recommendation}</div>
                {entry.summary === null ? null : <div className="whitespace-pre-wrap">{entry.summary.replace(/^Recommendation:[^\n]*\n?/i, "").trim()}</div>}
                {entry.learned === null ? null : (
                  <div>
                    <div className="text-muted-foreground">What was learned</div>
                    <div className="whitespace-pre-wrap">{entry.learned}</div>
                  </div>
                )}
              </>
            )}
          </div>
        ))}
      </div>
      {round.every((entry) => entry.recommendation !== null) ? (
        <p className="text-xs text-muted-foreground">
          Pick how to continue below, or tell the Lead. The full reports are in the task's comments.
        </p>
      ) : null}
    </div>
  );
}

function TrackPicker({ task }: { task: BoardTask }) {
  const rpc = useRpc<typeof rpcContract>();
  const [pending, setPending] = useState<Track | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pick = async (track: Track) => {
    setPending(track);
    setError(null);
    try {
      await rpc.call("task_set_track", { taskKey: task.key, track });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(null);
    }
  };
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">Track</div>
      <div className="flex flex-wrap gap-1">
        {TRACKS.map((track) => (
          <Button key={track} size="sm" variant="outline" aria-pressed={task.track === track} disabled={task.track === track || pending !== null} onClick={() => void pick(track)}>
            {pending === track ? "Saving…" : TRACK_LABEL[track]}
          </Button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{task.track === null ? "No track yet: the Lead picks one when it takes the task." : TRACK_NOTE[task.track]}</p>
      {task.closeAdvice === null ? null : (
        <Alert>
          The {task.closeAdvice.role === "plan" ? "Planner" : "Explorer"} recommends closing this task (comment {task.closeAdvice.commentId}). Only you can close it: move it to Done if you agree.
        </Alert>
      )}
      {error === null ? null : <Alert>{error}</Alert>}
    </div>
  );
}

function PrChips({ pr }: { pr: PrSummary }) {
  const navigate = useBbNavigate();
  const state = pr.state === "merged" ? "merged" : pr.state === "closed" ? "closed" : pr.isDraft ? "draft" : "ready";
  return (
    <div className="flex flex-wrap items-center gap-1 text-[10px]">
      <span
        role="link"
        tabIndex={0}
        onClick={(event) => {
          event.stopPropagation();
          navigate.openUrl(pr.url);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.stopPropagation();
            navigate.openUrl(pr.url);
          }
        }}
        className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 font-medium hover:bg-state-hover"
        title={pr.url}
      >
        <Icon name="GitPullRequest" fallback="Link" className="size-3" />#{pr.number}
        <span className="text-muted-foreground">{state}</span>
      </span>
      {latestChecks(pr).map((check) => (
        <span key={check.role} className="inline-flex items-center gap-0.5 rounded border border-border px-1.5 py-0.5" title={`${check.label}: ${check.verdict}`}>
          {check.role === "shadow" ? "Shadow" : check.label === "Security" ? "Sec" : check.label.replace("Reviewer ", "R")}
          <span className={VERDICT_STYLE[check.verdict].className}>{VERDICT_STYLE[check.verdict].mark}</span>
        </span>
      ))}
      {pr.scan === null ? null : (
        <span
          className={cn(
            "rounded border border-border px-1.5 py-0.5",
            pr.scan === "failed" ? "text-destructive" : pr.scan === "running" ? "text-muted-foreground" : "",
          )}
          title={`Rafter scan ${pr.scan}${pr.scanOlderSha === null ? "" : ` at ${pr.scanOlderSha}, not the latest commit`}`}
        >
          Rafter {pr.scan === "running" ? "…" : pr.scan === "failed" ? "✗" : "✓"}{pr.scanOlderSha === null ? "" : ` ${pr.scanOlderSha}`}
        </span>
      )}
      {pr.risk == null ? null : (
        <span
          className={cn("rounded border border-border px-1.5 py-0.5", pr.risk === "high" ? "text-destructive" : pr.risk === "medium" ? "text-amber-600 dark:text-amber-400" : "")}
          title={`Merge risk: ${RISK_WORDS[pr.risk]}. The full summary is on the PR and the merge card.`}
        >
          Risk {RISK_WORDS[pr.risk]}
        </span>
      )}
    </div>
  );
}

// ---------- Data ----------

function useFactories() {
  const rpc = useRpc<typeof rpcContract>();
  const [factories, setFactories] = useState<FactorySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refetch = useCallback(() => {
    rpc.call("factories_list").then(
      (result) => {
        setFactories(result.factories);
        setError(null);
      },
      (cause) => setError(errorText(cause)),
    );
  }, [rpc]);
  useEffect(refetch, [refetch]);
  useRealtime("board-changed", refetch);
  return { factories, error, refetch };
}

type BoardData = { agents: Agent[]; tasks: BoardTask[]; factory: FactorySummary; liveThreads: LiveThread[]; liveThreadsError?: boolean };

function useBoard(prefix: string) {
  const rpc = useRpc<typeof rpcContract>();
  const [board, setBoard] = useState<BoardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const refetch = useCallback(() => {
    rpc.call("factory_board", { prefix }).then(
      (result) => {
        setBoard(result);
        setError(null);
        setReadError(null);
      },
      (cause) => {
        const message = errorText(cause);
        setError(message);
        setReadError(message);
      },
    );
  }, [rpc, prefix]);
  // Clear the board only when switching factories; a new rpc client must not blank the page.
  useEffect(() => {
    setBoard(null);
    setReadError(null);
  }, [prefix]);
  useEffect(() => {
    refetch();
  }, [refetch]);
  useRealtime("board-changed", (payload) => {
    const changed = (payload as { prefix?: string } | null)?.prefix;
    if (changed === undefined || changed === prefix) refetch();
  });
  return { board, setBoard, error, setError, readError, refetch };
}

function useDoctor(prefix: string) {
  const rpc = useRpc<typeof rpcContract>();
  const [doctor, setDoctor] = useState<FactoryDoctorReport | null>(null);
  const refetchDoctor = useCallback(() => {
    rpc.call("factory_doctor", { prefix }).then(
      (result) => setDoctor(result),
      () => undefined,
    );
  }, [rpc, prefix]);
  useEffect(() => {
    setDoctor(null);
  }, [prefix]);
  useEffect(() => {
    refetchDoctor();
  }, [refetchDoctor]);
  useRealtime("board-changed", (payload) => {
    const changed = (payload as { prefix?: string } | null)?.prefix;
    if (changed === undefined || changed === prefix) refetchDoctor();
  });
  return { doctor, setDoctor, refetchDoctor };
}

// ---------- Page ----------

function FactoryPage({ subPath }: { subPath: string }) {
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof rpcContract>();
  const { factories: all, error, refetch } = useFactories();
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [deleting, setDeleting] = useState<FactorySummary | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const factories = useMemo(() => all?.filter((factory) => factory.archivedAt === null) ?? null, [all]);
  const archived = useMemo(() => all?.filter((factory) => factory.archivedAt !== null) ?? [], [all]);
  const parsedRoute = useMemo(() => parseFactorySubPath(subPath), [subPath]);
  const selected = parsedRoute.kind === "board" ? parsedRoute.prefix : (parsedRoute.scope.kind === "project" ? parsedRoute.scope.prefix : "");
  const first = factories?.[0]?.prefix ?? null;
  const known = parsedRoute.kind === "board" && (factories?.some((factory) => factory.prefix === selected) ?? false);

  const setArchived = (factory: FactorySummary, archive: boolean) => {
    setActionError(null);
    rpc.call(archive ? "factory_archive" : "factory_restore", { prefix: factory.prefix }).then(
      () => {
        refetch();
        if (!archive) {
          setShowArchived(false);
          navigate.toPluginPanel(PANEL_PATH, { subPath: factory.prefix });
        }
      },
      (cause) => setActionError(errorText(cause)),
    );
  };
  const dialogs = (
    <>
      <ArchivedDialog
        open={showArchived}
        factories={archived}
        onClose={() => setShowArchived(false)}
        onRestore={(factory) => setArchived(factory, false)}
        onDelete={(factory) => {
          setShowArchived(false);
          setDeleting(factory);
        }}
      />
      <DeleteFactoryDialog factory={deleting} onClose={() => setDeleting(null)} onDeleted={refetch} />
    </>
  );
  const archivedButton =
    archived.length === 0 ? null : (
      <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setShowArchived(true)}>
        <Icon name="Archive" fallback="Folder" className="size-4" />
        Archived ({archived.length})
      </Button>
    );

  useEffect(() => {
    if (parsedRoute.kind === "board" && first !== null && !known) navigate.toPluginPanel(PANEL_PATH, { subPath: first, replace: true });
  }, [parsedRoute.kind, first, known, navigate]);

  if (error !== null && factories === null) {
    return (
      <Frame>
        <Alert>{error}</Alert>
      </Frame>
    );
  }
  if (factories === null) {
    return (
      <Frame>
        <EmptyState>Loading factories…</EmptyState>
      </Frame>
    );
  }
  const currentScopeKey = parsedRoute.kind === "settings"
    ? (parsedRoute.scope.kind === "defaults" ? "defaults" : `project:${parsedRoute.scope.prefix}`)
    : "";
  if (parsedRoute.kind === "settings" && !creating) {
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto">
        <SettingsPage
          key={currentScopeKey}
          scope={parsedRoute.scope}
          section={parsedRoute.section}
          onSelectScope={(nextScope) =>
            navigate.toPluginPanel(PANEL_PATH, {
              subPath: buildSettingsSubPath(nextScope, parsedRoute.section),
            })
          }
          onSelectSection={(nextSection) =>
            navigate.toPluginPanel(PANEL_PATH, {
              subPath: buildSettingsSubPath(parsedRoute.scope, nextSection),
            })
          }
          onBackToBoard={(prefix) => navigate.toPluginPanel(PANEL_PATH, { subPath: prefix })}
          onNewFactory={() => setCreating(true)}
        />
        {dialogs}
      </div>
    );
  }
  if (factories.length === 0 || creating) {
    return (
      <Frame>
        <CreateFactory
          onCreated={(prefix) => {
            setCreating(false);
            navigate.toPluginPanel(PANEL_PATH, { subPath: prefix });
          }}
          onCancel={factories.length === 0 ? null : () => setCreating(false)}
        />
        {factories.length === 0 ? archivedButton : null}
        {actionError === null ? null : <Alert>{actionError}</Alert>}
        {dialogs}
      </Frame>
    );
  }
  return (
    <div className="@container flex h-full min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-4 py-2 md:px-5">
        {factories.map((factory) => (
          <ContextMenu key={factory.prefix}>
            <ContextMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={factory.prefix === selected}
                onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: factory.prefix })}
              >
                {factory.name}
                <span className="font-mono text-[10px] text-muted-foreground">{factory.prefix}</span>
              </Button>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem onSelect={() => setArchived(factory, true)}>
                <Icon name="Archive" fallback="Folder" />
                Archive factory
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => setDeleting(factory)}
              >
                <Icon name="Trash2" fallback="X" />
                Delete factory…
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        ))}
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setCreating(true)}>
          <Icon name="Plus" className="size-4" />
          New factory
        </Button>
        <span className="ml-auto" />
        {archivedButton}
      </div>
      {actionError === null ? null : (
        <div className="px-4 pt-2 md:px-5">
          <Alert>{actionError}</Alert>
        </div>
      )}
      {known ? <FactoryView key={selected} prefix={selected} showFactory={factories.length > 1} /> : null}
      {dialogs}
    </div>
  );
}

function ArchivedDialog({
  open,
  factories,
  onClose,
  onRestore,
  onDelete,
}: {
  open: boolean;
  factories: FactorySummary[];
  onClose: () => void;
  onRestore: (factory: FactorySummary) => void;
  onDelete: (factory: FactorySummary) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Archived factories</DialogTitle>
          <DialogDescription>
            Archived factories keep their tasks and agents but take no new work and get no automatic PR reviews.
          </DialogDescription>
        </DialogHeader>
        {factories.length === 0 ? (
          <EmptyState>No archived factories.</EmptyState>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {factories.map((factory) => (
              <li key={factory.prefix} className="flex items-center gap-2 px-3 py-2 text-sm">
                <span className="font-medium">{factory.name}</span>
                <span className="font-mono text-[10px] text-muted-foreground">{factory.prefix}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {factory.archivedAt === null ? "" : `archived ${new Date(factory.archivedAt).toLocaleDateString()}`}
                </span>
                <span className="ml-auto flex shrink-0 gap-1">
                  <Button size="sm" variant="outline" onClick={() => onRestore(factory)}>
                    Restore
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive hover:text-destructive"
                    onClick={() => onDelete(factory)}
                  >
                    Delete…
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function DeleteFactoryDialog({
  factory,
  onClose,
  onDeleted,
}: {
  factory: FactorySummary | null;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [deleteTasks, setDeleteTasks] = useState(true);
  const [archiveThreads, setArchiveThreads] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prefix = factory?.prefix ?? null;

  useEffect(() => {
    setDeleteTasks(true);
    setArchiveThreads(false);
    setError(null);
  }, [prefix]);

  const remove = async () => {
    if (factory === null) return;
    setPending(true);
    setError(null);
    try {
      await rpc.call("factory_delete", { prefix: factory.prefix, deleteTasks, archiveThreads });
      onDeleted();
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={factory !== null} onOpenChange={(open) => (open || pending ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        {factory === null ? null : (
          <>
            <DialogHeader>
              <DialogTitle>Delete {factory.name}?</DialogTitle>
              <DialogDescription>
                This removes the factory {factory.prefix} for good; it can't be restored. To keep it for later, archive
                it instead. The bb project {factory.bbProjectName} and its files are not touched.
              </DialogDescription>
            </DialogHeader>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={deleteTasks} onCheckedChange={(value) => setDeleteTasks(value === true)} />
              <span>
                Also delete its task board
                <span className="block text-xs text-muted-foreground">
                  The {factory.prefix} tracker in Tasks, with every task and comment.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={archiveThreads} onCheckedChange={(value) => setArchiveThreads(value === true)} />
              <span>
                Also archive its agent threads
                <span className="block text-xs text-muted-foreground">The Lead and specialists still in the sidebar.</span>
              </span>
            </label>
            {error === null ? null : <Alert>{error}</Alert>}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={onClose} disabled={pending}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={() => void remove()} disabled={pending}>
                {pending ? "Deleting…" : `Delete ${factory.prefix}`}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function FactoryView({ prefix, showFactory }: { prefix: string; showFactory: boolean }) {
  const rpc = useRpc<typeof rpcContract>();
  const { board, setBoard, error, setError, readError, refetch } = useBoard(prefix);
  const { doctor, setDoctor, refetchDoctor } = useDoctor(prefix);
  const live = useLiveAgents(board?.agents ?? EMPTY_AGENTS, board?.liveThreads ?? EMPTY_LIVE_THREADS);
  const navigate = useBbNavigate();
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [openMetricKey, setOpenMetricKey] = useState<MetricKey | null>(null);
  const metricTriggerRefs = useRef<Partial<Record<MetricKey, HTMLButtonElement | null>>>({});
  const [showAlignment, setShowAlignment] = useState(false);
  const [showRuns, setShowRuns] = useState(false);
  const [showHealth, setShowHealth] = useState(false);

  const metricViews = useMemo(
    () =>
      board === null
        ? []
        : buildMetricViews({
            factory: board.factory,
            tasks: board.tasks,
            live,
            doctor,
            liveThreadsError: board.liveThreadsError === true,
            getAgentState: agentState,
          }),
    [board, live, doctor],
  );
  const openMetric = metricViews.find((view) => view.key === openMetricKey) ?? null;

  const workingIdsKey = useMemo(
    () =>
      live
        .filter((entry) => agentState(entry.thread).tone === "working")
        .map((entry) => entry.agent.threadId)
        .sort()
        .join(","),
    [live],
  );
  const waitingRefreshKey = useMemo(
    () =>
      live
        .filter((entry) => agentState(entry.thread).tone === "attention")
        .map((entry) => `${entry.agent.threadId}:${entry.thread.latestAttentionAt}`)
        .sort()
        .join(","),
    [live],
  );
  const lastWorkingRefetchRef = useRef<string | null>(null);

  useEffect(() => {
    if (openMetricKey !== "working") {
      lastWorkingRefetchRef.current = null;
      return;
    }
    if (lastWorkingRefetchRef.current === workingIdsKey) return;
    lastWorkingRefetchRef.current = workingIdsKey;
    refetch();
  }, [openMetricKey, workingIdsKey, refetch]);

  useEffect(() => {
    if (openMetricKey !== "attention") return;
    refetch();
    refetchDoctor();
  }, [openMetricKey, waitingRefreshKey, refetch, refetchDoctor]);

  const move = useCallback(
    (taskId: string, column: Column) => {
      setBoard((current) =>
        current === null
          ? current
          : { ...current, tasks: current.tasks.map((task) => (task.id === taskId ? { ...task, column } : task)) },
      );
      rpc.call("task_move", { prefix, taskId, column }).then(refetch, (cause) => {
        setError(errorText(cause));
        refetch();
      });
    },
    [rpc, prefix, refetch, setBoard, setError],
  );

  if (board === null) {
    return <Frame>{error === null ? <EmptyState>Loading the board…</EmptyState> : <Alert>{error}</Alert>}</Frame>;
  }
  const openTask = board.tasks.find((task) => task.id === openTaskId) ?? null;
  const refreshAll = () => {
    refetch();
    refetchDoctor();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
      <div className="shrink-0 space-y-3 px-4 pt-4 md:px-5">
        <AgentsStrip factory={board.factory} doctor={doctor} live={live} liveError={board.liveThreadsError === true} onStarted={refreshAll} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Metrics
            items={metricViews}
            openMetric={openMetricKey}
            onOpenMetric={setOpenMetricKey}
            registerTrigger={(key, element) => {
              metricTriggerRefs.current[key] = element;
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setShowHealth(true)}>
              Health
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setShowRuns(true)}>
              Runs
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: `${prefix}/settings` })}
            >
              <Icon name="Settings" className="mr-1 size-3.5" />
              Settings
            </Button>
            {doctor === null ? null : (
              <AlignmentBar doctor={doctor} onOpen={() => setShowAlignment(true)} />
            )}
          </div>
        </div>
        {error === null ? null : <Alert>{error}</Alert>}
        <QuietNotice prefix={prefix} />
        <NightlyNotice prefix={prefix} />
      </div>
      <Board
        prefix={prefix}
        tasks={board.tasks}
        live={live}
        onMove={move}
        onOpen={setOpenTaskId}
        onCreated={refreshAll}
      />
      <MetricDialog
        metric={openMetric}
        showFactory={showFactory}
        liveThreadsError={board.liveThreadsError === true}
        boardError={readError}
        onOpenTask={setOpenTaskId}
        onClose={() => setOpenMetricKey(null)}
        getTriggerElement={(key) => metricTriggerRefs.current[key] ?? null}
      />
      <TaskDialog
        task={openTask}
        hasLead={board.factory.leadThreadId !== null}
        tracksEnabled={board.factory.tracksEnabled}
        holdoutsEnabled={board.factory.holdoutsEnabled}
        live={live.filter((entry) => openTask !== null && entry.agent.taskKey === openTask.key)}
        onMove={move}
        onClose={() => setOpenTaskId(null)}
      />
      <RunsDialog open={showRuns} prefix={prefix} onClose={() => setShowRuns(false)} />
      <HealthDialog open={showHealth} prefix={prefix} onClose={() => setShowHealth(false)} />
      <AlignmentDialog
        open={showAlignment}
        doctor={doctor}
        hasLead={board.factory.leadThreadId !== null}
        onClose={() => setShowAlignment(false)}
        onUpdated={(nextDoctor) => {
          setDoctor(nextDoctor);
          refetch();
        }}
      />
    </div>
  );
}
const EMPTY_AGENTS: Agent[] = [];
const EMPTY_LIVE_THREADS: LiveThread[] = [];

// ---------- Quiet agents ----------

const QUIET_REFRESH_MS = 10 * 60 * 1000;
const QUIET_TITLES = { silent: "No sign of life", waiting: "Waiting for your answer" } as const;

/** Agents that have gone silent, and agents waiting for the person. Silence sends no event, so this also looks on a timer. */
function QuietNotice({ prefix }: { prefix: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const region = useRef<HTMLDivElement>(null);
  const latest = useRef(0);
  const [agents, setAgents] = useState<QuietAgent[]>([]);
  const show = useCallback((call: Promise<QuietAgent[]>) => {
    const request = ++latest.current;
    call.then((next) => { if (request === latest.current) setAgents(next); }, () => {});
  }, []);
  const refresh = useCallback(() => show(rpc.call("factory_quiet_agents", { prefix })), [rpc, prefix, show]);
  useEffect(() => {
    setAgents([]);
    refresh();
    const whenVisible = () => { if (document.visibilityState === "visible") refresh(); };
    const timer = setInterval(whenVisible, QUIET_REFRESH_MS);
    document.addEventListener("visibilitychange", whenVisible);
    return () => {
      latest.current += 1;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", whenVisible);
    };
  }, [refresh]);
  useRealtime("board-changed", (payload) => {
    const changed = (payload as { prefix?: string } | null)?.prefix;
    if (changed === undefined || changed === prefix) refresh();
  });
  const groups = (["silent", "waiting"] as const)
    .map((state) => ({ state, members: agents.filter((agent) => agent.state === state) }))
    .filter((group) => group.members.length > 0);
  // Announced without the durations, or every refresh would read the whole notice out again.
  const announcement = groups
    .map(({ state, members }) => `${QUIET_TITLES[state]}: ${members.map((agent) => (agent.taskKey === null ? agent.role : `${agent.taskKey} ${agent.role}`)).join(", ")}`)
    .join(". ");
  return (
    <div ref={region} tabIndex={-1} className="outline-none">
      <div role="status" className="sr-only">{announcement}</div>
      {groups.length === 0 ? null : (
        <div className="flex items-start justify-between gap-3 rounded-md border border-border bg-muted/20 p-3 text-xs">
          <div className="min-w-0 space-y-2">
            {groups.map(({ state, members }) => (
              <div key={state} className="space-y-1">
                <div className={state === "silent" ? "font-medium text-amber-600 dark:text-amber-400" : "font-medium"}>{QUIET_TITLES[state]}</div>
                {members.map((agent) => (
                  <button
                    key={quietKey(agent)}
                    type="button"
                    className="block max-w-full text-left text-muted-foreground underline-offset-2 [overflow-wrap:anywhere] hover:underline"
                    onClick={() => navigate.toThread(agent.threadId, { split: true })}
                  >
                    {describeQuietAgent(agent, Date.now())}
                  </button>
                ))}
              </div>
            ))}
          </div>
          <Button
            size="sm"
            variant="secondary"
            aria-label="Dismiss quiet agents"
            onClick={() => {
              setAgents([]);
              // The button is about to go; without this, keyboard focus would fall back to the top of the page.
              region.current?.focus();
              show(rpc.call("factory_quiet_agents_dismiss", { prefix, keys: agents.map(quietKey) }));
            }}
          >
            Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}

// ---------- Nightly check ----------

function NightlyNotice({ prefix }: { prefix: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const [report, setReport] = useState<NightlyReport | null>(null);
  useEffect(() => {
    let cancelled = false;
    setReport(null);
    rpc.call("factory_nightly", { prefix }).then(
      (next) => { if (!cancelled) setReport(next); },
      () => {},
    );
    return () => { cancelled = true; };
  }, [rpc, prefix]);
  if (report === null || report.dismissed) return null;
  const lines = [
    report.error === null ? null : `Failed: ${report.error}`,
    report.movedToDone.length === 0 ? null : `Moved to Done: ${report.movedToDone.join(", ")}`,
    report.stalled.length === 0 ? null : `Stalled, no active worker: ${report.stalled.map((task) => `${task.taskKey} (${task.title})`).join(", ")}`,
    report.readyPlans.length === 0 ? null : `READY plans waiting for a Builder: ${report.readyPlans.map((task) => `${task.taskKey} (${task.title})`).join(", ")}`,
    report.clearedBlockers.length === 0 ? null : `Blocker cleared, waiting for your go: ${report.clearedBlockers.map(describeClearedBlocker).join("; ")}`,
    report.silentAgents.length === 0 ? null : `Gone silent: ${report.silentAgents.map((agent) => describeQuietAgent(agent, report.at)).join("; ")}`,
  ].filter((line) => line !== null);
  if (lines.length === 0) return null;
  return (
    <div className="flex items-start justify-between gap-3 rounded-md border border-border bg-muted/20 p-3 text-xs">
      <div className="min-w-0 space-y-1">
        <div className="font-medium">Nightly check · {new Date(report.at).toLocaleString()}</div>
        {lines.map((line) => <div key={line} className="text-muted-foreground">{line}</div>)}
      </div>
      <Button
        size="sm"
        variant="secondary"
        onClick={() => {
          setReport({ ...report, dismissed: true });
          void rpc.call("factory_nightly_dismiss", { prefix });
        }}
      >
        Dismiss
      </Button>
    </div>
  );
}

// ---------- Health ----------

function HealthDialog({ open, prefix, onClose }: { open: boolean; prefix: string; onClose: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [health, setHealth] = useState<FactoryHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Days as YYYY-MM-DD, or "" for no limit: PRs opened from `since`, and before `before`.
  const [since, setSince] = useState("");
  const [before, setBefore] = useState("");
  const emptyWindow = since !== "" && before !== "" && since >= before;
  useEffect(() => {
    if (!open || emptyWindow) return;
    let cancelled = false;
    setError(null);
    rpc.call("factory_health", { prefix, since: since === "" ? null : since, before: before === "" ? null : before }).then(
      (next) => { if (!cancelled) setHealth(next); },
      (cause) => { if (!cancelled) setError(errorText(cause)); },
    );
    return () => { cancelled = true; };
  }, [rpc, open, prefix, since, before, emptyWindow]);
  const windowed = since !== "" || before !== "";
  const rows: { label: string; value: string; sample: string; note: string }[] =
    health === null
      ? []
      : [
          {
            label: "Review rounds per merged PR",
            value: health.roundsPerMergedPr.median === null ? "—" : String(health.roundsPerMergedPr.median),
            sample: `${health.roundsPerMergedPr.sample} PRs`,
            note: "Commits that reviewers gave a verdict on. One means it passed first time.",
          },
          {
            label: "PRs with changes requested",
            value: health.changesRequested.sample === 0 ? "—" : `${Math.round((health.changesRequested.prs / health.changesRequested.sample) * 100)}%`,
            sample: `${health.changesRequested.sample} PRs`,
            note: "How often review found something to fix.",
          },
          {
            label: "Time from open to ready",
            value: health.timeToReadyMs.median === null ? "—" : minutes(health.timeToReadyMs.median),
            sample: `${health.timeToReadyMs.sample} PRs`,
            note: "Older PRs use their last approval on the head as an estimate.",
          },
          {
            label: "Tokens per merged task",
            value: health.tokensPerMergedTask.median === null ? "—" : TOKENS.format(health.tokensPerMergedTask.median),
            sample: `${health.tokensPerMergedTask.sample} tasks`,
            note: "Excludes cached input. Tasks from before the run ledger may read low.",
          },
          {
            label: "PRs closed without merging",
            value: String(health.closedUnmerged),
            sample: `${health.prs} PRs`,
            note: "Work started and then abandoned.",
          },
          ...(health.holdouts === null ? [] : [{
            label: "Holdout scenarios passed on QA's first run",
            value: holdoutPassRate(health.holdouts) === null ? "—" : `${holdoutPassRate(health.holdouts)}%`,
            sample: `${health.holdouts.passed + health.holdouts.failed} scenarios, ${health.holdouts.tasks} task${health.holdouts.tasks === 1 ? "" : "s"}`,
            note: `Checks the Builder never saw, so they measure the work better than its own tests.${health.holdouts.invalid === 0 ? "" : ` ${health.holdouts.invalid} marked invalid aren't counted.`} Runs that started in the window.`,
          }]),
          {
            label: "PRs with a merge-risk summary",
            value: String(health.risk.rated),
            sample: `${health.risk.low} low, ${health.risk.medium} medium, ${health.risk.high} high`,
            note: `${health.risk.reviewed} judged by the Risk reviewer${health.risk.unfinished === 0 ? "" : `, ${health.risk.unfinished} where it didn't finish in time`}. Informational for now: compare it with reverts before it decides anything. Summaries settled in the window.`,
          },
          ...(health.outcomes === null ? [] : [{
            label: "Merged PRs with a problem after merge",
            value: (() => {
              const all = Object.values(health.outcomes.byRisk);
              const merged = all.reduce((total, entry) => total + entry.merged, 0);
              return merged === 0 ? "—" : `${all.reduce((total, entry) => total + entry.withOutcome, 0)} of ${merged}`;
            })(),
            sample: (["low", "medium", "high", "unrated"] as const).filter((level) => health.outcomes!.byRisk[level].merged > 0).map((level) => `${level} ${health.outcomes!.byRisk[level].withOutcome}/${health.outcomes!.byRisk[level].merged}`).join(", ") || "no merged PRs",
            note: `A revert, CI failing on the base branch at the merge commit, or a problem you recorded, within 14 days of merging, by the PR's merge risk. This is how to check the risk rating: High should fail more often than Low.${health.outcomes.watching === 0 ? "" : ` ${health.outcomes.watching} PR${health.outcomes.watching === 1 ? " is" : "s are"} still inside their 14 days.`} PRs merged in the window.`,
          }]),
          {
            label: "Builder stop reports",
            value: String(health.stopReports.reports),
            sample: `${health.stopReports.tasks} task${health.stopReports.tasks === 1 ? "" : "s"}, ${health.stopReports.mergedSince} merged since`,
            note: "A Builder that couldn't meet a rule or a check honestly, and said so instead of working around it. Not a failure. Reports filed in the window.",
          },
        ];
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Health</DialogTitle>
          <DialogDescription>
            How much rework PRs take and what merged tasks cost. Numbers are medians, so check the sample size: with few PRs, one can move a number a lot.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block space-y-1 text-xs">
            <span className="font-medium">PRs opened from</span>
            <Input type="date" value={since} max={before === "" ? undefined : before} onChange={(event) => setSince(event.target.value)} aria-label="PRs opened from" />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium">and before</span>
            <Input type="date" value={before} min={since === "" ? undefined : since} onChange={(event) => setBefore(event.target.value)} aria-label="PRs opened before" />
          </label>
          {windowed ? (
            <Button size="sm" variant="ghost" onClick={() => { setSince(""); setBefore(""); }}>All PRs</Button>
          ) : null}
        </div>
        <div className="text-xs text-muted-foreground">
          {windowed
            ? "Counts PRs by the day they were opened, from midnight on the machine bb runs on. To compare before and after a change, set the day of the change as the start, then as the end."
            : "All PRs. Pick days to compare before and after a change, such as turning on the evidence contract."}
        </div>
        {emptyWindow ? <Alert>The start day must come before the end day, or no PR could be in the window.</Alert> : null}
        {error === null || emptyWindow ? null : <Alert>{error}</Alert>}
        {emptyWindow ? null : health === null ? (
          error === null ? <EmptyState>Loading health…</EmptyState> : null
        ) : health.prs === 0 ? (
          <EmptyState>{windowed ? "No pull requests were opened in this window." : "No pull requests yet. Numbers appear as the factory reviews PRs."}</EmptyState>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {rows.map((row) => (
              <li key={row.label} className="flex items-baseline justify-between gap-4 py-2">
                <div className="min-w-0">
                  <div className="font-medium">{row.label}</div>
                  <div className="text-xs text-muted-foreground">{row.note}</div>
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  <div className="font-semibold">{row.value}</div>
                  <div className="text-xs text-muted-foreground">{row.sample}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {!emptyWindow && health !== null && health.undated > 0 ? (
          <div className="text-xs text-muted-foreground">Left out: {health.undated} PR{health.undated === 1 ? "" : "s"} with no open date, which can't be placed in the window.</div>
        ) : null}
        {!emptyWindow && health?.tokenProfile != null ? <TokenProfileView profile={health.tokenProfile} windowed={windowed} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/** Where a factory's tokens go, from the run ledger: by role, by what became of the task, in failed turns, and the Lead's growth. */
function TokenProfileView({ profile, windowed }: { profile: TokenProfile; windowed: boolean }) {
  const share = sharePercent;
  const bar = (part: number, whole: number) => (
    <div className="mt-1 h-1.5 w-full rounded bg-muted" aria-hidden>
      <div className="h-1.5 rounded bg-primary" style={{ width: shareBarWidth(part, whole) }} />
    </div>
  );
  return (
    <section className="space-y-3 border-t border-border pt-3">
      <div>
        <div className="text-sm font-medium">Where tokens go</div>
        <div className="text-xs text-muted-foreground">
          {profile.turns} turn{profile.turns === 1 ? "" : "s"}{windowed ? " started in this window" : ""}
          {profile.unmeasured === 0 ? "" : `, ${profile.unmeasured} without token counts`}. Excluding cached: {TOKENS.format(profile.fresh)}. Cached: {TOKENS.format(profile.cached)}.
        </div>
      </div>
      {profile.turns === 0 ? null : (
        <>
          <table className="w-full text-xs">
            <thead className="text-muted-foreground">
              <tr><th className="py-1 text-left font-normal">Role</th><th className="text-right font-normal">Excluding cached</th><th className="text-right font-normal">Cached</th><th className="text-right font-normal">Cached per turn</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {profile.byRole.map((role) => (
                <tr key={role.role} className="align-top">
                  <td className="py-1.5 pr-2">
                    <div className="font-medium">{role.label}</div>
                    <div className="text-muted-foreground">{role.turns} turn{role.turns === 1 ? "" : "s"}{role.failed === 0 ? "" : `, ${role.failed} failed`}{role.interrupted === 0 ? "" : `, ${role.interrupted} interrupted`}</div>
                    {bar(role.fresh + role.cached, profile.fresh + profile.cached)}
                  </td>
                  <td className="text-right tabular-nums">{TOKENS.format(role.fresh)} <span className="text-muted-foreground">{share(role.fresh, profile.fresh)}</span></td>
                  <td className="text-right tabular-nums">{TOKENS.format(role.cached)} <span className="text-muted-foreground">{share(role.cached, profile.cached)}</span></td>
                  <td className="text-right tabular-nums">{role.cachedPerTurn === null ? "—" : TOKENS.format(role.cachedPerTurn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="divide-y divide-border text-xs">
            {profile.byOutcome.map((entry) => (
              <li key={entry.outcome} className="flex items-baseline justify-between gap-4 py-1.5">
                <div className="min-w-0">
                  <div className="font-medium">{TOKEN_OUTCOME_LABELS[entry.outcome].label}{entry.outcome === "no-task" ? "" : ` (${entry.tasks} task${entry.tasks === 1 ? "" : "s"})`}</div>
                  <div className="text-muted-foreground">{TOKEN_OUTCOME_LABELS[entry.outcome].note}</div>
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  {share(entry.fresh, profile.fresh)} excluding cached, {share(entry.cached, profile.cached)} cached
                </div>
              </li>
            ))}
          </ul>
          <div className="space-y-1 text-xs text-muted-foreground">
            <div>Failed or interrupted turns: {profile.failedTurns.turns}, with {share(profile.failedTurns.fresh, profile.fresh)} of tokens excluding cached and {share(profile.failedTurns.cached, profile.cached)} of cached.</div>
            {profile.leadGrowth === null ? null : (
              <div>
                The Lead's cached tokens per turn: {TOKENS.format(profile.leadGrowth.firstQuarter)} in the first quarter of a Lead thread's turns, {TOKENS.format(profile.leadGrowth.lastQuarter)} in the last
                ({profile.leadGrowth.threads} Lead thread{profile.leadGrowth.threads === 1 ? "" : "s"} with at least 8 turns).
              </div>
            )}
            <div>Cached tokens per turn grow with both the context and the steps in a turn. Providers count cached input differently, so compare roles on the same provider.</div>
          </div>
        </>
      )}
    </section>
  );
}

// ---------- Run ledger ----------

const TOKENS = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const roleName = (role: string) => ROLES[role as keyof typeof ROLES]?.label ?? role;
const minutes = (ms: number) => (ms < 60_000 ? "<1 min" : `${Math.round(ms / 60_000)} min`);

function RunsDialog({ open, prefix, onClose }: { open: boolean; prefix: string; onClose: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [report, setReport] = useState<RunReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    rpc.call("factory_runs", { prefix, taskKey: null }).then(
      (next) => { if (!cancelled) setReport(next); },
      (cause) => { if (!cancelled) setError(errorText(cause)); },
    );
    return () => { cancelled = true; };
  }, [rpc, open, prefix]);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Runs</DialogTitle>
          <DialogDescription>
            Finished agent turns by role and model. New input excludes cached tokens, so it compares across providers.
          </DialogDescription>
        </DialogHeader>
        {error === null ? null : <Alert>{error}</Alert>}
        {report === null ? (
          error === null ? <EmptyState>Loading runs…</EmptyState> : null
        ) : report.groups.length === 0 ? (
          <EmptyState>
            No runs yet. Turns appear as agents finish, and the nightly check fills in older threads. To do that now, run{" "}
            <code className="font-mono">bb factory runs {prefix} --sync</code>.
          </EmptyState>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead className="text-muted-foreground">
                  <tr>
                    <th className="py-1 pr-3 font-medium">Role</th>
                    <th className="py-1 pr-3 font-medium">Model</th>
                    <th className="py-1 pr-3 text-right font-medium">Turns</th>
                    <th className="py-1 pr-3 text-right font-medium">Failed</th>
                    <th className="py-1 pr-3 text-right font-medium">Time</th>
                    <th className="py-1 pr-3 text-right font-medium">New input</th>
                    <th className="py-1 pr-3 text-right font-medium">Cached</th>
                    <th className="py-1 pr-3 text-right font-medium">Output</th>
                    <th className="py-1 text-right font-medium">Verdicts</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {report.groups.map((group) => (
                    <tr key={`${group.role}/${group.providerId}/${group.model}`} className="border-t border-border">
                      <td className="py-1 pr-3">{roleName(group.role)}</td>
                      <td className="py-1 pr-3 font-mono text-[11px]">{group.model ?? group.providerId}</td>
                      <td className="py-1 pr-3 text-right">{group.runs}</td>
                      <td className="py-1 pr-3 text-right">{group.failed}</td>
                      <td className="py-1 pr-3 text-right">{minutes(group.durationMs)}</td>
                      <td className="py-1 pr-3 text-right">{TOKENS.format(group.tokensTotal - group.tokensCached - group.tokensOutput)}</td>
                      <td className="py-1 pr-3 text-right">{TOKENS.format(group.tokensCached)}</td>
                      <td className="py-1 pr-3 text-right">{TOKENS.format(group.tokensOutput)}</td>
                      <td className="py-1 text-right">
                        {group.approvals + group.changes === 0 ? "—" : `${group.approvals} approved, ${group.changes} changes`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="space-y-1">
              <div className="font-medium text-muted-foreground">Latest turns</div>
              <ul className="divide-y divide-border">
                {report.recent.map((run) => (
                  <li key={`${run.threadId}/${run.endSeq}`} className="flex flex-wrap items-baseline gap-x-2 py-1">
                    <span className="font-mono text-[11px]">{run.taskKey ?? "—"}</span>
                    <span>{roleName(run.role)}</span>
                    <span className={cn("capitalize", run.outcome === "completed" ? "text-muted-foreground" : "text-destructive")}>{run.outcome}</span>
                    <span className="text-muted-foreground">{minutes(run.endedAt - run.startedAt)}</span>
                    <span className="ml-auto text-muted-foreground">{new Date(run.endedAt).toLocaleString()}</span>
                    {run.error === null ? null : <span className="w-full truncate text-destructive">{run.error}</span>}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------- Agents ----------

function AgentsStrip({
  factory,
  doctor,
  live,
  liveError = false,
  onStarted,
}: {
  factory: FactorySummary;
  doctor: FactoryDoctorReport | null;
  live: LiveAgent[];
  liveError?: boolean;
  onStarted: () => void;
}) {
  const lead = live.find((entry) => entry.agent.threadId === factory.leadThreadId) ?? null;
  const workers = live
    .filter((entry) => entry.agent.role !== "lead")
    .sort((a, b) => b.thread.latestAttentionAt - a.thread.latestAttentionAt);
  return (
    <section aria-label="Agents" className="flex gap-2 overflow-x-auto pb-1">
      {lead === null ? <StartLead factory={factory} doctor={doctor} onStarted={onStarted} /> : <AgentCard entry={lead} />}
      {workers.map((entry) => (
        <AgentCard key={entry.agent.threadId} entry={entry} />
      ))}
      {workers.length === 0 && liveError ? (
        <div role="alert" className="flex w-64 shrink-0 items-center rounded-lg border border-destructive/50 bg-destructive/10 px-3 text-xs text-destructive">
          Could not load live agent status.
        </div>
      ) : workers.length === 0 && lead !== null ? (
        <div className="flex w-64 shrink-0 items-center rounded-lg border border-dashed border-border px-3 text-xs text-muted-foreground">
          No specialists yet. Ask the Lead for work, or assign a task from the board.
        </div>
      ) : null}
    </section>
  );
}

const AgentCard = memo(function AgentCard({ entry }: { entry: LiveAgent }) {
  const navigate = useBbNavigate();
  const { agent, thread } = entry;
  const state = agentState(thread);
  return (
    <button
      type="button"
      onClick={() => navigate.toThread(agent.threadId, { split: true })}
      className={cn(
        "flex w-56 shrink-0 flex-col gap-1.5 rounded-lg border bg-card px-3 py-2.5 text-left transition-colors hover:bg-state-hover",
        agent.role === "lead" ? "border-primary/40" : "border-border",
        state.tone === "attention" && "border-amber-500/60",
      )}
    >
      <div className="flex items-center gap-2">
        <AgentProviderIcon providerId={agent.providerId} />
        <span className="text-sm font-medium">{ROLES[agent.role].label}</span>
        {agent.taskKey === null ? null : (
          <span className="font-mono text-[11px] text-muted-foreground">{agent.taskKey}</span>
        )}
        <span className="ml-auto">
          <ThreadStatusGlyph indicator={thread.indicator} size="compact" />
        </span>
      </div>
      <div className="truncate text-xs text-muted-foreground">{thread.displayTitle}</div>
      <div className={cn("text-xs font-medium", TONE_TEXT[state.tone])}>{state.label}</div>
    </button>
  );
});

function AgentProviderIcon({ providerId }: { providerId: string }) {
  const { providers } = experimental_useProviders();
  const provider = providers.find((candidate) => candidate.id === providerId);
  return (
    <ProviderIcon
      providerKind="agent"
      provider={provider === undefined ? { id: providerId } : { id: provider.id, logoUrl: provider.logoUrl, icon: provider.icon ?? null, strings: provider.strings ?? null }}
      className="size-4"
      aria-label={provider?.displayName ?? providerId}
    />
  );
}

function StartLead({
  factory,
  doctor,
  onStarted,
}: {
  factory: FactorySummary;
  doctor: FactoryDoctorReport | null;
  onStarted: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [goal, setGoal] = useState("");
  const [projectMode, setProjectMode] = useState<ProjectMode>(factory.projectMode ?? "auto");
  const [modeTouched, setModeTouched] = useState(false);
  const [settingsRev, setSettingsRev] = useState<string | undefined>(undefined);
  const refreshRev = useCallback(async (): Promise<string | undefined> => {
    try {
      const snap = await rpc.call("settings_read", { scope: { kind: "project", prefix: factory.prefix }, includeCatalog: false });
      setSettingsRev(snap.revision);
      return snap.revision;
    } catch {
      return undefined;
    }
  }, [rpc, factory.prefix]);
  useEffect(() => {
    void refreshRev();
  }, [refreshRev]);
  const missingAnySpec =
    doctor !== null &&
    (doctor.files.agentsMd === null ||
      doctor.files.constitution === null ||
      doctor.files.specs === null ||
      doctor.files.roadmap === null);
  const [initSpecs, setInitSpecs] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveMode =
    projectMode === "auto" ? (doctor?.detectedMode ?? "greenfield") : projectMode;

  const start = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      let revisionToUse = settingsRev;
      if (modeTouched && revisionToUse === undefined) {
        revisionToUse = await refreshRev();
        if (revisionToUse === undefined) {
          setError("Couldn\u2019t check current settings before saving the project type. Try again.");
          return;
        }
      }
      const { threadId } = await rpc.call("lead_start", {
        prefix: factory.prefix,
        goal: goal.trim() || null,
        ...(modeTouched ? { projectMode, revision: revisionToUse } : {}),
        initSpecs: initSpecs && (missingAnySpec || doctor === null),
      });
      onStarted();
      navigate.toThread(threadId, { split: true });
    } catch (cause) {
      const msg = errorText(cause);
      if (/Settings changed/i.test(msg)) {
        await refreshRev();
        setError("Settings changed while you were editing. The latest revision is loaded; click Start Lead again to retry.");
      } else {
        setError(msg);
      }
    } finally {
      setPending(false);
    }
  };
  return (
    <form
      onSubmit={start}
      className="flex w-full max-w-2xl shrink-0 flex-col gap-2.5 rounded-lg border border-primary/40 bg-card p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">Start the Lead · Guided Setup</div>
        {doctor === null ? null : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-[11px] font-medium">
            <span
              className={cn(
                "size-1.5 rounded-full",
                effectiveMode === "greenfield" ? "bg-emerald-500" : "bg-sky-500",
              )}
            />
            {effectiveMode === "greenfield"
              ? "Greenfield (New Project)"
              : `Brownfield (${doctor.commitCount} commits)`}
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {effectiveMode === "greenfield"
          ? `Greenfield mode: the Lead will help you lock the project Constitution, PRD, Architecture, and Milestone 1 tasks in ${factory.bbProjectName} before spawning Builders.`
          : `Brownfield mode: the Lead will audit existing docs and board state in ${factory.bbProjectName}, align agents on the Constitution, and report where we are at and the next step.`}
      </p>
      <div className="grid gap-2 sm:grid-cols-[13rem_1fr]">
        <label className="block space-y-1 text-xs">
          <span className="font-medium text-muted-foreground">Project type</span>
          <select
            value={projectMode}
            onChange={(event) => { setProjectMode(event.target.value as ProjectMode); setModeTouched(true); }}
            className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-xs"
            aria-label="Project type"
          >
            <option value="auto">
              Auto-detect ({doctor?.detectedMode ?? "detecting…"})
            </option>
            <option value="greenfield">Greenfield — New project</option>
            <option value="brownfield">Brownfield — Existing codebase</option>
          </select>
        </label>
        {doctor === null ? null : (
          <div className="space-y-1 text-xs">
            <span className="font-medium text-muted-foreground">Spec-Driven alignment files</span>
            <div className="flex flex-wrap gap-1 pt-0.5">
              <SpecPill label="AGENTS.md" path={doctor.files.agentsMd} />
              <SpecPill label="Constitution" path={doctor.files.constitution} />
              <SpecPill label="Architecture/Spec" path={doctor.files.specs} />
              <SpecPill label="Roadmap" path={doctor.files.roadmap} />
            </div>
          </div>
        )}
      </div>
      {missingAnySpec ? (
        <label className="flex items-start gap-2 rounded-md border border-border bg-muted/20 px-2.5 py-2 text-xs">
          <Checkbox checked={initSpecs} onCheckedChange={(value) => setInitSpecs(value === true)} />
          <span>
            Scaffold missing Spec-Driven files (<code className="font-mono">AGENTS.md</code>,{" "}
            <code className="font-mono">.specify/memory/constitution.md</code>,{" "}
            <code className="font-mono">docs/</code>) before starting (preserves all existing files)
          </span>
        </label>
      ) : null}
      <div className="flex gap-2">
        <Input
          value={goal}
          onChange={(event) => setGoal(event.target.value)}
          placeholder={
            effectiveMode === "greenfield"
              ? "What are we building? (optional — the Lead will guide you)"
              : "What should the factory focus on next? (optional — leave blank for status & next-step audit)"
          }
          aria-label="First goal"
        />
        <Button type="submit" disabled={pending}>
          <Icon name="Play" className="size-4" />
          {pending ? "Starting…" : "Start"}
        </Button>
      </div>
      {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
    </form>
  );
}

function SpecPill({ label, path }: { label: string; path: string | null }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]",
        path !== null
          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
          : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
      )}
      title={path !== null ? `Present: ${path}` : `${label} is missing`}
    >
      <span>{path !== null ? "✓" : "!"}</span>
      <span>{label}</span>
    </span>
  );
}

function AlignmentBar({ doctor, onOpen }: { doctor: FactoryDoctorReport; onOpen: () => void }) {
  const specCount = [
    doctor.files.agentsMd,
    doctor.files.constitution,
    doctor.files.specs,
    doctor.files.roadmap,
  ].filter((f) => f !== null).length;
  const boardIssues =
    doctor.boardHealth.mergedPrsStillOpenTasks.length +
    doctor.boardHealth.inProgressWithoutLiveWorker.length;
  const needsAttention = specCount < 4 || boardIssues > 0;
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "inline-flex items-center gap-2 rounded-md border px-2.5 py-1 text-xs transition-colors hover:bg-state-hover",
        needsAttention ? "border-amber-500/50 bg-amber-500/10 text-foreground" : "border-border bg-card text-muted-foreground",
      )}
    >
      <span
        className={cn(
          "size-2 rounded-full",
          needsAttention ? "bg-amber-500" : "bg-emerald-500",
        )}
      />
      <span className="font-medium capitalize">{doctor.effectiveMode}</span>
      <span className="text-muted-foreground">·</span>
      <span>Specs {specCount}/4</span>
      {boardIssues > 0 ? (
        <>
          <span className="text-muted-foreground">·</span>
          <span className="font-medium text-amber-600 dark:text-amber-400">
            {boardIssues} stalled/merged task{boardIssues === 1 ? "" : "s"}
          </span>
        </>
      ) : null}
    </button>
  );
}

function AlignmentDialog({
  open,
  doctor,
  hasLead,
  onClose,
  onUpdated,
}: {
  open: boolean;
  doctor: FactoryDoctorReport | null;
  hasLead: boolean;
  onClose: () => void;
  onUpdated: (doctor: FactoryDoctorReport) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setStatusNote(null);
      setError(null);
    }
  }, [open]);

  if (doctor === null) return null;

  const missingAnySpec =
    doctor.files.agentsMd === null ||
    doctor.files.constitution === null ||
    doctor.files.specs === null ||
    doctor.files.roadmap === null;

  const changeMode = async (projectMode: ProjectMode) => {
    setPendingAction("mode");
    setError(null);
    try {
      const updated = await rpc.call("factory_set_mode", { prefix: doctor.prefix, projectMode });
      onUpdated(updated);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPendingAction(null);
    }
  };

  const initSpecs = async () => {
    setPendingAction("init-specs");
    setError(null);
    try {
      const result = await rpc.call("factory_init_specs", { prefix: doctor.prefix });
      onUpdated(result.doctor);
      setStatusNote(
        result.created.length > 0
          ? `Created ${result.created.join(", ")} (existing files preserved).`
          : "All Spec-Driven alignment files are already present.",
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPendingAction(null);
    }
  };

  const reconcile = async (notifyLead: boolean) => {
    setPendingAction(notifyLead ? "reconcile-notify" : "reconcile");
    setError(null);
    try {
      const result = await rpc.call("factory_reconcile", { prefix: doctor.prefix, notifyLead });
      onUpdated(result.doctor);
      const parts: string[] = [];
      if (result.reconciledMoveToDone.length > 0) {
        parts.push(`Moved ${result.reconciledMoveToDone.join(", ")} to Done.`);
      } else {
        parts.push("No open tasks had already-merged PRs.");
      }
      if (result.leadNotified) {
        parts.push("Sent an alignment & status check-in to the Lead thread.");
      }
      setStatusNote(parts.join(" "));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPendingAction(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            Project Alignment & Factory Doctor · {doctor.factoryName} ({doctor.prefix})
          </DialogTitle>
          <DialogDescription>
            Spec-Driven Development guardrails, Greenfield/Brownfield mode, and board health diagnostics.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 rounded-md border border-border bg-muted/20 p-3 sm:grid-cols-2">
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-muted-foreground">Project Mode</span>
            <select
              value={doctor.configuredMode}
              disabled={pendingAction !== null}
              onChange={(event) => void changeMode(event.target.value as ProjectMode)}
              className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
            >
              <option value="auto">
                Auto-detect ({doctor.detectedMode} · {doctor.commitCount} commits)
              </option>
              <option value="greenfield">Greenfield — New project</option>
              <option value="brownfield">Brownfield — Existing codebase</option>
            </select>
          </label>
          <div className="space-y-1 text-xs">
            <div className="font-medium text-muted-foreground">Checkout & Mode Summary</div>
            <div className="truncate font-mono text-[11px]">{doctor.projectPath ?? "No local path"}</div>
            <div className="text-muted-foreground">
              Effective mode: <strong className="capitalize text-foreground">{doctor.effectiveMode}</strong> ({doctor.commitCount} commits)
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-xs font-medium text-muted-foreground">
              1. Spec-Driven Alignment Files (Living Repo Truth)
            </div>
            {missingAnySpec ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={pendingAction !== null}
                onClick={() => void initSpecs()}
              >
                {pendingAction === "init-specs" ? "Scaffolding…" : "Scaffold Missing Spec Files"}
              </Button>
            ) : null}
          </div>
          <div className="grid gap-2 text-xs sm:grid-cols-2">
            <div className="rounded-md border border-border p-2.5">
              <div className="flex items-center justify-between font-medium">
                <span>Agent Router (AGENTS.md)</span>
                <SpecPill label="AGENTS.md" path={doctor.files.agentsMd} />
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Routes Lead, Planner, Builders, and Reviewers to the canonical specs and workflow rules.
              </p>
            </div>
            <div className="rounded-md border border-border p-2.5">
              <div className="flex items-center justify-between font-medium">
                <span>Project Constitution</span>
                <SpecPill label="Constitution" path={doctor.files.constitution} />
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Immutable architectural principles and Spec-Bound PR Review Convergence rules (<code className="font-mono">.specify/memory/constitution.md</code>).
              </p>
            </div>
            <div className="rounded-md border border-border p-2.5">
              <div className="flex items-center justify-between font-medium">
                <span>Living Architecture & Specs</span>
                <SpecPill label="Specs" path={doctor.files.specs} />
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Canonical system architecture and domain contracts (<code className="font-mono">{doctor.files.specs ?? "docs/architecture.md"}</code>).
              </p>
            </div>
            <div className="rounded-md border border-border p-2.5">
              <div className="flex items-center justify-between font-medium">
                <span>Milestone & Gate Roadmap</span>
                <SpecPill label="Roadmap" path={doctor.files.roadmap} />
              </div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                Tracks active milestones, gates, and what comes next (<code className="font-mono">{doctor.files.roadmap ?? "docs/roadmap.md"}</code>).
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-medium text-muted-foreground">
              2. Board & Agent Health Diagnostics
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button
                size="sm"
                variant="outline"
                disabled={pendingAction !== null}
                onClick={() => void reconcile(false)}
              >
                {pendingAction === "reconcile" ? "Reconciling…" : "Reconcile Merged PRs"}
              </Button>
              {hasLead ? (
                <Button
                  size="sm"
                  variant="default"
                  disabled={pendingAction !== null}
                  onClick={() => void reconcile(true)}
                >
                  {pendingAction === "reconcile-notify"
                    ? "Notifying Lead…"
                    : "Reconcile & Ask Lead for Status"}
                </Button>
              ) : null}
            </div>
          </div>

          <div className="space-y-1.5 rounded-md border border-border p-3 text-xs">
            <div>
              <span className="font-medium">Merged PRs still open on board: </span>
              {doctor.boardHealth.mergedPrsStillOpenTasks.length === 0 ? (
                <span className="text-emerald-600 dark:text-emerald-400">None ✓</span>
              ) : (
                <span className="text-amber-600 dark:text-amber-400">
                  {doctor.boardHealth.mergedPrsStillOpenTasks
                    .map((t) => `${t.taskKey} (PR #${t.pr})`)
                    .join(", ")}
                </span>
              )}
            </div>
            <div>
              <span className="font-medium">In-Progress tasks with no active worker thread: </span>
              {doctor.boardHealth.inProgressWithoutLiveWorker.length === 0 ? (
                <span className="text-emerald-600 dark:text-emerald-400">None ✓</span>
              ) : (
                <span className="text-amber-600 dark:text-amber-400">
                  {doctor.boardHealth.inProgressWithoutLiveWorker
                    .map((t) => `${t.taskKey} (${t.lastRoles.join("/") || "no agent"})`)
                    .join(", ")}
                </span>
              )}
            </div>
            <div>
              <span className="font-medium">READY plans awaiting Builder or completion: </span>
              {doctor.boardHealth.readyPlansAwaitingBuilder.length === 0 ? (
                <span className="text-muted-foreground">None</span>
              ) : (
                <span>
                  {doctor.boardHealth.readyPlansAwaitingBuilder
                    .map((t) => `${t.taskKey} (${t.title})`)
                    .join(", ")}
                </span>
              )}
            </div>
            <div>
              <span className="font-medium">Blocker cleared, waiting for your go: </span>
              {doctor.boardHealth.clearedBlockers.length === 0 ? (
                <span className="text-muted-foreground">None</span>
              ) : (
                <span>{doctor.boardHealth.clearedBlockers.map(describeClearedBlocker).join("; ")}</span>
              )}
            </div>
            {(["silent", "waiting"] as const).map((state) => {
              const agents = doctor.boardHealth.quietAgents.filter((agent) => agent.state === state);
              return (
                <div key={state}>
                  <span className="font-medium">{state === "silent" ? "Agents gone silent: " : "Agents waiting for your answer: "}</span>
                  {agents.length === 0 ? (
                    <span className="text-muted-foreground">None</span>
                  ) : (
                    <span className={state === "silent" ? "text-amber-600 dark:text-amber-400" : undefined}>{agents.map((agent) => describeQuietAgent(agent, Date.now())).join("; ")}</span>
                  )}
                </div>
              );
            })}
            <div>
              <span className="font-medium">Open PRs in flight: </span>
              {doctor.boardHealth.openPrsAwaitingAction.length === 0 ? (
                <span className="text-muted-foreground">None</span>
              ) : (
                <span>
                  {doctor.boardHealth.openPrsAwaitingAction
                    .map((t) => `${t.taskKey} PR #${t.pr} (${t.summary})`)
                    .join(" · ")}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-medium text-muted-foreground">3. Recommended Actions</div>
          {doctor.recommendedActions.map((action) => (
            <div key={action.id} className="rounded-md border border-border bg-muted/30 p-2.5 text-xs">
              <div className="font-medium">{action.title}</div>
              <p className="mt-0.5 text-muted-foreground">{action.detail}</p>
              {action.command === null ? null : (
                <code className="mt-1 block rounded bg-background px-2 py-1 font-mono text-[11px]">
                  {action.command}
                </code>
              )}
            </div>
          ))}
        </div>

        {statusNote === null ? null : (
          <p className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
            {statusNote}
          </p>
        )}
        {error === null ? null : <Alert>{error}</Alert>}
      </DialogContent>
    </Dialog>
  );
}

export function Metrics({
  items,
  openMetric,
  onOpenMetric,
  registerTrigger,
}: {
  items: MetricView[];
  openMetric: MetricKey | null;
  onOpenMetric: (key: MetricKey) => void;
  registerTrigger: (key: MetricKey, element: HTMLButtonElement | null) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-muted-foreground">
      {items.map((item) =>
        CLICKABLE_METRICS.has(item.key) ? (
          <button
            key={item.key}
            ref={(element) => registerTrigger(item.key, element)}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={openMetric === item.key}
            aria-label={`${item.count} ${item.label}. Show details`}
            onClick={() => onOpenMetric(item.key)}
            className="-mx-1.5 inline-flex min-h-9 cursor-pointer items-center rounded px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className={cn("mr-1 text-sm font-semibold tabular-nums text-foreground", item.tone)}>
              {item.count}
            </span>
            {item.label}
          </button>
        ) : (
          <span key={item.key} className="inline-flex min-h-9 items-center">
            <span className={cn("mr-1 text-sm font-semibold tabular-nums text-foreground", item.tone)}>
              {item.count}
            </span>
            {item.label}
          </span>
        ),
      )}
    </div>
  );
}

// ---------- Board ----------

function Board({
  prefix,
  tasks,
  live,
  onMove,
  onOpen,
  onCreated,
}: {
  prefix: string;
  tasks: BoardTask[];
  live: LiveAgent[];
  onMove: (taskId: string, column: Column) => void;
  onOpen: (taskId: string) => void;
  onCreated: () => void;
}) {
  const [dragOver, setDragOver] = useState<Column | null>(null);
  const agentsByTask = useMemo(() => {
    const map = new Map<string, LiveAgent[]>();
    for (const entry of live) {
      if (entry.agent.taskKey === null) continue;
      map.set(entry.agent.taskKey, [...(map.get(entry.agent.taskKey) ?? []), entry]);
    }
    return map;
  }, [live]);
  const drop = (column: Column) => (event: DragEvent) => {
    event.preventDefault();
    setDragOver(null);
    const taskId = event.dataTransfer.getData("text/x-factory-task");
    const task = tasks.find((candidate) => candidate.id === taskId);
    if (task !== undefined && task.column !== column) onMove(taskId, column);
  };
  return (
    <div className="mt-3 shrink-0 overflow-x-auto px-4 pb-20 @3xl:min-h-[15rem] @3xl:flex-1 @3xl:shrink @3xl:overflow-y-hidden @3xl:pb-4 md:px-5">
      <div className="grid min-w-[1080px] grid-cols-6 items-start gap-3 @3xl:h-full @3xl:items-stretch">
        {COLUMNS.map((column) => {
          const inColumn = tasks.filter((task) => task.column === column.id);
          return (
            <section
              key={column.id}
              aria-label={column.label}
              onDragOver={(event) => {
                event.preventDefault();
                setDragOver(column.id);
              }}
              onDragLeave={() => setDragOver((current) => (current === column.id ? null : current))}
              onDrop={drop(column.id)}
              className={cn(
                "flex min-h-0 flex-col rounded-lg border border-border bg-muted/30",
                dragOver === column.id && "border-primary/60 bg-primary/5",
              )}
            >
              <header className="flex items-center gap-2 px-3 py-2 text-xs font-medium">
                <span className={cn("size-2 rounded-full", column.dot)} />
                {column.label}
                <span className="ml-auto tabular-nums text-muted-foreground">{inColumn.length}</span>
              </header>
              <div className="flex flex-col gap-2 px-2 pb-2 @3xl:min-h-0 @3xl:flex-1 @3xl:overflow-y-auto">
                {column.id === "backlog" ? <QuickAdd prefix={prefix} onCreated={onCreated} /> : null}
                {inColumn.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    agents={agentsByTask.get(task.key) ?? EMPTY_LIVE}
                    onOpen={onOpen}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
const EMPTY_LIVE: LiveAgent[] = [];

const TaskCard = memo(function TaskCard({
  task,
  agents,
  onOpen,
}: {
  task: BoardTask;
  agents: LiveAgent[];
  onOpen: (taskId: string) => void;
}) {
  return (
    <button
      type="button"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData("text/x-factory-task", task.id);
        event.dataTransfer.effectAllowed = "move";
      }}
      onClick={() => onOpen(task.id)}
      className="flex flex-col gap-1.5 rounded-md border border-border bg-card px-2.5 py-2 text-left shadow-sm transition-colors hover:bg-state-hover"
    >
      <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <span className="font-mono">{task.key}</span>
        {task.priority === "none" ? null : (
          <span className={cn("ml-auto capitalize", PRIORITY_STYLE[task.priority])}>{task.priority}</span>
        )}
      </div>
      <div className="line-clamp-3 text-sm leading-snug">{task.title}</div>
      <TrackChips task={task} />
      {task.pr === null ? null : <PrChips pr={task.pr} />}
      {agents.length === 0 ? null : (
        <div className="flex flex-wrap gap-1">
          {agents.map(({ agent, thread }) => {
            const state = agentState(thread);
            return (
              <span
                key={agent.threadId}
                className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px]"
                title={`${ROLES[agent.role].label}: ${state.label}`}
              >
                <ThreadStatusGlyph indicator={thread.indicator} size="compact" />
                <span className={TONE_TEXT[state.tone]}>{ROLES[agent.role].label}</span>
              </span>
            );
          })}
        </div>
      )}
    </button>
  );
});

function QuickAdd({ prefix, onCreated }: { prefix: string; onCreated: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const [title, setTitle] = useState("");
  const [pending, setPending] = useState(false);
  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = title.trim();
    if (next === "" || pending) return;
    setPending(true);
    try {
      await rpc.call("task_create", { prefix, title: next });
      setTitle("");
      onCreated();
    } finally {
      setPending(false);
    }
  };
  return (
    <form onSubmit={add}>
      <Input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder="+ Add a task"
        aria-label="New task title"
        className="h-8 text-xs"
      />
    </form>
  );
}

// ---------- Task detail ----------

function TaskDialog({
  task,
  hasLead,
  tracksEnabled,
  holdoutsEnabled,
  live,
  onMove,
  onClose,
}: {
  task: BoardTask | null;
  hasLead: boolean;
  tracksEnabled: boolean;
  holdoutsEnabled: boolean;
  live: LiveAgent[];
  onMove: (taskId: string, column: Column) => void;
  onClose: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [detail, setDetail] = useState<{ description: string; comments: TaskComment[] } | null>(null);
  const [instructions, setInstructions] = useState("");
  const [pending, setPending] = useState<AssignableRoleId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const taskId = task?.id ?? null;
  const updatedAt = task?.updatedAt ?? null;

  useEffect(() => {
    setDetail(null);
    setError(null);
    setInstructions("");
  }, [taskId]);
  useEffect(() => {
    if (taskId === null) return;
    let cancelled = false;
    rpc.call("task_detail", { taskId }).then(
      (result) => {
        if (!cancelled) setDetail(result);
      },
      (cause) => {
        if (!cancelled) setError(errorText(cause));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, taskId, updatedAt]);

  const assign = async (role: AssignableRoleId) => {
    if (task === null) return;
    setPending(role);
    setError(null);
    try {
      const { threadId } = await rpc.call("task_assign", {
        taskKey: task.key,
        role,
        instructions: instructions.trim() || null,
      });
      setInstructions("");
      navigate.toThread(threadId, { split: true });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(null);
    }
  };

  return (
    <Dialog open={task !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        {task === null ? null : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-baseline gap-2">
                <span className="font-mono text-sm text-muted-foreground">{task.key}</span>
                {task.title}
              </DialogTitle>
              <DialogDescription>
                {COLUMNS.find((column) => column.id === task.column)?.label}
                {task.priority === "none" ? "" : ` · ${task.priority} priority`}
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-wrap gap-1">
              {COLUMNS.map((column) => (
                <Button
                  key={column.id}
                  size="sm"
                  variant="outline"
                  aria-pressed={task.column === column.id}
                  disabled={task.column === column.id}
                  onClick={() => onMove(task.id, column.id)}
                >
                  <span className={cn("size-2 rounded-full", column.dot)} />
                  {column.label}
                </Button>
              ))}
            </div>

            <div className="rounded-md border border-border p-3 text-sm">
              {detail === null ? (
                <span className="text-muted-foreground">Loading…</span>
              ) : detail.description.trim() === "" ? (
                <span className="text-muted-foreground">No description.</span>
              ) : (
                <Markdown content={detail.description} />
              )}
            </div>

            {tracksEnabled ? <TrackPicker task={task} /> : null}
            <ExplorationCompare task={task} />
            <PersonQuestionsPanel task={task} />
            <DesignReviewPanel task={task} />
            <HoldoutsPanel key={task.key} task={task} enabled={holdoutsEnabled} />

            {task.pr === null ? null : (
              <div className="space-y-1">
                <div className="text-xs font-medium text-muted-foreground">Pull request</div>
                <PrChips pr={task.pr} />
                {latestChecks(task.pr).some((check) => check.role === "shadow" && (check.verdict === "changes" || check.verdict === "pending")) ? (
                  <ShadowDismiss taskKey={task.key} />
                ) : null}
              </div>
            )}

            {live.length === 0 ? null : (
              <div className="space-y-1">
                <div className="text-xs font-medium text-muted-foreground">Agents on this task</div>
                {live.map(({ agent, thread }) => (
                  <button
                    key={agent.threadId}
                    type="button"
                    onClick={() => navigate.toThread(agent.threadId, { split: true })}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-state-hover"
                  >
                    <ThreadStatusGlyph indicator={thread.indicator} size="compact" />
                    <span className="font-medium">{ROLES[agent.role].label}</span>
                    <span className="truncate text-muted-foreground">{thread.displayTitle}</span>
                    <span className={cn("ml-auto shrink-0 text-xs", TONE_TEXT[agentState(thread).tone])}>
                      {agentState(thread).label}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div className="space-y-2">
              <div className="text-xs font-medium text-muted-foreground">Assign to a specialist</div>
              {hasLead ? (
                <>
                  <Input
                    value={instructions}
                    onChange={(event) => setInstructions(event.target.value)}
                    placeholder="Notes for the agent (optional)"
                    aria-label="Notes for the agent"
                  />
                  <div className="flex flex-wrap gap-1">
                    {WORKER_ROLE_IDS.filter((role) => tracksEnabled || role !== "explore").map((role) => (
                      <Button
                        key={role}
                        size="sm"
                        variant="secondary"
                        disabled={pending !== null}
                        onClick={() => void assign(role)}
                      >
                        {pending === role ? "Starting…" : ROLES[role].label}
                      </Button>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    QA and reviewers work in the builder's worktree, so assign a Builder first.
                  </p>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Start the Lead first; specialists run as its child threads.
                </p>
              )}
            </div>

            {error === null ? null : <Alert>{error}</Alert>}

            {detail === null || detail.comments.length === 0 ? null : (
              <div className="space-y-2">
                <div className="text-xs font-medium text-muted-foreground">Activity</div>
                {detail.comments
                  .slice()
                  .reverse()
                  .map((entry) => (
                    <div key={entry.id} className="rounded-md bg-muted/40 px-3 py-2 text-sm">
                      <div className="mb-1 text-[11px] text-muted-foreground">
                        {entry.authorName} · {new Date(entry.createdAt).toLocaleString()}
                      </div>
                      <Markdown content={entry.body} />
                    </div>
                  ))}
              </div>
            )}

            <div className="flex justify-end">
              <Button
                variant="link"
                size="sm"
                onClick={() => {
                  onClose();
                  window.history.pushState(null, "", `/plugins/tasks/tasks/task/${encodeURIComponent(task.key)}`);
                  window.dispatchEvent(new PopStateEvent("popstate"));
                }}
              >
                Open in Tasks
                <Icon name="ExternalLink" className="size-3.5" />
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The person's way to clear a shadow block they judge to be a false alarm. */
function ShadowDismiss({ taskKey }: { taskKey: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dismiss = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await rpc.call("shadow_dismiss", { taskKey, reason: reason.trim() });
      setReason("");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(false);
    }
  };
  return (
    <form onSubmit={dismiss} className="mt-2 space-y-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3">
      <p className="text-xs">
        The shadow Security reviewer requested changes or hasn't finished, so this PR stays in draft once the other
        reviewers approve. Fix its findings, wait for it, or dismiss it with a reason. Its review is in the task's
        activity.
      </p>
      <div className="flex gap-2">
        <Input
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="Why the findings don't hold"
          aria-label="Reason for dismissing"
        />
        <Button type="submit" variant="outline" disabled={pending || reason.trim().length < 3}>
          Dismiss
        </Button>
      </div>
      {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
    </form>
  );
}

// ---------- Create a factory ----------

export function CreateFactory({
  onCreated,
  onCancel,
}: {
  onCreated: (prefix: string) => void;
  onCancel: (() => void) | null;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null);
  const [projectId, setProjectId] = useState("");
  const [prefix, setPrefix] = useState("");
  const [name, setName] = useState("");
  const [projectMode, setProjectMode] = useState<ProjectMode>("auto");
  const [defaultProjectMode, setDefaultProjectMode] = useState<ProjectMode>("auto");
  const [modeTouched, setModeTouched] = useState(false);
  const [defaultsRev, setDefaultsRev] = useState<string | undefined>(undefined);
  const refreshDefaultsRev = useCallback(async (): Promise<string | undefined> => {
    try {
      const snap = await rpc.call("settings_read", { scope: { kind: "defaults" }, includeCatalog: false });
      setDefaultsRev(snap.revision);
      const modeVal = snap.rows.find((row) => row.key === "projectMode")?.effective;
      if (modeVal === "auto" || modeVal === "greenfield" || modeVal === "brownfield") {
        setDefaultProjectMode(modeVal);
      }
      return snap.revision;
    } catch {
      return undefined;
    }
  }, [rpc]);
  useEffect(() => {
    void refreshDefaultsRev();
  }, [refreshDefaultsRev]);
  const [initSpecs, setInitSpecs] = useState(true);
  const [inspected, setInspected] = useState<(RepoInspection & { projectPath: string | null }) | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    rpc.call("projects_list").then(
      (result) => setProjects(result.projects),
      (cause) => setError(errorText(cause)),
    );
  }, [rpc]);

  useEffect(() => {
    setInspected(null);
    if (projectId === "") return;
    let cancelled = false;
    rpc.call("project_inspect", { bbProjectId: projectId }).then(
      (result) => {
        if (!cancelled) setInspected(result);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId]);

  const project = projects?.find((candidate) => candidate.id === projectId) ?? null;
  const displayedProjectMode = modeTouched ? projectMode : defaultProjectMode;
  const effectiveMode =
    displayedProjectMode === "auto" ? (inspected?.detectedMode ?? "greenfield") : displayedProjectMode;
  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (project === null) return;
    setPending(true);
    setError(null);
    try {
      let revisionToUse = defaultsRev;
      if (modeTouched && revisionToUse === undefined) {
        revisionToUse = await refreshDefaultsRev();
        if (revisionToUse === undefined) {
          setError("Couldn\u2019t check current default settings before saving the project type. Try again.");
          return;
        }
      }
      const created = await rpc.call("factory_create", {
        bbProjectId: project.id,
        prefix: prefix.trim().toUpperCase(),
        name: name.trim() || project.name,
        ...(modeTouched ? { projectMode, revision: revisionToUse } : {}),
        initSpecs,
      });
      onCreated(created.prefix);
    } catch (cause) {
      const msg = errorText(cause);
      if (/Settings changed/i.test(msg)) {
        await refreshDefaultsRev();
        setError("Default settings changed while you were editing. The latest revision is loaded; click Create factory again to retry.");
      } else {
        setError(msg);
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={create} className="space-y-4">
      <div>
        <h2 className="text-base font-semibold">New software factory</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          A factory gives one project a Lead agent, specialist agents (planner, builder, QA, designer, reviewers),
          Spec-Driven alignment files, and its own task board.
        </p>
      </div>
      <label className="block space-y-1 text-sm">
        <span className="font-medium">Project</span>
        <select
          value={projectId}
          onChange={(event) => {
            const next = projects?.find((candidate) => candidate.id === event.target.value);
            setProjectId(event.target.value);
            if (next !== undefined && prefix === "") {
              setPrefix(next.name.replace(/[^a-zA-Z0-9]/g, "").replace(/^[0-9]+/, "").slice(0, 4).toUpperCase());
            }
          }}
          className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
          required
        >
          <option value="" disabled>
            {projects === null ? "Loading projects…" : "Choose a project"}
          </option>
          {(projects ?? []).map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.name}
            </option>
          ))}
        </select>
      </label>
      <div className="grid grid-cols-[8rem_1fr] gap-3">
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Task prefix</span>
          <Input
            value={prefix}
            onChange={(event) => setPrefix(event.target.value.toUpperCase())}
            placeholder="APP"
            maxLength={10}
            required
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Name</span>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={project?.name ?? "Factory name"}
          />
        </label>
      </div>
      {project === null ? null : (
        <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">Project Alignment & Type</span>
            {inspected === null ? (
              <span className="text-xs text-muted-foreground">Inspecting repository…</span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-0.5 text-xs font-medium">
                <span
                  className={cn(
                    "size-2 rounded-full",
                    effectiveMode === "greenfield" ? "bg-emerald-500" : "bg-sky-500",
                  )}
                />
                Detected: {inspected.detectedMode === "greenfield" ? "Greenfield" : `Brownfield (${inspected.commitCount} commits)`}
              </span>
            )}
          </div>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-muted-foreground">How should the Factory treat this project?</span>
            <select
              value={displayedProjectMode}
              onChange={(event) => { setProjectMode(event.target.value as ProjectMode); setModeTouched(true); }}
              className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs"
            >
              <option value="auto">
                Auto-detect ({inspected?.detectedMode ?? "greenfield"})
              </option>
              <option value="greenfield">Greenfield — New project (shape PRD, Constitution & Milestone 1 first)</option>
              <option value="brownfield">Brownfield — Existing codebase (audit current state, specs & board first)</option>
            </select>
          </label>
          {inspected === null ? null : (
            <div className="flex flex-wrap gap-1.5">
              <SpecPill label="AGENTS.md" path={inspected.files.agentsMd} />
              <SpecPill label="Constitution" path={inspected.files.constitution} />
              <SpecPill label="Architecture/Spec" path={inspected.files.specs} />
              <SpecPill label="Roadmap" path={inspected.files.roadmap} />
            </div>
          )}
          <label className="flex items-start gap-2 text-xs">
            <Checkbox checked={initSpecs} onCheckedChange={(value) => setInitSpecs(value === true)} />
            <span>
              Scaffold missing Spec-Driven alignment files (<code className="font-mono">AGENTS.md</code>,{" "}
              <code className="font-mono">.specify/memory/constitution.md</code>,{" "}
              <code className="font-mono">docs/architecture.md</code>,{" "}
              <code className="font-mono">docs/roadmap.md</code>) without overwriting existing files
            </span>
          </label>
        </div>
      )}
      {error === null ? null : <Alert>{error}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" disabled={pending || project === null || prefix.trim() === ""}>
          {pending ? "Creating…" : "Create factory"}
        </Button>
        {onCancel === null ? null : (
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

// ---------- Shared bits ----------

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-3xl space-y-4 p-4 md:p-5">{children}</div>
    </div>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground"
    >
      {children}
    </div>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

// ----- Merge card -----
//
// Shown in the Lead's chat when a PR is ready for the person to merge. Merge runs the same checks as
// bb factory merge, on GitHub's live state. Answering the card never merges by itself.

function readMergeCard(payload: unknown): MergeCardPayload | null {
  if (typeof payload !== "object" || payload === null) return null;
  const card = payload as Partial<MergeCardPayload>;
  if (typeof card.prefix !== "string" || typeof card.number !== "number" || typeof card.headSha !== "string") return null;
  return {
    prefix: card.prefix,
    taskKey: String(card.taskKey ?? ""),
    number: card.number,
    title: String(card.title ?? ""),
    url: String(card.url ?? ""),
    headSha: card.headSha,
    flagged: typeof card.flagged === "string" ? card.flagged : null,
    approvals: Array.isArray(card.approvals) ? card.approvals : [],
    // Messages elsewhere use Markdown code marks, which this card shows as plain text.
    qa: typeof card.qa === "string" ? card.qa.replace(/`/g, "") : null,
    // A card shown before this flag existed is read from its words.
    qaOk: typeof card.qaOk === "boolean" ? card.qaOk : typeof card.qa === "string" && !/haven't had QA|hasn't had QA|Failed|No QA/.test(card.qa),
    ci: {
      total: typeof card.ci?.total === "number" ? card.ci.total : 0,
      optionalFailing: Array.isArray(card.ci?.optionalFailing) ? card.ci.optionalFailing : [],
    },
    scan: typeof card.scan === "string" ? card.scan : null,
    overlap: typeof card.overlap === "string" ? card.overlap : null,
    files: Array.isArray(card.files) ? card.files : [],
    moreFiles: typeof card.moreFiles === "number" ? card.moreFiles : 0,
    risk: readRisk(card.risk),
    proof: readProof(card.proof),
  };
}

/** Screenshots come from the Tasks plugin's own attachment route, and nowhere else. */
// The id is URI-encoded, which leaves . ~ ! * ' ( ) as they are.
const ATTACHMENT_URL = /^\/api\/v1\/plugins\/tasks\/http\/attachments\/download\?attachmentId=[A-Za-z0-9%_.~!*'()-]+$/;
function readProof(value: unknown): MergeCardPayload["proof"] {
  if (typeof value !== "object" || value === null) return null;
  const proof = value as Partial<NonNullable<MergeCardPayload["proof"]>>;
  const shots = Array.isArray(proof.shots)
    ? proof.shots.filter((shot) => typeof shot?.url === "string" && ATTACHMENT_URL.test(shot.url) && typeof shot.caption === "string").slice(0, 8)
    : [];
  return {
    ui: typeof proof.ui === "number" ? proof.ui : 0,
    uiUnknown: proof.uiUnknown === true,
    shots: shots.map((shot) => ({ url: shot.url, caption: shot.caption, fileName: typeof shot.fileName === "string" ? shot.fileName : "" })),
    sha: typeof proof.sha === "string" ? proof.sha : null,
    atHead: proof.atHead === true,
    none: typeof proof.none === "string" ? proof.none : null,
  };
}

/** QA's screenshots, as fixed-size thumbnails so the card doesn't jump while they load. Each opens full size. */
function MergeCardProof({ proof, open }: { proof: NonNullable<MergeCardPayload["proof"]>; open: (url: string) => void }) {
  if (proof.shots.length === 0) {
    return (
      <div className="rounded border border-border px-2 py-1.5 text-sm">
        <span className="font-medium text-amber-600 dark:text-amber-400">No visual proof</span>
        <span className="text-muted-foreground">
          {": "}{proof.uiUnknown ? "the changed files couldn't be read, so this may be a UI change, and QA recorded no screenshots" : `QA recorded no screenshots of this UI change (${proof.ui} file${proof.ui === 1 ? "" : "s"} a person sees)`}{proof.none === null ? "." : `. QA's reason: ${proof.none}`}
        </span>
      </div>
    );
  }
  return (
    <section aria-label="Visual proof" className="rounded border border-border px-2 py-1.5">
      <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">Visual proof</span>
        <span className="text-xs text-muted-foreground">{proof.atHead ? `at this commit, ${proof.sha}` : `at ${proof.sha}, another commit`}</span>
      </div>
      {proof.atHead || proof.none === null ? null : (
        <p className="mb-1 text-sm text-muted-foreground">
          <span className="font-medium text-amber-600 dark:text-amber-400">None of this commit</span>: QA's reason: {proof.none}
        </p>
      )}
      <ul className="grid grid-cols-2 gap-2">
        {proof.shots.map((shot, index) => (
          <li key={shot.url} className="min-w-0">
            {/* Opened like every other link in the app, which works in the phone and desktop hosts. */}
            <button type="button" onClick={() => open(new URL(shot.url, window.location.origin).toString())} aria-label={`Open screenshot full size: ${shot.caption}`} className="block w-full overflow-hidden rounded border border-border">
              <img src={shot.url} alt={shot.caption} width={320} height={200} loading={index === 0 ? "eager" : "lazy"} decoding="async" className="aspect-[8/5] h-auto w-full object-cover" />
            </button>
            <div className="mt-0.5 text-xs text-muted-foreground">{shot.caption}</div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const RISK_WORDS = { low: "Low", medium: "Medium", high: "High" } as const;
type RiskWord = keyof typeof RISK_WORDS;
const isRiskLevel = (value: unknown): value is RiskWord => value === "low" || value === "medium" || value === "high";
/** A card shown before the summary existed has none; anything unreadable is left out rather than guessed. */
function readRisk(value: unknown): MergeCardPayload["risk"] {
  if (typeof value !== "object" || value === null) return null;
  const risk = value as Partial<NonNullable<MergeCardPayload["risk"]>>;
  if (!isRiskLevel(risk.overall) || !Array.isArray(risk.lines)) return null;
  const lines = risk.lines.filter((line) => typeof line?.label === "string" && typeof line.reason === "string" && (line.level === null || isRiskLevel(line.level)));
  const source = risk.source === "review" || risk.source === "unfinished" ? risk.source : "facts";
  return { overall: risk.overall, source, lines };
}
const riskTone = (level: RiskWord | null) => (level === "high" ? "bad" : level === "medium" ? "warn" : level === "low" ? "good" : undefined);

function MergeCardRow({ label, children, tone }: { label: string; children: ReactNode; tone?: "good" | "warn" | "bad" }) {
  return (
    <div className="flex items-baseline gap-3 py-1 text-sm">
      <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
      <span className={cn("min-w-0", tone === "bad" ? "text-destructive" : tone === "warn" ? "text-amber-600 dark:text-amber-400" : "")}>{children}</span>
    </div>
  );
}

/** The level is always a word, so it never rests on colour alone. */
function MergeCardRisk({ risk }: { risk: NonNullable<MergeCardPayload["risk"]> }) {
  const tone = riskTone(risk.overall);
  return (
    <section aria-label="Merge risk" className="rounded border border-border px-2 py-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">
          Merge risk:{" "}
          <span className={cn(tone === "bad" ? "text-destructive" : tone === "warn" ? "text-amber-600 dark:text-amber-400" : "text-green-600 dark:text-green-400")}>
            {RISK_WORDS[risk.overall]}
          </span>
        </span>
        <span className="text-xs text-muted-foreground">
          {risk.source === "review" ? "Risk reviewer + evidence" : risk.source === "unfinished" ? "No rating from the Risk reviewer" : "From the diff and evidence"}
        </span>
      </div>
      <dl className="mt-1 space-y-1 text-sm">
        {risk.lines.map((line) => (
          <div key={line.label} className="flex items-baseline gap-3">
            <dt className="w-24 shrink-0 text-muted-foreground">{line.label}</dt>
            <dd className="min-w-0">
              <span className={cn("font-medium", riskTone(line.level) === "bad" ? "text-destructive" : riskTone(line.level) === "warn" ? "text-amber-600 dark:text-amber-400" : "")}>
                {line.level === null ? "Not judged" : RISK_WORDS[line.level]}
              </span>
              <span className="text-muted-foreground">: {line.reason}</span>
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-1 text-xs text-muted-foreground">Informational: it doesn't change who may merge.</div>
    </section>
  );
}

function MergeCard({ interaction, submit }: PluginPendingInteractionProps) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const card = readMergeCard(interaction.payload);
  const [busy, setBusy] = useState<"merge" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A UI change with no screenshots takes a second tap, so merging it unseen is a choice.
  const [confirmUnseen, setConfirmUnseen] = useState(false);
  if (card === null) {
    return (
      <div className="p-3 text-sm">
        This merge card can't be read.{" "}
        <Button size="sm" variant="ghost" onClick={() => void submit({ action: "not-now" })}>Close</Button>
      </div>
    );
  }
  const allApproved = card.approvals.length > 0 && card.approvals.every((entry) => entry.verdict === "approve" && entry.atHead);
  // No screenshots of this commit: none at all, or only of an earlier one, of a change that is (or may be) UI.
  const unseen = card.proof !== null && (card.proof.ui > 0 || card.proof.uiUnknown) && !card.proof.atHead;
  const unseenLabel = card.proof !== null && card.proof.shots.length > 0 ? "Merge without proof of this commit" : "Merge without visual proof";
  const optionalFailing = card.ci.optionalFailing;
  const merge = async () => {
    setBusy("merge");
    setError(null);
    try {
      const result = await rpc.call("merge_from_card", { prefix: card.prefix, pr: card.number, headSha: card.headSha });
      if (result.ok) {
        await submit({ action: "merged" });
        return;
      }
      setError(result.message);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
    setBusy(null);
  };
  return (
    <div className="flex max-h-[70vh] flex-col gap-3 overflow-y-auto p-3">
      <div>
        <div className="text-sm font-medium">
          {card.taskKey} · PR #{card.number} is ready to merge
        </div>
        {card.title === "" ? null : <div className="text-sm text-muted-foreground">{card.title}</div>}
      </div>
      {card.flagged === null ? null : <div className="rounded border border-border px-2 py-1 text-sm">{card.flagged}</div>}
      {card.risk === null ? null : <MergeCardRisk risk={card.risk} />}
      {card.proof === null ? null : <MergeCardProof proof={card.proof} open={(url) => navigate.openUrl(url)} />}
      <div className="divide-y divide-border">
        <MergeCardRow label="Reviewers" tone={allApproved ? "good" : "bad"}>
          {card.approvals.map((entry) => `${entry.label} ${entry.verdict === "approve" ? (entry.atHead ? "✓" : "✓ (older commit)") : entry.verdict}`).join(" · ") || "None recorded"}
        </MergeCardRow>
        {card.qa === null ? null : <MergeCardRow label="QA" tone={card.qaOk ? "good" : "warn"}>{card.qa}</MergeCardRow>}
        {/* The factory shows a card only once every check that counts passes. */}
        <MergeCardRow label="CI" tone="good">
          {`All ${card.ci.total} ${optionalFailing.length === 0 ? "" : "required "}passing`}
        </MergeCardRow>
        {optionalFailing.length === 0 ? null : (
          <MergeCardRow label="Optional" tone="warn">
            Failing, but GitHub doesn't require them: {optionalFailing.join(", ")}
          </MergeCardRow>
        )}
        {card.scan === null ? null : <MergeCardRow label="Final scan" tone={card.scan.startsWith("Completed") ? "good" : "warn"}>{card.scan}</MergeCardRow>}
        {card.overlap === null ? null : <MergeCardRow label="Overlap" tone="warn">{card.overlap}</MergeCardRow>}
      </div>
      <div>
        <div className="mb-1 text-sm text-muted-foreground">
          {card.files.length + card.moreFiles} changed file{card.files.length + card.moreFiles === 1 ? "" : "s"}
        </div>
        <ul className="space-y-0.5 text-sm">
          {card.files.map((file) => (
            <li key={file.path} className="flex justify-between gap-3">
              <span className="min-w-0 truncate font-mono text-xs">{file.path}</span>
              <span className="shrink-0 font-mono text-xs">
                <span className="text-green-600 dark:text-green-400">+{file.additions}</span>{" "}
                <span className="text-destructive">−{file.deletions}</span>
              </span>
            </li>
          ))}
          {card.moreFiles === 0 ? null : <li className="text-xs text-muted-foreground">and {card.moreFiles} more</li>}
        </ul>
        {card.url === "" ? null : (
          <Button size="sm" variant="ghost" className="mt-1 px-0" onClick={() => navigate.openUrl(`${card.url}/files`)}>
            See the full diff on GitHub
          </Button>
        )}
      </div>
      {error === null ? null : <div className="text-sm text-destructive">{error}</div>}
      <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          disabled={busy !== null}
          onClick={() => {
            setBusy("dismiss");
            void submit({ action: "not-now" });
          }}
        >
          Not now
        </Button>
        <Button
          disabled={busy !== null}
          variant={unseen && confirmUnseen ? "destructive" : "default"}
          onClick={() => {
            if (unseen && !confirmUnseen) {
              setConfirmUnseen(true);
              return;
            }
            void merge();
          }}
        >
          {busy === "merge" ? "Merging…" : unseen ? (confirmUnseen ? "Tap again to merge unseen" : unseenLabel) : "Merge"}
        </Button>
      </div>
      <div className="text-xs text-muted-foreground">
        Merge checks approvals, QA, CI and scans again on GitHub, for commit {card.headSha.slice(0, 7)} only.
      </div>
    </div>
  );
}

function AgentsSettingsLink() {
  const navigate = useBbNavigate();
  return (
    <div className="space-y-2.5 text-sm">
      <p className="text-muted-foreground">
        Agent providers, fallback lists, quota rules, machines, and per-project overrides now live on the Factory settings page.
      </p>
      <p className="text-xs text-muted-foreground">
        bb&rsquo;s plugin settings still edit these same defaults. Reload the Factory settings page to see changes made here.
      </p>
      <Button
        size="sm"
        className="min-h-10"
        onClick={() => navigate.toPluginPanel(PANEL_PATH, { subPath: "settings" })}
      >
        Open Factory settings
      </Button>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "agents",
    title: "Agents",
    description: "Manage providers, fallback lists, and per-project overrides on the Factory settings page.",
    component: AgentsSettingsLink,
  });
  app.slots.pendingInteraction({ id: "merge-review", component: MergeCard });
  app.slots.navPanel({
    id: "factory",
    title: "Factory",
    icon: "desvio-factory/factory",
    path: PANEL_PATH,
    component: FactoryPage,
  });
  // shortcut: @get-bb/plugin-sdk is pinned at 0.6.79 which predates experimental_threadHeaderRow (added in 0.6.141); remove once the SDK pin moves to >=0.6.141.
  const headerRowSlot = (
    app.slots as unknown as {
      experimental_threadHeaderRow?: (entry: {
        id: string;
        order?: number;
        component: (props: LeadAgentsRowProps) => ReactNode;
      }) => void;
    }
  ).experimental_threadHeaderRow;
  if (typeof headerRowSlot === "function") {
    headerRowSlot({ id: "lead-agents", order: 10, component: LeadAgentsRow });
  }
});
