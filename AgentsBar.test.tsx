import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { FactoryLead, LeadAgent, LeadAgentsResult } from "./server";

const toThreadMock = vi.fn();
const rpcCallMock = vi.fn();
const rpcClient = { call: rpcCallMock };
const realtimeHandlers = new Map<string, Set<(payload: unknown) => void>>();
let connectionState: "connecting" | "connected" | "reconnecting" = "connected";

function emitRealtime(channel: string, payload: unknown = {}) {
  const handlers = realtimeHandlers.get(channel);
  if (!handlers) return;
  for (const handler of [...handlers]) handler(payload);
}

vi.mock("@get-bb/plugin-sdk/app", () => ({
  useRpc: () => rpcClient,
  useRealtime: (channel: string, handler: (payload: unknown) => void) => {
    React.useEffect(() => {
      let set = realtimeHandlers.get(channel);
      if (!set) {
        set = new Set();
        realtimeHandlers.set(channel, set);
      }
      set.add(handler);
      return () => {
        set?.delete(handler);
      };
    }, [channel, handler]);
  },
  useRealtimeConnectionState: () => connectionState,
  useBbNavigate: () => ({
    toThread: toThreadMock,
    openUrl: vi.fn(),
    toPluginPanel: vi.fn(),
  }),
}));

vi.mock("@/components/ui/icon", () => ({
  Icon: ({ name }: { name: string }) => <span data-testid={`icon-${name}`} aria-hidden="true" />,
}));

import {
  AgentsBar,
  LeadAgentsRow,
  formatAgentsBarHeader,
  resetLeadsStoreForTests,
} from "./AgentsBar";

const LEAD: FactoryLead = { prefix: "SF", name: "Software Factory", threadId: "thr_lead_sf" };

function makeAgent(overrides: Partial<LeadAgent> & { threadId: string }): LeadAgent {
  return {
    role: overrides.role ?? "build",
    taskKey: overrides.taskKey === undefined ? "SF-1" : overrides.taskKey,
    machineName: overrides.machineName === undefined ? "Mac Studio" : overrides.machineName,
    group: overrides.group ?? "working",
    since: overrides.since === undefined ? Date.now() - 5 * 60_000 : overrides.since,
    threadId: overrides.threadId,
  };
}

