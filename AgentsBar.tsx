import { useCallback, useEffect, useRef, useState } from "react";
import {
  useBbNavigate,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { FactoryLead, LeadAgent, LeadAgentsResult, rpcContract } from "./server";
import type { LeadAgentGroup } from "./agent-visibility";
import { ROLES, type RoleId } from "./roles";
import { TONE_TEXT, formatElapsed, type AgentStatusTone } from "./agent-display";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export type LeadAgentsRowProps = {
  threadId: string;
  projectId: string;
  environment: { id: string } | null;
};

type RpcClient = ReturnType<typeof useRpc<typeof rpcContract>>;

const LEADS_DEBOUNCE_MS = 50;
const AGENTS_DEBOUNCE_MS = 500;
const ELAPSED_TICK_MS = 60_000;

const GROUP_META: Record<LeadAgentGroup, { label: string; tone: AgentStatusTone }> = {
  needs_you: { label: "Needs you", tone: "attention" },
  working: { label: "Working", tone: "working" },
  failed: { label: "Failed", tone: "error" },
  finished: { label: "Finished", tone: "idle" },
};

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function roleLabel(role: string): string {
  if (role in ROLES) return ROLES[role as RoleId].label;
  return role;
}

function storageKey(prefix: string): string {
  return `desvio-factory:agents-bar:${prefix}`;
}

function readStoredOpen(prefix: string): boolean {
  try {
    return window.localStorage.getItem(storageKey(prefix)) === "open";
  } catch {
    return false;
  }
}

function writeStoredOpen(prefix: string, open: boolean): void {
  try {
    window.localStorage.setItem(storageKey(prefix), open ? "open" : "closed");
  } catch {
    // Storage may be unavailable; keep the in-memory toggle working.
  }
}

export function formatAgentsBarHeader(
  data: Pick<LeadAgentsResult, "agents"> | null,
  error: string | null,
): string {
  if (error !== null) return "Agents · couldn't load";
  if (data === null) return "Agents";
  let working = 0;
  let needsYou = 0;
  let failed = 0;
  for (const agent of data.agents) {
    if (agent.group === "working") working += 1;
    else if (agent.group === "needs_you") needsYou += 1;
    else if (agent.group === "failed") failed += 1;
  }
  const parts: string[] = [
    working > 0 ? `Agents · ${working} working` : "Agents · none working",
  ];
  if (needsYou > 0) parts.push(`${needsYou} needs you`);
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.join(" · ");
}

// ---------- Shared module-level store of factory Leads ----------

type LeadsStoreState = {
  byThreadId: Map<string, FactoryLead>;
  loaded: boolean;
  failed: boolean;
  inFlight: boolean;
  pendingReload: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  listeners: Set<() => void>;
};

const leadsStore: LeadsStoreState = {
  byThreadId: new Map(),
  loaded: false,
  failed: false,
  inFlight: false,
  pendingReload: false,
  timer: null,
  listeners: new Set(),
};

function notifyLeadsListeners(): void {
  for (const listener of leadsStore.listeners) listener();
}

function runLeadsFetch(rpc: RpcClient): void {
  if (leadsStore.inFlight) {
    leadsStore.pendingReload = true;
    return;
  }
  leadsStore.inFlight = true;
  Promise.resolve(rpc.call("factory_leads", null)).then(
    (rows) => {
      const next = new Map<string, FactoryLead>();
      for (const row of rows) next.set(row.threadId, row);
      leadsStore.byThreadId = next;
      leadsStore.loaded = true;
      leadsStore.failed = false;
      notifyLeadsListeners();
    },
    () => {
      leadsStore.loaded = true;
      leadsStore.failed = true;
      notifyLeadsListeners();
    },
  ).finally(() => {
    leadsStore.inFlight = false;
    if (leadsStore.pendingReload) {
      leadsStore.pendingReload = false;
      refreshLeads(rpc);
    }
  });
}

function refreshLeads(rpc: RpcClient): void {
  if (leadsStore.inFlight) {
    leadsStore.pendingReload = true;
    return;
  }
  if (leadsStore.timer !== null) return;
  leadsStore.timer = setTimeout(() => {
    leadsStore.timer = null;
    runLeadsFetch(rpc);
  }, LEADS_DEBOUNCE_MS);
}

function ensureLeadsLoaded(rpc: RpcClient): void {
  if (!leadsStore.loaded) {
    if (!leadsStore.inFlight && leadsStore.timer === null) {
      runLeadsFetch(rpc);
    }
    return;
  }
  if (leadsStore.failed) {
    refreshLeads(rpc);
  }
}

export function resetLeadsStoreForTests(): void {
  if (leadsStore.timer !== null) {
    clearTimeout(leadsStore.timer);
    leadsStore.timer = null;
  }
  leadsStore.byThreadId = new Map();
  leadsStore.loaded = false;
  leadsStore.failed = false;
  leadsStore.inFlight = false;
  leadsStore.pendingReload = false;
  leadsStore.listeners.clear();
}

function useSharedLead(threadId: string, rpc: RpcClient): FactoryLead | null {
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const connState = useRealtimeConnectionState();
  const prevConnRef = useRef<string | null>(null);
  const [, setVersion] = useState(0);

  useEffect(() => {
    const listener = () => setVersion((v) => v + 1);
    leadsStore.listeners.add(listener);
    ensureLeadsLoaded(rpcRef.current);
    return () => {
      leadsStore.listeners.delete(listener);
    };
  }, []);

  useRealtime("leads-changed", useCallback(() => {
    refreshLeads(rpcRef.current);
  }, []));

  useEffect(() => {
    const prev = prevConnRef.current;
    prevConnRef.current = connState;
    if (prev === "reconnecting" && connState === "connected") {
      refreshLeads(rpcRef.current);
    }
  }, [connState]);

  return leadsStore.byThreadId.get(threadId) ?? null;
}

// ---------- Slot component ----------

export function LeadAgentsRow({ threadId }: LeadAgentsRowProps) {
  const rpc = useRpc<typeof rpcContract>();
  const lead = useSharedLead(threadId, rpc);
  if (lead === null) return null;
  return <AgentsBar lead={lead} />;
}

// ---------- Bar component (mounts only for a Lead) ----------

function AgentRowButton({
  agent,
  nowMs,
  onOpen,
}: {
  agent: LeadAgent;
  nowMs: number;
  onOpen: (threadId: string) => void;
}) {
  const meta = GROUP_META[agent.group];
  const elapsed = agent.since === null ? "—" : formatElapsed(nowMs - agent.since);
  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={() => onOpen(agent.threadId)}
        className="flex min-h-11 w-full min-w-0 flex-col justify-center gap-0.5 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex w-full min-w-0 items-center gap-2 text-xs">
          <span className="min-w-0 truncate font-medium text-foreground">
            {roleLabel(agent.role)}
          </span>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
            {agent.taskKey ?? "—"}
          </span>
          <span className={cn("ml-auto shrink-0 font-medium", TONE_TEXT[meta.tone])}>
            {meta.label}
          </span>
        </div>
        <div className="flex w-full min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
          <span className="min-w-0 truncate">{agent.machineName ?? "—"}</span>
          <span className="ml-auto shrink-0 tabular-nums">{elapsed}</span>
        </div>
      </button>
    </li>
  );
}

