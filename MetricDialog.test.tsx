import React, { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import type { Agent, BoardTask, FactoryDoctorReport } from "./server";
import { CompactViewportOverrideProvider } from "@/components/ui/hooks/use-compact-viewport";

const toThreadMock = vi.fn();
const openUrlMock = vi.fn();
const providersState = {
  providers: [
    { id: "claude-code", displayName: "Claude Code" },
    { id: "codex", displayName: "Codex" },
  ],
};

vi.mock("@get-bb/plugin-sdk/app", () => ({
  useBbNavigate: () => ({
    toThread: toThreadMock,
    openUrl: openUrlMock,
  }),
  experimental_useProviders: () => providersState,
  experimental_ThreadStatusGlyph: ({ indicator }: { indicator: string }) => (
    <span data-testid={`glyph-${indicator}`} aria-hidden="true" />
  ),
}));

vi.mock("@/components/ui/icon", () => ({
  Icon: ({ name }: { name: string }) => <span data-testid={`icon-${name}`} aria-hidden="true" />,
}));

import {
  CLICKABLE_METRICS,
  MetricDialog,
  buildMetricViews,
  formatElapsed,
  type MetricAgentState,
  type MetricKey,
  type MetricLiveAgent,
  type MetricLiveThread,
} from "./MetricDialog";

function testAgentState(thread: MetricLiveThread): MetricAgentState {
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

function makeTask(overrides: Partial<BoardTask> = {}): BoardTask {
  return {
    id: overrides.id ?? "task_1",
    key: overrides.key ?? "APP-1",
    title: overrides.title ?? "Sample task",
    status: overrides.status ?? "in_progress",
    column: overrides.column ?? "in_progress",
    priority: overrides.priority ?? "medium",
    updatedAt: overrides.updatedAt ?? "2027-01-02T10:00:00.000Z",
    pr: overrides.pr ?? null,
    track: overrides.track ?? null,
    exploration: overrides.exploration ?? null,
    closeAdvice: overrides.closeAdvice ?? null,
    design: overrides.design ?? null,
    personQuestions: overrides.personQuestions ?? [],
    holdouts: overrides.holdouts ?? null,
  };
}

function makeAgent(overrides: Partial<Agent> & { threadId: string }): Agent {
  return {
    role: overrides.role ?? "build",
    taskKey: overrides.taskKey === undefined ? "APP-1" : overrides.taskKey,
    providerId: overrides.providerId ?? "claude-code",
    createdAt: overrides.createdAt ?? "2027-01-02T10:00:00.000Z",
    pr: overrides.pr ?? null,
    model: overrides.model,
    machine: overrides.machine,
    threadId: overrides.threadId,
  };
}

function makeThread(overrides: Partial<MetricLiveThread> & { id: string }): MetricLiveThread {
  return {
    status: overrides.status ?? "active",
    runtimeStatus: overrides.runtimeStatus ?? null,
    hasPendingInteraction: overrides.hasPendingInteraction ?? false,
    displayTitle: overrides.displayTitle ?? "Agent thread",
    latestAttentionAt: overrides.latestAttentionAt ?? 0,
    indicator: overrides.indicator ?? "none",
    indicatorLabel: overrides.indicatorLabel,
    host: overrides.host,
    createdAt: overrides.createdAt,
    updatedAt: overrides.updatedAt,
    id: overrides.id,
  };
}

function makeDoctor(quietAgents: FactoryDoctorReport["boardHealth"]["quietAgents"]): FactoryDoctorReport {
  return {
    boardHealth: { quietAgents },
  } as unknown as FactoryDoctorReport;
}

function TestHarness({
  tasks,
  live,
  doctor = null,
  showFactory = false,
  liveThreadsError = false,
  boardError = null,
  compact = false,
  initialOpen = null,
  onOpenTask = vi.fn(),
}: {
  tasks: BoardTask[];
  live: MetricLiveAgent[];
  doctor?: FactoryDoctorReport | null;
  showFactory?: boolean;
  liveThreadsError?: boolean;
  boardError?: string | null;
  compact?: boolean;
  initialOpen?: MetricKey | null;
  onOpenTask?: (taskId: string) => void;
}) {
  const [openKey, setOpenKey] = useState<MetricKey | null>(initialOpen);
  const triggerRefs = useRef<Partial<Record<MetricKey, HTMLButtonElement | null>>>({});
  const views = buildMetricViews({
    factory: { name: "Demo App", prefix: "APP" },
    tasks,
    live,
    doctor,
    getAgentState: testAgentState,
  });
  const active = views.find((view) => view.key === openKey) ?? null;

  return (
    <CompactViewportOverrideProvider isCompactViewport={compact}>
      <div>
        {views.map((view) =>
          CLICKABLE_METRICS.has(view.key) ? (
            <button
              key={view.key}
              ref={(el) => {
                triggerRefs.current[view.key] = el;
              }}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={openKey === view.key}
              aria-label={`${view.count} ${view.label}. Show details`}
              onClick={() => setOpenKey(view.key)}
            >
              {view.count} {view.label}
            </button>
          ) : (
            <span key={view.key}>
              {view.count} {view.label}
            </span>
          ),
        )}
        <MetricDialog
          metric={active}
          showFactory={showFactory}
          liveThreadsError={liveThreadsError}
          boardError={boardError}
          onOpenTask={onOpenTask}
          onClose={() => setOpenKey(null)}
          getTriggerElement={(key) => triggerRefs.current[key] ?? null}
        />
      </div>
    </CompactViewportOverrideProvider>
  );
}

describe("formatElapsed", () => {
  it("formats durations cleanly", () => {
    expect(formatElapsed(-500)).toBe("<1 min");
    expect(formatElapsed(30_000)).toBe("<1 min");
    expect(formatElapsed(5 * 60_000)).toBe("5 min");
    expect(formatElapsed(60 * 60_000)).toBe("1 h");
    expect(formatElapsed(135 * 60_000)).toBe("2 h 15 min");
    expect(formatElapsed(24 * 60 * 60_000)).toBe("1 d");
    expect(formatElapsed(51 * 60 * 60_000)).toBe("2 d 3 h");
  });
});

describe("buildMetricViews", () => {
  it("builds consistent counts and rows for all metrics", () => {
    const tasks: BoardTask[] = [
      makeTask({ id: "t1", key: "APP-1", title: "Build header", column: "in_progress" }),
      makeTask({
        id: "t2",
        key: "APP-2",
        title: "Review footer",
        column: "in_review",
        pr: {
          number: 42,
          url: "https://example.invalid/pr/42",
          state: "open",
          isDraft: true,
          checks: [],
          scan: null,
          scanOlderSha: null,
          risk: null,
        } as unknown as BoardTask["pr"],
      }),
      makeTask({ id: "t3", key: "APP-3", title: "No agents here", column: "in_progress" }),
      makeTask({ id: "t4", key: "APP-4", title: "Blocked item", column: "blocked" }),
      makeTask({ id: "t5", key: "APP-5", title: "Done item", column: "done" }),
    ];

    const live: MetricLiveAgent[] = [
      {
        agent: makeAgent({
          threadId: "th_old_build",
          role: "build",
          taskKey: "APP-1",
          providerId: "claude-code",
          model: "sonnet-4",
          createdAt: "2027-01-02T09:00:00.000Z",
          machine: { id: "m1", name: "linux-box", platform: "linux", why: "default" },
        }),
        thread: makeThread({ id: "th_old_build", status: "active", displayTitle: "Builder APP-1" }),
      },
      {
        agent: makeAgent({
          threadId: "th_lead",
          role: "lead",
          taskKey: null,
          providerId: "codex",
          createdAt: "2027-01-02T08:00:00.000Z",
        }),
        thread: makeThread({
          id: "th_lead",
          status: "idle",
          hasPendingInteraction: true,
          indicator: "waiting-for-input",
          displayTitle: "Factory Lead",
          latestAttentionAt: Date.parse("2027-01-02T09:50:00.000Z"),
          host: { id: "m2", name: "studio" },
        }),
      },
      {
        agent: makeAgent({
          threadId: "th_qa_wait",
          role: "qa",
          taskKey: "APP-2",
          pr: 42,
          providerId: "codex",
          createdAt: "2027-01-02T09:30:00.000Z",
        }),
        thread: makeThread({
          id: "th_qa_wait",
          status: "idle",
          hasPendingInteraction: true,
          indicator: "waiting-for-input",
          indicatorLabel: "Thread needs user input",
          displayTitle: "QA APP-2",
        }),
      },
      {
        agent: makeAgent({
          threadId: "th_rev_idle_old",
          role: "review1",
          taskKey: "APP-2",
          createdAt: "2027-01-02T09:10:00.000Z",
        }),
        thread: makeThread({ id: "th_rev_idle_old", status: "idle", displayTitle: "Reviewer 1 APP-2" }),
      },
      {
        agent: makeAgent({
          threadId: "th_rev_idle_new",
          role: "review2",
          taskKey: "APP-2",
          createdAt: "2027-01-02T09:40:00.000Z",
        }),
        thread: makeThread({ id: "th_rev_idle_new", status: "idle", displayTitle: "Reviewer 2 APP-2" }),
      },
    ];

    const doctor = makeDoctor([
      {
        threadId: "th_lead",
        taskKey: null,
        role: "Lead",
        state: "waiting",
        since: "2027-01-02T09:50:00.000Z",
        last: "Approve merge card for PR #42",
      },
    ]);

    const views = buildMetricViews({
      factory: { name: "Demo App", prefix: "APP" },
      tasks,
      live,
      doctor,
      getAgentState: testAgentState,
    });
    const byKey = Object.fromEntries(views.map((view) => [view.key, view]));

    expect(byKey.working.count).toBe(1);
    expect(byKey.working.rows).toHaveLength(1);
    const workingRow = byKey.working.rows[0];
    expect(workingRow.kind).toBe("agent");
    if (workingRow.kind === "agent") {
      expect(workingRow.roleLabel).toBe("Builder");
      expect(workingRow.taskKey).toBe("APP-1");
      expect(workingRow.taskTitle).toBe("Build header");
      expect(workingRow.machineName).toBe("linux-box");
      expect(workingRow.model).toBe("sonnet-4");
      expect(workingRow.target).toEqual({ kind: "thread", threadId: "th_old_build", note: "Opens thread" });
    }

    expect(byKey.attention.count).toBe(2);
    expect(byKey.attention.rows).toHaveLength(2);
    const leadWait = byKey.attention.rows.find((row) => row.key === "th_lead");
    expect(leadWait?.kind).toBe("agent");
    if (leadWait?.kind === "agent") {
      expect(leadWait.attentionReason).toBe("Waiting for your answer: Approve merge card for PR #42");
      expect(leadWait.machineName).toBe("studio");
    }
    const qaWait = byKey.attention.rows.find((row) => row.key === "th_qa_wait");
    expect(qaWait?.kind).toBe("agent");
    if (qaWait?.kind === "agent") {
      expect(qaWait.prNumber).toBe(42);
      expect(qaWait.attentionReason).toBe("Thread needs user input");
    }

    expect(byKey.in_flight.count).toBe(3);
    expect(byKey.in_flight.rows).toHaveLength(3);
    const app1 = byKey.in_flight.rows.find((row) => row.key === "t1");
    expect(app1?.target).toEqual({
      kind: "thread",
      threadId: "th_old_build",
      note: "Opens Builder thread",
    });
    const app2 = byKey.in_flight.rows.find((row) => row.key === "t2");
    expect(app2?.target).toEqual({
      kind: "thread",
      threadId: "th_rev_idle_new",
      note: "Opens Reviewer 2 thread (newest)",
    });
    const app3 = byKey.in_flight.rows.find((row) => row.key === "t3");
    expect(app3?.target).toEqual({
      kind: "task",
      taskId: "t3",
      note: "No active thread · opens task",
    });

    expect(byKey.blocked.count).toBe(1);
    expect(byKey.done.count).toBe(1);
  });

  it("prefers a working agent over a newer idle agent on in-flight tasks", () => {
    const tasks = [makeTask({ id: "t1", key: "APP-1", title: "Work", column: "in_progress" })];
    const live: MetricLiveAgent[] = [
      {
        agent: makeAgent({ threadId: "th_work", role: "build", taskKey: "APP-1", createdAt: "2027-01-02T08:00:00.000Z" }),
        thread: makeThread({ id: "th_work", status: "active", displayTitle: "Builder" }),
      },
      {
        agent: makeAgent({ threadId: "th_idle", role: "qa", taskKey: "APP-1", createdAt: "2027-01-02T10:00:00.000Z" }),
        thread: makeThread({ id: "th_idle", status: "idle", displayTitle: "QA" }),
      },
    ];
    const views = buildMetricViews({
      factory: { name: "Demo App", prefix: "APP" },
      tasks,
      live,
      doctor: null,
      getAgentState: testAgentState,
    });
    const inFlight = views.find((view) => view.key === "in_flight")!;
    expect(inFlight.rows[0].target).toEqual({
      kind: "thread",
      threadId: "th_work",
      note: "Opens Builder thread (working now)",
    });
  });

  it("uses plain fallback wording when quietAgents says 'a question' or has no entry", () => {
    const live: MetricLiveAgent[] = [
      {
        agent: makeAgent({ threadId: "th_q", role: "build", taskKey: null }),
        thread: makeThread({ id: "th_q", status: "idle", hasPendingInteraction: true, displayTitle: "Q" }),
      },
      {
        agent: makeAgent({ threadId: "th_i", role: "qa", taskKey: null }),
        thread: makeThread({ id: "th_i", status: "idle", hasPendingInteraction: false, indicator: "waiting-for-input", displayTitle: "I" }),
      },
    ];
    const doctor = makeDoctor([
      { threadId: "th_q", taskKey: null, role: "Builder", state: "waiting", since: "2027-01-02T09:50:00.000Z", last: "a question" },
    ]);
    const views = buildMetricViews({
      factory: { name: "Demo", prefix: "APP" },
      tasks: [],
      live,
      doctor,
      getAgentState: testAgentState,
    });
    const attention = views.find((view) => view.key === "attention")!;
    const qRow = attention.rows.find((row) => row.key === "th_q");
    const iRow = attention.rows.find((row) => row.key === "th_i");
    expect(qRow?.kind === "agent" && qRow.attentionReason).toBe("Waiting for your answer to a question");
    expect(iRow?.kind === "agent" && iRow.attentionReason).toBe("Waiting for your input");
  });
});

describe("MetricDialog", () => {
  beforeEach(() => {
    toThreadMock.mockReset();
    openUrlMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("opens all three lists, shows expected details, and hides/shows factory name based on showFactory", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2027-01-02T10:15:00.000Z"));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

    const tasks = [makeTask({ id: "t1", key: "APP-1", title: "Ship dialog", column: "in_progress" })];
    const live: MetricLiveAgent[] = [
      {
        agent: makeAgent({
          threadId: "th_b",
          role: "build",
          taskKey: "APP-1",
          providerId: "claude-code",
          model: "claude-sonnet-4",
          createdAt: "2027-01-02T10:00:00.000Z",
          machine: { id: "m1", name: "worker-1", platform: "linux", why: "pool" },
        }),
        thread: makeThread({ id: "th_b", status: "active", displayTitle: "Builder thread" }),
      },
      {
        agent: makeAgent({
          threadId: "th_w",
          role: "lead",
          taskKey: null,
          providerId: "codex",
          createdAt: "2027-01-02T09:00:00.000Z",
        }),
        thread: makeThread({ id: "th_w", status: "idle", hasPendingInteraction: true, displayTitle: "Lead thread" }),
      },
    ];

    const { rerender } = render(<TestHarness tasks={tasks} live={live} showFactory={false} />);

    await user.click(screen.getByRole("button", { name: "1 agents working. Show details" }));
    const dialog = screen.getByRole("dialog", { name: /Agents working/ });
    expect(within(dialog).getByText("Builder")).toBeInTheDocument();
    expect(within(dialog).getByText("APP-1")).toBeInTheDocument();
    expect(within(dialog).getByText("Ship dialog")).toBeInTheDocument();
    expect(within(dialog).getByText("worker-1")).toBeInTheDocument();
    expect(within(dialog).getByText(/Claude Code · claude-sonnet-4/)).toBeInTheDocument();
    expect(within(dialog).getByText(/started 15 min ago/)).toBeInTheDocument();
    expect(within(dialog).queryByText("Demo App (APP)")).not.toBeInTheDocument();

    rerender(<TestHarness tasks={tasks} live={live} showFactory={true} />);
    expect(within(dialog).getByText("Demo App (APP)")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "1 agents working. Show details" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "1 need you. Show details" }));
    const needDialog = screen.getByRole("dialog", { name: /Need you/ });
    expect(within(needDialog).getByText("Waiting for your approval or answer")).toBeInTheDocument();
    expect(within(needDialog).getByText("Demo App (APP)")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "1 need you. Show details" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "1 in flight. Show details" }));
    const flightDialog = screen.getByRole("dialog", { name: /In flight/ });
    expect(within(flightDialog).getByText("APP-1")).toBeInTheDocument();
    expect(within(flightDialog).getByText("In progress")).toBeInTheDocument();
    expect(within(flightDialog).getByText("Opens Builder thread")).toBeInTheDocument();
  });

  it("shows short empty messages when count is zero", async () => {
    const user = userEvent.setup();
    render(<TestHarness tasks={[]} live={[]} />);

    await user.click(screen.getByRole("button", { name: "0 agents working. Show details" }));
    expect(screen.getByRole("status")).toHaveTextContent("No agents are working right now.");
    await user.click(screen.getByRole("button", { name: "Close" }));

    await user.click(screen.getByRole("button", { name: "0 need you. Show details" }));
    expect(screen.getByRole("status")).toHaveTextContent("Nothing needs you right now.");
    await user.click(screen.getByRole("button", { name: "Close" }));

    await user.click(screen.getByRole("button", { name: "0 in flight. Show details" }));
    expect(screen.getByRole("status")).toHaveTextContent("No tasks are in progress or in review.");
  });

  it("shows error alerts when live threads or board data cannot be read", async () => {
    const user = userEvent.setup();
    const tasks = [makeTask({ id: "t1", key: "APP-1", title: "Live task", column: "in_progress" })];
    render(
      <TestHarness
        tasks={tasks}
        live={[]}
        liveThreadsError={true}
        boardError="network down"
      />,
    );

    await user.click(screen.getByRole("button", { name: "0 agents working. Show details" }));
    expect(screen.getByText(/Could not read live agent status, so this list may be incomplete or unavailable/)).toBeInTheDocument();
    expect(screen.getByText(/Could not read the latest board data: network down/)).toBeInTheDocument();
    expect(screen.queryByText("No agents are working right now.")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));

    await user.click(screen.getByRole("button", { name: "1 in flight. Show details" }));
    expect(screen.getByText(/Could not read live agent status, so active agent threads may be missing/)).toBeInTheDocument();
    expect(screen.getByText("APP-1")).toBeInTheDocument();
  });

  it("opens the thread on row click and falls back to opening the task when there is no thread", async () => {
    const user = userEvent.setup();
    const onOpenTask = vi.fn();
    const tasks = [
      makeTask({ id: "t1", key: "APP-1", title: "With thread", column: "in_progress" }),
      makeTask({ id: "t2", key: "APP-2", title: "Without thread", column: "in_review" }),
    ];
    const live: MetricLiveAgent[] = [
      {
        agent: makeAgent({ threadId: "th_1", role: "build", taskKey: "APP-1" }),
        thread: makeThread({ id: "th_1", status: "active", displayTitle: "Builder" }),
      },
    ];

    render(<TestHarness tasks={tasks} live={live} onOpenTask={onOpenTask} />);

    await user.click(screen.getByRole("button", { name: "2 in flight. Show details" }));
    await user.click(screen.getByRole("button", { name: /APP-1/ }));
    expect(toThreadMock).toHaveBeenCalledWith("th_1", { split: true });
    expect(onOpenTask).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "2 in flight. Show details" }));
    await user.click(screen.getByRole("button", { name: /APP-2/ }));
    expect(onOpenTask).toHaveBeenCalledWith("t2");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("updates the open dialog live when data changes", async () => {
    const user = userEvent.setup();
    const first: MetricLiveAgent[] = [
      {
        agent: makeAgent({ threadId: "th_1", role: "build", taskKey: null }),
        thread: makeThread({ id: "th_1", status: "active", displayTitle: "First agent" }),
      },
    ];
    const { rerender } = render(<TestHarness tasks={[]} live={first} />);

    await user.click(screen.getByRole("button", { name: "1 agents working. Show details" }));
    expect(screen.getByText("First agent")).toBeInTheDocument();

    const second: MetricLiveAgent[] = [
      ...first,
      {
        agent: makeAgent({ threadId: "th_2", role: "qa", taskKey: null }),
        thread: makeThread({ id: "th_2", status: "active", displayTitle: "Second agent" }),
      },
    ];
    rerender(<TestHarness tasks={[]} live={second} />);
    expect(screen.getByText("Second agent")).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).getByText("2")).toBeInTheDocument();

    rerender(<TestHarness tasks={[]} live={[]} />);
    expect(screen.getByRole("status")).toHaveTextContent("No agents are working right now.");
  });

  it("works in compact phone drawer mode with close button, Escape, and focus return", async () => {
    const user = userEvent.setup();
    const live: MetricLiveAgent[] = [
      {
        agent: makeAgent({ threadId: "th_1", role: "build", taskKey: null }),
        thread: makeThread({ id: "th_1", status: "active", displayTitle: "Phone builder" }),
      },
    ];
    render(<TestHarness tasks={[]} live={live} compact={true} />);

    const trigger = screen.getByRole("button", { name: "1 agents working. Show details" });
    await user.click(trigger);

    const dialog = await screen.findByRole("dialog", { name: /Agents working/ });
    await waitFor(() => expect(within(dialog).getByText("Phone builder")).toBeInTheDocument());

    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());

    await user.click(trigger);
    await screen.findByRole("dialog", { name: /Agents working/ });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});