function makeResult(agents: LeadAgent[], olderFinished = 0): LeadAgentsResult {
  return {
    prefix: LEAD.prefix,
    name: LEAD.name,
    agents,
    olderFinished,
  };
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("AgentsBar header formatting", () => {
  it("formats working, needs you, failed, none working, and error states", () => {
    expect(formatAgentsBarHeader(makeResult([
      makeAgent({ threadId: "a", group: "working" }),
      makeAgent({ threadId: "b", group: "working" }),
      makeAgent({ threadId: "c", group: "working" }),
    ]), null)).toBe("Agents · 3 working");

    expect(formatAgentsBarHeader(makeResult([
      makeAgent({ threadId: "a", group: "working" }),
      makeAgent({ threadId: "b", group: "working" }),
      makeAgent({ threadId: "c", group: "working" }),
      makeAgent({ threadId: "d", group: "needs_you" }),
      makeAgent({ threadId: "e", group: "failed" }),
    ]), null)).toBe("Agents · 3 working · 1 needs you · 1 failed");

    expect(formatAgentsBarHeader(makeResult([
      makeAgent({ threadId: "a", group: "finished" }),
    ]), null)).toBe("Agents · none working");

    expect(formatAgentsBarHeader(makeResult([
      makeAgent({ threadId: "a", group: "needs_you" }),
    ]), null)).toBe("Agents · none working · 1 needs you");

    expect(formatAgentsBarHeader(makeResult([
      makeAgent({ threadId: "a", group: "failed" }),
    ]), null)).toBe("Agents · none working · 1 failed");

    expect(formatAgentsBarHeader(makeResult([
      makeAgent({ threadId: "a", group: "working" }),
    ]), "boom")).toBe("Agents · couldn't load");
  });
});

describe("LeadAgentsRow and shared Leads store", () => {
  beforeEach(() => {
    resetLeadsStoreForTests();
    realtimeHandlers.clear();
    rpcCallMock.mockReset();
    toThreadMock.mockReset();
    connectionState = "connected";
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    resetLeadsStoreForTests();
  });

  it("returns null for non-Lead threads without requesting lead_agents", async () => {
    rpcCallMock.mockImplementation(async (method: string) => {
      if (method === "factory_leads") return [LEAD];
      throw new Error(`unexpected call: ${method}`);
    });

    const { container } = render(
      <LeadAgentsRow threadId="thr_ordinary" projectId="proj_1" environment={null} />,
    );

    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith("factory_leads", null);
    });
    await flushMicrotasks();
    expect(container.firstChild).toBeNull();
    expect(rpcCallMock).toHaveBeenCalledTimes(1);
  });

  it("returns null when lead_agents answers null (e.g. archived Lead)", async () => {
    rpcCallMock.mockImplementation(async (method: string) => {
      if (method === "factory_leads") return [LEAD];
      if (method === "lead_agents") return null;
      throw new Error(`unexpected call: ${method}`);
    });

    const { container } = render(
      <LeadAgentsRow threadId={LEAD.threadId} projectId="proj_1" environment={null} />,
    );

    await waitFor(() => {
      expect(rpcCallMock).toHaveBeenCalledWith("lead_agents", { threadId: LEAD.threadId });
    });
    await flushMicrotasks();
    expect(container.firstChild).toBeNull();
  });

  it("shares one factory_leads request across three open threads and coalesces leads-changed and reconnect", async () => {
    vi.useFakeTimers();
    let resolveLeads!: (value: FactoryLead[]) => void;
    let leadsCalls = 0;
    rpcCallMock.mockImplementation((method: string) => {
      if (method === "factory_leads") {
        leadsCalls += 1;
        return new Promise<FactoryLead[]>((resolve) => {
          resolveLeads = resolve;
        });
      }
      return Promise.resolve(makeResult([]));
    });

    connectionState = "connecting";
    const view = render(
      <>
        <LeadAgentsRow threadId="thr_1" projectId="proj_1" environment={null} />
        <LeadAgentsRow threadId="thr_2" projectId="proj_1" environment={null} />
        <LeadAgentsRow threadId="thr_3" projectId="proj_1" environment={null} />
      </>,
    );

    expect(leadsCalls).toBe(1);
    await act(async () => {
      resolveLeads([LEAD]);
    });
    await flushMicrotasks();

    // Initial connecting -> connected must not trigger a reload.
    connectionState = "connected";
    view.rerender(
      <>
        <LeadAgentsRow threadId="thr_1" projectId="proj_1" environment={null} />
        <LeadAgentsRow threadId="thr_2" projectId="proj_1" environment={null} />
        <LeadAgentsRow threadId="thr_3" projectId="proj_1" environment={null} />
      </>,
    );
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(leadsCalls).toBe(1);

    // One leads-changed heard by all 3 open threads triggers exactly one request.
    act(() => {
      emitRealtime("leads-changed", { prefix: "SF" });
    });
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(leadsCalls).toBe(2);
    await act(async () => {
      resolveLeads([LEAD]);
    });
    await flushMicrotasks();

    // Reconnecting -> connected across all 3 open threads triggers exactly one request.
    connectionState = "reconnecting";
    view.rerender(
      <>
        <LeadAgentsRow threadId="thr_1" projectId="proj_1" environment={null} />
        <LeadAgentsRow threadId="thr_2" projectId="proj_1" environment={null} />
        <LeadAgentsRow threadId="thr_3" projectId="proj_1" environment={null} />
      </>,
    );
    connectionState = "connected";
    view.rerender(
      <>
        <LeadAgentsRow threadId="thr_1" projectId="proj_1" environment={null} />
        <LeadAgentsRow threadId="thr_2" projectId="proj_1" environment={null} />
        <LeadAgentsRow threadId="thr_3" projectId="proj_1" environment={null} />
      </>,
    );
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(leadsCalls).toBe(3);
    await act(async () => {
      resolveLeads([LEAD]);
    });
    await flushMicrotasks();
  });

  it("retries factory_leads on a newly mounted row only when the last load failed", async () => {
    vi.useFakeTimers();
    let calls = 0;
    rpcCallMock.mockImplementation(async (method: string) => {
      if (method === "factory_leads") {
        calls += 1;
        if (calls === 1) throw new Error("network down");
        return [LEAD];
      }
      return makeResult([]);
    });

    render(<LeadAgentsRow threadId="thr_a" projectId="proj_1" environment={null} />);
    await flushMicrotasks();
    expect(calls).toBe(1);

    // Last load failed -> mounting a new row retries.
    render(<LeadAgentsRow threadId="thr_b" projectId="proj_1" environment={null} />);
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    await flushMicrotasks();
    expect(calls).toBe(2);

    // Last load succeeded -> mounting another row does NOT refetch.
    render(<LeadAgentsRow threadId="thr_c" projectId="proj_1" environment={null} />);
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    await flushMicrotasks();
    expect(calls).toBe(2);
  });
});