export function AgentsBar({ lead }: { lead: FactoryLead }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const connState = useRealtimeConnectionState();

  const [open, setOpen] = useState(() => readStoredOpen(lead.prefix));
  const [finishedOpen, setFinishedOpen] = useState(false);
  const [data, setData] = useState<LeadAgentsResult | null>(null);
  const [notLead, setNotLead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const threadIdRef = useRef(lead.threadId);
  threadIdRef.current = lead.threadId;
  const inFlightRef = useRef(false);
  const pendingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const prevConnRef = useRef<string | null>(null);

  useEffect(() => {
    setOpen(readStoredOpen(lead.prefix));
  }, [lead.prefix]);

  useEffect(() => {
    setFinishedOpen(false);
  }, [lead.threadId]);

  const fetchNow = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (inFlightRef.current) {
      pendingRef.current = true;
      return;
    }
    const targetThreadId = threadIdRef.current;
    const gen = generationRef.current;
    inFlightRef.current = true;
    setLoading(true);
    Promise.resolve(rpcRef.current.call("lead_agents", { threadId: targetThreadId })).then(
      (result) => {
        if (!mountedRef.current || generationRef.current !== gen) return;
        setNowMs(Date.now());
        setError(null);
        if (result === null) {
          setData(null);
          setNotLead(true);
        } else {
          setNotLead(false);
          setData(result);
        }
      },
      (cause) => {
        if (!mountedRef.current || generationRef.current !== gen) return;
        setError(errorText(cause));
      },
    ).finally(() => {
      if (!mountedRef.current) return;
      if (generationRef.current !== gen) {
        inFlightRef.current = false;
        return;
      }
      inFlightRef.current = false;
      setLoading(false);
      if (pendingRef.current) {
        pendingRef.current = false;
        scheduleRefresh();
      }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const scheduleRefresh = useCallback(() => {
    if (inFlightRef.current) {
      pendingRef.current = true;
      return;
    }
    if (timerRef.current !== null) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      fetchNow();
    }, AGENTS_DEBOUNCE_MS);
  }, [fetchNow]);

  useEffect(() => {
    mountedRef.current = true;
    generationRef.current += 1;
    inFlightRef.current = false;
    pendingRef.current = false;
    setData(null);
    setNotLead(false);
    setError(null);
    fetchNow();
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [lead.threadId, fetchNow]);

  useRealtime("board-changed", useCallback((payload: unknown) => {
    const changed = (payload as { prefix?: string } | null)?.prefix;
    if (changed === undefined || changed === lead.prefix) {
      scheduleRefresh();
    }
  }, [lead.prefix, scheduleRefresh]));

  useEffect(() => {
    const prev = prevConnRef.current;
    prevConnRef.current = connState;
    if (prev === "reconnecting" && connState === "connected") {
      scheduleRefresh();
    }
  }, [connState, scheduleRefresh]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), ELAPSED_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  const toggleOpen = () => {
    setOpen((current) => {
      const next = !current;
      writeStoredOpen(lead.prefix, next);
      return next;
    });
  };

  const openThread = (threadId: string) => {
    navigate.toThread(threadId, { split: true });
  };

  if (notLead) return null;
  if (data === null && error === null) return null;

  const activeAgents = data === null ? [] : data.agents.filter((agent) => agent.group !== "finished");
  const finishedAgents = data === null ? [] : data.agents.filter((agent) => agent.group === "finished");
  const olderFinished = data?.olderFinished ?? 0;
  const totalFinished = finishedAgents.length + olderFinished;
  const headerText = formatAgentsBarHeader(data, error);
  const headerTone =
    error !== null
      ? TONE_TEXT.error
      : data !== null && data.agents.some((agent) => agent.group === "needs_you")
        ? TONE_TEXT.attention
        : data !== null && data.agents.some((agent) => agent.group === "failed")
          ? TONE_TEXT.error
          : data !== null && data.agents.some((agent) => agent.group === "working")
            ? TONE_TEXT.working
            : TONE_TEXT.idle;

  return (
    <div
      data-testid="factory-agents-bar"
      className="w-full min-w-0 border-b border-border bg-background/95"
    >
      <div className="flex w-full min-w-0 items-center">
        <button
          type="button"
          aria-expanded={open}
          onClick={toggleOpen}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 text-left text-xs transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <Icon
            name={open ? "ChevronDown" : "ChevronRight"}
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className={cn("min-w-0 flex-1 truncate font-medium tabular-nums", headerTone)}>
            {headerText}
          </span>
        </button>
        {error !== null && !open ? (
          <button
            type="button"
            disabled={loading}
            onClick={fetchNow}
            className="min-h-11 shrink-0 border-l border-border px-3 text-xs font-medium text-foreground transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
          >
            Retry
          </button>
        ) : null}
      </div>

      {open ? (
        <div className="max-h-[50dvh] w-full min-w-0 overflow-x-hidden overflow-y-auto border-t border-border px-2 py-1.5">
          {error !== null ? (
            <div
              role="alert"
              className="mb-1.5 flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
            >
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                Couldn&apos;t load agents: {error}
              </span>
              <button
                type="button"
                disabled={loading}
                onClick={fetchNow}
                className="min-h-11 shrink-0 rounded-md border border-destructive/40 bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                Retry
              </button>
            </div>
          ) : null}

          {activeAgents.length === 0 && totalFinished === 0 && error === null ? (
            <div className="px-2.5 py-2 text-xs text-muted-foreground">No agents yet.</div>
          ) : null}

          {activeAgents.length > 0 ? (
            <ul aria-label="Active agents" className="space-y-0.5">
              {activeAgents.map((agent) => (
                <AgentRowButton
                  key={agent.threadId}
                  agent={agent}
                  nowMs={nowMs}
                  onOpen={openThread}
                />
              ))}
            </ul>
          ) : null}

          {totalFinished > 0 ? (
            <div className={cn(activeAgents.length > 0 && "mt-1 border-t border-border/60 pt-1")}>
              <button
                type="button"
                aria-expanded={finishedOpen}
                onClick={() => setFinishedOpen((v) => !v)}
                className="flex min-h-11 w-full min-w-0 items-center gap-1.5 rounded-md px-2.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Icon
                  name={finishedOpen ? "ChevronDown" : "ChevronRight"}
                  className="size-3.5 shrink-0"
                />
                <span className="truncate tabular-nums">Finished ({totalFinished})</span>
              </button>
              {finishedOpen ? (
                <div className="mt-0.5 space-y-0.5">
                  <ul aria-label="Finished agents" className="space-y-0.5">
                    {finishedAgents.map((agent) => (
                      <AgentRowButton
                        key={agent.threadId}
                        agent={agent}
                        nowMs={nowMs}
                        onOpen={openThread}
                      />
                    ))}
                  </ul>
                  {olderFinished > 0 ? (
                    <div className="px-2.5 py-2 text-[11px] text-muted-foreground">
                      {olderFinished} more on the Factory page
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