describe("AgentsBar UI", () => {
  beforeEach(() => {
    resetLeadsStoreForTests();
    realtimeHandlers.clear();
    rpcCallMock.mockReset();
    toThreadMock.mockReset();
    connectionState = "connected";
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    resetLeadsStoreForTests();
  });

  it("renders counts, ordered rows, machine/time fallbacks, finished fold, and opens threads on tap", async () => {
    const now = Date.now();
    rpcCallMock.mockResolvedValue(makeResult([
      makeAgent({ threadId: "thr_wait", role: "qa", taskKey: "SF-10", machineName: "MacBook", group: "needs_you", since: now - 12 * 60_000 }),
      makeAgent({ threadId: "thr_work", role: "build", taskKey: "SF-11", machineName: "Mac Studio", group: "working", since: now - 3 * 60_000 }),
      makeAgent({ threadId: "thr_fail", role: "review1", taskKey: "SF-12", machineName: null, group: "failed", since: null }),
      makeAgent({ threadId: "thr_done", role: "plan", taskKey: "SF-9", machineName: "Linux Box", group: "finished", since: now - 65 * 60_000 }),
    ], 7));

    render(<AgentsBar lead={LEAD} />);
    const toggle = await screen.findByRole("button", { name: "Agents · 1 working · 1 needs you · 1 failed" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    // Open the bar and verify localStorage persistence.
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(window.localStorage.getItem("desvio-factory:agents-bar:SF")).toBe("open");

    const activeList = screen.getByRole("list", { name: "Active agents" });
    const buttons = within(activeList).getAllByRole("button");
    expect(buttons).toHaveLength(3);
    expect(buttons[0]).toHaveTextContent("QA");
    expect(buttons[0]).toHaveTextContent("SF-10");
    expect(buttons[0]).toHaveTextContent("Needs you");
    expect(buttons[0]).toHaveTextContent("MacBook");
    expect(buttons[0]).toHaveTextContent("12 min");

    expect(buttons[1]).toHaveTextContent("Builder");
    expect(buttons[1]).toHaveTextContent("SF-11");
    expect(buttons[1]).toHaveTextContent("Working");
    expect(buttons[1]).toHaveTextContent("Mac Studio");

    expect(buttons[2]).toHaveTextContent("Reviewer 1");
    expect(buttons[2]).toHaveTextContent("SF-12");
    expect(buttons[2]).toHaveTextContent("Failed");
    expect(buttons[2]).toHaveTextContent("—");

    // Tapping opens the thread.
    fireEvent.click(buttons[0]!);
    expect(toThreadMock).toHaveBeenCalledWith("thr_wait", { split: true });

    // Finished agents are folded behind Finished (N) where N includes olderFinished.
    const finishedToggle = screen.getByRole("button", { name: "Finished (8)" });
    expect(finishedToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("SF-9")).not.toBeInTheDocument();

    fireEvent.click(finishedToggle);
    expect(finishedToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("SF-9")).toBeInTheDocument();
    expect(screen.getByText("7 more on the Factory page")).toBeInTheDocument();
  });

  it("restores open state per factory from localStorage", async () => {
    window.localStorage.setItem("desvio-factory:agents-bar:SF", "open");
    rpcCallMock.mockResolvedValue(makeResult([]));

    render(<AgentsBar lead={LEAD} />);
    const toggle = await screen.findByRole("button", { name: "Agents · none working" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("No agents yet.")).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(window.localStorage.getItem("desvio-factory:agents-bar:SF")).toBe("closed");
  });

  it("handles failed first load and failed refresh without showing 'none working', and Retry recovers", async () => {
    vi.useFakeTimers();
    let mode: "fail1" | "ok1" | "fail2" | "ok2" = "fail1";
    rpcCallMock.mockImplementation(async () => {
      if (mode === "fail1") throw new Error("server unreachable");
      if (mode === "ok1") {
        return makeResult([
          makeAgent({ threadId: "thr_b1", role: "build", taskKey: "SF-2", group: "working", since: Date.now() - 2 * 60_000 }),
        ]);
      }
      if (mode === "fail2") throw new Error("timeout reading threads");
      return makeResult([
        makeAgent({ threadId: "thr_b2", role: "build", taskKey: "SF-3", group: "working", since: Date.now() - 60_000 }),
      ]);
    });

    render(<AgentsBar lead={LEAD} />);
    await flushMicrotasks();

    // Failed first load (closed): header says couldn't load, never none working, and Retry is offered.
    const errHeader = screen.getByRole("button", { name: "Agents · couldn't load" });
    expect(errHeader).toBeInTheDocument();
    expect(screen.queryByText(/none working/i)).not.toBeInTheDocument();

    // Open bar shows error alert + Retry.
    fireEvent.click(errHeader);
    expect(screen.getByRole("alert")).toHaveTextContent("server unreachable");

    // Retry succeeds -> shows real counts and list.
    mode = "ok1";
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flushMicrotasks();
    expect(screen.getByRole("button", { name: "Agents · 1 working" })).toBeInTheDocument();
    expect(screen.getByText("SF-2")).toBeInTheDocument();

    // Refresh fails -> keeps previous list visible, hides stale counts in header, shows alert + Retry.
    mode = "fail2";
    act(() => {
      emitRealtime("board-changed", { prefix: "SF" });
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    await flushMicrotasks();
    expect(screen.getByRole("button", { name: "Agents · couldn't load" })).toBeInTheDocument();
    expect(screen.queryByText(/1 working/)).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("timeout reading threads");
    expect(screen.getByText("SF-2")).toBeInTheDocument();

    // Retry recovers again.
    mode = "ok2";
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flushMicrotasks();
    expect(screen.getByRole("button", { name: "Agents · 1 working" })).toBeInTheDocument();
    expect(screen.getByText("SF-3")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("ignores board-changed for other prefixes and debounces its own prefix", async () => {
    vi.useFakeTimers();
    let calls = 0;
    rpcCallMock.mockImplementation(async () => {
      calls += 1;
      return makeResult([]);
    });

    render(<AgentsBar lead={LEAD} />);
    await flushMicrotasks();
    expect(calls).toBe(1);

    act(() => {
      emitRealtime("board-changed", { prefix: "OTHER" });
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(calls).toBe(1);

    act(() => {
      emitRealtime("board-changed", { prefix: "SF" });
      emitRealtime("board-changed", { prefix: "SF" });
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    await flushMicrotasks();
    expect(calls).toBe(2);
  });
});
