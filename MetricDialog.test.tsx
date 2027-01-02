import React, { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import type { Agent, BoardTask, FactoryDoctorReport } from "./server";
import { CompactViewportOverrideProvider } from "@/components/ui/hooks/use-compact-viewport";

const toThreadMock = vi.fn();
const openUrlMock = vi.fn();
const rpcCallMock = vi.fn();
const rpcClient = { call: rpcCallMock };
const sidebarThreadsState: { threads: Array<Record<string, unknown>> } = { threads: [] };
const providersState = {
  providers: [
    { id: "claude-code", displayName: "Claude Code" },
    { id: "codex", displayName: "Codex" },
  ],
};

vi.mock("@get-bb/plugin-sdk/app", () => ({
  definePluginApp: (fn: unknown) => fn,
  Markdown: ({ content }: { content: string }) => <div>{content}</div>,
  useRpc: () => rpcClient,
  useRealtime: () => undefined,
  useBbNavigate: () => ({
    toThread: toThreadMock,
    openUrl: openUrlMock,
    toPluginPanel: vi.fn(),
  }),
  experimental_useProviders: () => providersState,
  experimental_useSidebarThreads: () => ({ status: "ready", threads: sidebarThreadsState.threads, projects: [], sections: [], experimental_archived: null }),
  experimental_ProviderIcon: () => null,
  experimental_ThreadStatusGlyph: ({ indicator }: { indicator: string }) => (
    <span data-testid={`glyph-${indicator}`} aria-hidden="true" />
  ),
}));

vi.mock("@/components/ui/icon", () => ({
  Icon: ({ name }: { name: string }) => <span data-testid={`icon-${name}`} aria-hidden="true" />,
}));

import { FactoryView, Metrics, agentState, useLiveAgents } from "./app";
import {
  MetricDialog,
  buildMetricViews,
  formatElapsed,
  type MetricKey,
  type MetricLiveAgent,
  type MetricLiveThread,
} from "./MetricDialog";
import { describePendingInteraction, maskCommandSecrets } from "./pending-interaction";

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
    relayFinal: overrides.relayFinal,
    model: overrides.model,
    machine: overrides.machine,
    threadId: overrides.threadId,
  };
}

function makeThread(overrides: Partial<MetricLiveThread> & { id: string }): MetricLiveThread {
  return {
    status: overrides.status ?? "active",
    runtimeStatus: overrides.runtimeStatus ?? null,
    statusChangedAt: overrides.statusChangedAt ?? null,
    hasPendingInteraction: overrides.hasPendingInteraction ?? false,
    pendingPrompt: overrides.pendingPrompt ?? null,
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
    liveThreadsError,
    getAgentState: agentState,
  });
  const active = views.find((view) => view.key === openKey) ?? null;

  return (
    <CompactViewportOverrideProvider isCompactViewport={compact}>
      <div>
        <Metrics
          items={views}
          openMetric={openKey}
          onOpenMetric={setOpenKey}
          registerTrigger={(key, el) => {
            triggerRefs.current[key] = el;
          }}
        />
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

describe("describePendingInteraction", () => {
  it("formats real bb user_question, approval, and unknown payloads as plain shortened text", () => {
    // Single user_question (real bb schema: no title field, prompt in questions[])
    expect(
      describePendingInteraction({
        kind: "user_question",
        questions: [
          {
            id: "q1",
            prompt: "Which database should we migrate first?",
            multiSelect: false,
            allowFreeText: true,
            required: true,
          },
        ],
      }),
    ).toBe("Which database should we migrate first?");

    // Multiple user_questions
    expect(
      describePendingInteraction({
        kind: "user_question",
        questions: [
          { id: "q1", prompt: "Keep the old URL?", multiSelect: false, allowFreeText: true, required: true },
          { id: "q2", prompt: "Enable redirects?", multiSelect: false, allowFreeText: true, required: true },
        ],
      }),
    ).toBe("Keep the old URL? (+1 more)");

    // Long user_question is shortened
    const longQ = `Should we keep ${"x".repeat(200)}?`;
    const shortenedQ = describePendingInteraction({
      kind: "user_question",
      questions: [{ id: "q1", prompt: longQ, multiSelect: false, allowFreeText: true, required: true }],
    })!;
    expect(shortenedQ.length).toBeLessThanOrEqual(140);
    expect(shortenedQ.endsWith("…")).toBe(true);

    // Command approval (real bb schema)
    expect(
      describePendingInteraction({
        kind: "approval",
        subject: {
          kind: "command",
          itemId: "item_1",
          command: "npm run deploy -- --env staging",
          cwd: "/repo",
          actions: [],
          sessionGrant: null,
        },
        reason: "Deploy staging build",
        availableDecisions: ["allow_once", "allow_for_session", "deny"],
      }),
    ).toBe("Needs your approval to run a command: npm run deploy -- --env staging");

    // Long command approval is shortened AFTER masking credentials
    const longCmd = `curl -H "Authorization: Bearer super-secret-token-value" https://example.invalid/${"a".repeat(140)}`;
    const shortenedCmd = describePendingInteraction({
      kind: "approval",
      subject: { kind: "command", itemId: "i", command: longCmd, cwd: null, actions: [], sessionGrant: null },
      reason: null,
      availableDecisions: ["allow_once", "deny"],
    })!;
    expect(shortenedCmd.startsWith("Needs your approval to run a command: ")).toBe(true);
    expect(shortenedCmd).toContain("[redacted]");
    expect(shortenedCmd).not.toContain("super-secret-token-value");
    expect(shortenedCmd.endsWith("…")).toBe(true);

    // Other real approval subject kinds
    expect(
      describePendingInteraction({
        kind: "approval",
        subject: { kind: "file_change", itemId: "i", writeScope: "/repo", sessionGrant: null },
        reason: null,
        availableDecisions: ["allow_once", "deny"],
      }),
    ).toBe("Needs your approval to change files");
    expect(
      describePendingInteraction({
        kind: "approval",
        subject: {
          kind: "permission_grant",
          itemId: "i",
          toolName: "shell",
          permissions: { network: null, fileSystem: null },
        },
        reason: null,
        availableDecisions: ["allow_once", "deny"],
      }),
    ).toBe("Needs your approval for permissions (shell)");
    expect(
      describePendingInteraction({
        kind: "approval",
        subject: { kind: "plan", itemId: "i", plan: "Do step 1", planFilePath: null },
        reason: null,
        availableDecisions: ["allow_once", "deny"],
      }),
    ).toBe("Needs your approval for a plan");
    expect(
      describePendingInteraction({
        kind: "approval",
        subject: { kind: "future_kind", itemId: "i" },
        reason: null,
        availableDecisions: ["allow_once", "deny"],
      }),
    ).toBe("Needs your approval");

    // Unknown interaction kind returns null (dialog shows plain fallback)
    expect(describePendingInteraction({ kind: "unknown_future_interaction", extra: 123 })).toBeNull();
    expect(describePendingInteraction(null)).toBeNull();
  });

  it("masks authorization headers, CLI secret flags, KEY=value secrets, URL passwords, query secrets, and token prefixes", () => {
    expect(maskCommandSecrets('curl -H "Authorization: Bearer abc123" https://api.example.invalid')).toBe(
      'curl -H "Authorization: [redacted]" https://api.example.invalid',
    );
    expect(maskCommandSecrets("curl --header 'X-Api-Key: secret-val' https://api.example.invalid")).toBe(
      "curl --header 'X-Api-Key: [redacted]' https://api.example.invalid",
    );
    expect(maskCommandSecrets("cli --token tok_live_99 --password 'my secret' --api-key=key_123")).toBe(
      "cli --token [redacted] --password [redacted] --api-key=[redacted]",
    );
    expect(maskCommandSecrets("API_KEY=abc DB_PASSWORD='p w' AUTH_TOKEN=xyz node run.js")).toBe(
      "API_KEY=[redacted] DB_PASSWORD=[redacted] AUTH_TOKEN=[redacted] node run.js",
    );
    expect(maskCommandSecrets("psql postgres://admin:s3cr3t@db.example.invalid/app")).toBe(
      "psql postgres://admin:[redacted]@db.example.invalid/app",
    );
    expect(maskCommandSecrets("curl https://api.example.invalid/items?token=secret99&ok=1")).toBe(
      "curl https://api.example.invalid/items?token=[redacted]&ok=1",
    );
    expect(maskCommandSecrets("echo ghp_1234567890abcdefghij")).toBe("echo [redacted]");
    expect(maskCommandSecrets("curl -u admin:hunter2 https://api.example.invalid")).toBe(
      "curl -u admin:[redacted] https://api.example.invalid",
    );
    expect(maskCommandSecrets('curl --user "admin:hunter2" https://api.example.invalid')).toBe(
      'curl --user "admin:[redacted]" https://api.example.invalid',
    );
    expect(maskCommandSecrets('curl -H "PRIVATE-TOKEN: secret-glpat" https://gitlab.example.invalid')).toBe(
      'curl -H "PRIVATE-TOKEN: [redacted]" https://gitlab.example.invalid',
    );
    expect(maskCommandSecrets("PRIVATE-TOKEN: secret-glpat")).toBe("PRIVATE-TOKEN: [redacted]");
  });

  it("caps very long unbroken commands, reasons, and questions before masking so it returns quickly", () => {
    const hugeCommand = `echo ${"a".repeat(500_000)} | xxd -r -p > a.bin`;
    const start = performance.now();
    const result = describePendingInteraction({
      kind: "approval",
      subject: { kind: "command", itemId: "i", command: hugeCommand, cwd: null, actions: [], sessionGrant: null },
      reason: `r${"b".repeat(500_000)}`,
      availableDecisions: ["allow_once", "deny"],
    });
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(1_000);
    expect(result).toBe(`Needs your approval to run a command: echo ${"a".repeat(94)}…`);

    const qStart = performance.now();
    const qResult = describePendingInteraction({
      kind: "user_question",
      questions: [{ id: "q1", prompt: `Why ${"c".repeat(500_000)}?`, multiSelect: false, allowFreeText: true, required: true }],
    });
    expect(performance.now() - qStart).toBeLessThan(1_000);
    expect(qResult).toBe(`Why ${"c".repeat(135)}…`);
  });
});

describe("relayFinal protection in buildMetricViews", () => {
  it("never shows pendingPrompt or quietAgents text for relayFinal QA agents", () => {
    const live: MetricLiveAgent[] = [
      {
        agent: makeAgent({ threadId: "th_qa_rf", role: "qa", taskKey: "APP-1", relayFinal: true }),
        thread: makeThread({
          id: "th_qa_rf",
          status: "idle",
          hasPendingInteraction: true,
          pendingPrompt: { text: "Expected: hidden scenario S1 quote", createdAt: Date.parse("2027-01-02T10:10:00.000Z") },
          latestAttentionAt: Date.parse("2027-01-02T10:10:00.000Z"),
          displayTitle: "QA",
        }),
      },
    ];
    const doctor = makeDoctor([
      {
        threadId: "th_qa_rf",
        taskKey: "APP-1",
        role: "QA",
        state: "waiting",
        since: "2027-01-02T10:10:00.000Z",
        last: "Hidden S1 detail",
      },
    ]);
    const views = buildMetricViews({
      factory: { name: "Demo App", prefix: "APP" },
      tasks: [],
      live,
      doctor,
      getAgentState: agentState,
    });
    const attention = views.find((v) => v.key === "attention")!;
    const row = attention.rows[0];
    expect(row?.kind === "agent" && row.attentionReason).toBe("QA needs you. Open the thread to answer or approve.");
  });
});

describe("useLiveAgents merging and FactoryView refetch effects", () => {
  beforeEach(() => {
    sidebarThreadsState.threads = [];
    rpcCallMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    sidebarThreadsState.threads = [];
  });

  it("preserves statusChangedAt only when status matches and pendingPrompt only when wait matches", () => {
    const agents = [makeAgent({ threadId: "th_1", role: "lead", taskKey: null })];
    const fallback = [
      {
        id: "th_1",
        status: "idle",
        runtimeStatus: null,
        statusChangedAt: 1000,
        hasPendingInteraction: true,
        latestAttentionAt: 2000,
        pendingPrompt: { text: "First question", createdAt: 2000 },
        displayTitle: "Lead",
        indicator: "waiting-for-input" as const,
      },
    ];
    sidebarThreadsState.threads = [
      {
        id: "th_1",
        status: "idle",
        runtimeStatus: null,
        hasPendingInteraction: true,
        latestAttentionAt: 2000,
        displayTitle: "Lead",
        indicator: "waiting-for-input",
      },
    ];
    const { result, rerender } = renderHook(() => useLiveAgents(agents, fallback));
    expect(result.current[0].thread.statusChangedAt).toBe(1000);
    expect(result.current[0].thread.pendingPrompt).toEqual({ text: "First question", createdAt: 2000 });

    // Status changes idle -> active and a new wait begins: stale statusChangedAt and pendingPrompt must be cleared
    sidebarThreadsState.threads = [
      {
        id: "th_1",
        status: "active",
        runtimeStatus: null,
        hasPendingInteraction: true,
        latestAttentionAt: 3000,
        displayTitle: "Lead",
        indicator: "waiting-for-input",
      },
    ];
    rerender();
    expect(result.current[0].thread.statusChangedAt).toBeNull();
    expect(result.current[0].thread.pendingPrompt).toBeNull();
  });

  it("refetches doctor only while Need you is open and refetches board once per working-set change", async () => {
    const user = userEvent.setup();
    const factory = {
      prefix: "APP",
      name: "Demo App",
      bbProjectId: "proj_1",
      trackerProjectId: "trk_1",
      blockedLabelId: "blk_1",
      leadThreadId: "th_lead",
      tracksEnabled: true,
      holdoutsEnabled: true,
      archivedAt: null,
      bbProjectName: "Demo",
      reviewsPaused: false,
    };
    const agents = [
      makeAgent({ threadId: "th_lead", role: "lead", taskKey: null }),
      makeAgent({ threadId: "th_build", role: "build", taskKey: null }),
    ];
    const boardReply = (latestAttentionAt: number, statusChangedAt: number | null) => ({
      factory,
      agents,
      tasks: [],
      liveThreads: [
        makeThread({
          id: "th_lead",
          status: "idle",
          statusChangedAt: null,
          hasPendingInteraction: true,
          latestAttentionAt,
          pendingPrompt: { text: "Current question", createdAt: latestAttentionAt },
          displayTitle: "Lead",
        }),
        makeThread({
          id: "th_build",
          status: "active",
          statusChangedAt,
          hasPendingInteraction: false,
          latestAttentionAt: 0,
          pendingPrompt: null,
          displayTitle: "Builder",
        }),
      ],
      liveThreadsError: false,
    });
    const doctorReply = {
      boardHealth: {
        mergedPrsStillOpenTasks: [],
        inProgressWithoutLiveWorker: [],
        readyPlansAwaitingBuilder: [],
        markedNotStalled: [],
        openPrsAwaitingAction: [],
        blockedTasks: [],
        clearedBlockers: [],
        quietAgents: [],
      },
      recommendedActions: [],
      files: { agentsMd: null, constitution: null, specs: null, roadmap: null },
      detectedMode: "greenfield",
      effectiveMode: "greenfield",
    };

    rpcCallMock.mockImplementation(async (name: string) => {
      if (name === "factory_board") return boardReply(1000, 500);
      if (name === "factory_doctor") return doctorReply;
      if (name === "factory_quiet_agents") return [];
      if (name === "factory_nightly") return null;
      return null;
    });

    sidebarThreadsState.threads = [
      {
        id: "th_lead",
        status: "idle",
        runtimeStatus: null,
        hasPendingInteraction: true,
        latestAttentionAt: 1000,
        displayTitle: "Lead",
        indicator: "waiting-for-input",
      },
      {
        id: "th_build",
        status: "active",
        runtimeStatus: null,
        hasPendingInteraction: false,
        latestAttentionAt: 0,
        displayTitle: "Builder",
        indicator: "none",
      },
    ];

    const { rerender } = render(<FactoryView prefix="APP" showFactory={false} />);
    await screen.findByRole("button", { name: "1 agents working. Show details" });

    const countCalls = (name: string) => rpcCallMock.mock.calls.filter(([n]) => n === name).length;
    const doctorBefore = countCalls("factory_doctor");
    const boardBefore = countCalls("factory_board");

    // Waiting changes while dialog is CLOSED: doctor must NOT refetch
    sidebarThreadsState.threads = [
      {
        ...sidebarThreadsState.threads[0],
        latestAttentionAt: 2000,
      },
    ];
    rerender(<FactoryView prefix="APP" showFactory={false} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(countCalls("factory_doctor")).toBe(doctorBefore);

    // Opening Agents working triggers one board refetch (no loop)
    await user.click(screen.getByRole("button", { name: "1 agents working. Show details" }));
    await waitFor(() => expect(countCalls("factory_board")).toBe(boardBefore + 1));
    await new Promise((r) => setTimeout(r, 20));
    expect(countCalls("factory_board")).toBe(boardBefore + 1);
    await user.click(screen.getByRole("button", { name: "Close" }));

    // Opening Need you refetches both board and doctor
    const boardBeforeNeed = countCalls("factory_board");
    const doctorBeforeNeed = countCalls("factory_doctor");
    await user.click(screen.getByRole("button", { name: "1 need you. Show details" }));
    await waitFor(() => expect(countCalls("factory_doctor")).toBe(doctorBeforeNeed + 1));
    expect(countCalls("factory_board")).toBe(boardBeforeNeed + 1);

    // Waiting changes while Need you is OPEN: both refetch again
    sidebarThreadsState.threads = [
      {
        ...sidebarThreadsState.threads[0],
        latestAttentionAt: 3000,
      },
    ];
    rerender(<FactoryView prefix="APP" showFactory={false} />);
    await waitFor(() => expect(countCalls("factory_doctor")).toBe(doctorBeforeNeed + 2));
    expect(countCalls("factory_board")).toBe(boardBeforeNeed + 2);
  });
});

describe("buildMetricViews", () => {
  it("uses statusChangedAt as working time and sorts longest working first", () => {
    const tasks: BoardTask[] = [
      makeTask({ id: "t1", key: "APP-1", title: "Build header", column: "in_progress" }),
    ];
    const live: MetricLiveAgent[] = [
      {
        agent: makeAgent({
          threadId: "th_old_lead_recent_work",
          role: "lead",
          taskKey: null,
          createdAt: "2026-12-30T10:00:00.000Z", // 3 days old
        }),
        thread: makeThread({
          id: "th_old_lead_recent_work",
          status: "active",
          statusChangedAt: Date.parse("2027-01-02T10:14:00.000Z"), // working 1 min
          displayTitle: "Lead",
        }),
      },
      {
        agent: makeAgent({
          threadId: "th_new_build_longer_work",
          role: "build",
          taskKey: "APP-1",
          createdAt: "2027-01-02T09:50:00.000Z",
        }),
        thread: makeThread({
          id: "th_new_build_longer_work",
          status: "active",
          statusChangedAt: Date.parse("2027-01-02T10:00:00.000Z"), // working 15 min
          displayTitle: "Builder",
        }),
      },
      {
        agent: makeAgent({
          threadId: "th_no_status_changed",
          role: "qa",
          taskKey: "APP-1",
          createdAt: "2027-01-02T09:00:00.000Z",
        }),
        thread: makeThread({
          id: "th_no_status_changed",
          status: "active",
          statusChangedAt: null,
          displayTitle: "QA",
        }),
      },
    ];

    const views = buildMetricViews({
      factory: { name: "Demo App", prefix: "APP" },
      tasks,
      live,
      doctor: null,
      getAgentState: agentState,
    });
    const working = views.find((view) => view.key === "working")!;
    expect(working.count).toBe(3);
    expect(working.rows.map((r) => r.key)).toEqual([
      "th_new_build_longer_work",
      "th_old_lead_recent_work",
      "th_no_status_changed",
    ]);
    const [builderRow, leadRow, qaRow] = working.rows;
    expect(builderRow.kind === "agent" && builderRow.sinceKind).toBe("working");
    expect(leadRow.kind === "agent" && leadRow.sinceKind).toBe("working");
    expect(qaRow.kind === "agent" && qaRow.sinceKind).toBe("started");
  });

  it("ignores stale doctor waiting entries older than the current wait and uses actionable fallbacks", () => {
    const live: MetricLiveAgent[] = [
      {
        agent: makeAgent({ threadId: "th_lead", role: "lead", taskKey: null }),
        thread: makeThread({
          id: "th_lead",
          status: "idle",
          hasPendingInteraction: true,
          indicator: "waiting-for-input",
          indicatorLabel: "Thread needs user input",
          displayTitle: "Lead",
          latestAttentionAt: Date.parse("2027-01-02T10:14:00.000Z"), // new question 1 min ago
        }),
      },
      {
        agent: makeAgent({ threadId: "th_fresh", role: "qa", taskKey: "APP-2", pr: 42 }),
        thread: makeThread({
          id: "th_fresh",
          status: "idle",
          hasPendingInteraction: true,
          indicator: "waiting-for-input",
          indicatorLabel: "Thread needs user input",
          displayTitle: "QA",
          latestAttentionAt: Date.parse("2027-01-02T10:10:00.000Z"),
        }),
      },
      {
        agent: makeAgent({ threadId: "th_generic", role: "build", taskKey: null }),
        thread: makeThread({
          id: "th_generic",
          status: "idle",
          hasPendingInteraction: true,
          displayTitle: "Builder",
          latestAttentionAt: Date.parse("2027-01-02T10:12:00.000Z"),
        }),
      },
    ];
    const doctor = makeDoctor([
      {
        threadId: "th_lead",
        taskKey: null,
        role: "Lead",
        state: "waiting",
        since: "2027-01-02T09:15:00.000Z", // stale: 60 min ago, before latestAttentionAt
        last: "Merge PR #10?",
      },
      {
        threadId: "th_fresh",
        taskKey: "APP-2",
        role: "QA",
        state: "waiting",
        since: "2027-01-02T10:10:00.000Z", // matches current wait
        last: "Approve smoke test skip?",
      },
      {
        threadId: "th_generic",
        taskKey: null,
        role: "Builder",
        state: "waiting",
        since: "2027-01-02T10:12:00.000Z",
        last: "a question",
      },
    ]);

    const views = buildMetricViews({
      factory: { name: "Demo App", prefix: "APP" },
      tasks: [],
      live,
      doctor,
      getAgentState: agentState,
    });
    const attention = views.find((view) => view.key === "attention")!;
    const leadRow = attention.rows.find((r) => r.key === "th_lead");
    const freshRow = attention.rows.find((r) => r.key === "th_fresh");
    const genericRow = attention.rows.find((r) => r.key === "th_generic");

    expect(leadRow?.kind === "agent" && leadRow.attentionReason).toBe("Open the thread to answer or approve");
    expect(leadRow?.kind === "agent" && leadRow.sinceMs).toBe(Date.parse("2027-01-02T10:14:00.000Z"));
    expect(freshRow?.kind === "agent" && freshRow.attentionReason).toBe("Waiting for your answer: Approve smoke test skip?");
    // When pendingPrompt is null (e.g. reading the pending interaction failed) and quietAgents only says "a question",
    // it may be an approval rather than a question.
    expect(genericRow?.kind === "agent" && genericRow.attentionReason).toBe("Open the thread to answer or approve");
  });

  it("in-flight excludes factory-started roles and prefers working, then waiting, then newest with state", () => {
    const tasks: BoardTask[] = [
      makeTask({ id: "t1", key: "APP-1", title: "Shadow active", column: "in_review" }),
      makeTask({
        id: "t2",
        key: "APP-2",
        title: "Waiting QA",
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
      makeTask({ id: "t3", key: "APP-3", title: "All idle", column: "in_progress" }),
      makeTask({ id: "t4", key: "APP-4", title: "Only factory-started", column: "in_review" }),
      makeTask({ id: "t5", key: "APP-5", title: "Blocked item", column: "blocked" }),
      makeTask({ id: "t6", key: "APP-6", title: "Done item", column: "done" }),
    ];

    const live: MetricLiveAgent[] = [
      {
        agent: makeAgent({ threadId: "th_build", role: "build", taskKey: "APP-1", createdAt: "2027-01-02T08:00:00.000Z" }),
        thread: makeThread({ id: "th_build", status: "active", displayTitle: "Builder" }),
      },
      {
        agent: makeAgent({ threadId: "th_shadow", role: "shadow", taskKey: "APP-1", createdAt: "2027-01-02T09:50:00.000Z" }),
        thread: makeThread({ id: "th_shadow", status: "active", displayTitle: "Shadow" }),
      },
      {
        agent: makeAgent({ threadId: "th_risk", role: "risk", taskKey: "APP-1", createdAt: "2027-01-02T09:55:00.000Z" }),
        thread: makeThread({ id: "th_risk", status: "active", displayTitle: "Risk" }),
      },
      {
        agent: makeAgent({ threadId: "th_qa_wait", role: "qa", taskKey: "APP-2", pr: 42, createdAt: "2027-01-02T09:10:00.000Z" }),
        thread: makeThread({ id: "th_qa_wait", status: "idle", hasPendingInteraction: true, indicator: "waiting-for-input", displayTitle: "QA" }),
      },
      {
        agent: makeAgent({ threadId: "th_rev_idle", role: "review2", taskKey: "APP-2", createdAt: "2027-01-02T09:40:00.000Z" }),
        thread: makeThread({ id: "th_rev_idle", status: "idle", displayTitle: "Reviewer 2" }),
      },
      {
        agent: makeAgent({ threadId: "th_r1", role: "review1", taskKey: "APP-3", createdAt: "2027-01-02T09:00:00.000Z" }),
        thread: makeThread({ id: "th_r1", status: "idle", displayTitle: "R1" }),
      },
      {
        agent: makeAgent({ threadId: "th_r2", role: "review2", taskKey: "APP-3", createdAt: "2027-01-02T09:30:00.000Z" }),
        thread: makeThread({ id: "th_r2", status: "idle", indicator: "unread-success", displayTitle: "R2" }),
      },
      {
        agent: makeAgent({ threadId: "th_only_shadow", role: "shadow", taskKey: "APP-4", createdAt: "2027-01-02T09:30:00.000Z" }),
        thread: makeThread({ id: "th_only_shadow", status: "active", displayTitle: "Shadow only" }),
      },
    ];

    const views = buildMetricViews({
      factory: { name: "Demo App", prefix: "APP" },
      tasks,
      live,
      doctor: null,
      getAgentState: agentState,
    });
    const byKey = Object.fromEntries(views.map((view) => [view.key, view]));

    const app1 = byKey.in_flight.rows.find((row) => row.key === "t1");
    expect(app1?.target).toEqual({ kind: "thread", threadId: "th_build", note: "Opens Builder thread (working)" });
    expect(app1?.kind === "task" && app1.agentSummary).toBe("Builder (working)");

    const app2 = byKey.in_flight.rows.find((row) => row.key === "t2");
    expect(app2?.target).toEqual({ kind: "thread", threadId: "th_qa_wait", note: "Opens QA thread (needs you)" });
    expect(app2?.kind === "task" && app2.agentSummary).toBe("QA (needs you · 2 threads)");

    const app3 = byKey.in_flight.rows.find((row) => row.key === "t3");
    expect(app3?.target).toEqual({ kind: "thread", threadId: "th_r2", note: "Opens Reviewer 2 thread (newest)" });
    expect(app3?.kind === "task" && app3.agentSummary).toBe("Reviewer 2 (finished · newest of 2 threads)");

    const app4 = byKey.in_flight.rows.find((row) => row.key === "t4");
    expect(app4?.target).toEqual({ kind: "task", taskId: "t4", note: "No active thread · opens task" });
    expect(app4?.kind === "task" && app4.agentSummary).toBe("No active agent");

    expect(byKey.blocked.count).toBe(1);
    expect(byKey.blocked.rows).toHaveLength(0);
    expect(byKey.done.count).toBe(1);
    expect(byKey.done.rows).toHaveLength(0);
  });
});

describe("Metrics + MetricDialog", () => {
  beforeEach(() => {
    toThreadMock.mockReset();
    openUrlMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("renders real Metrics buttons, shows working for / waiting for durations, hides/shows factory name, and restores focus", async () => {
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
          createdAt: "2027-01-01T10:00:00.000Z", // created yesterday
          machine: { id: "m1", name: "worker-1", platform: "linux", why: "pool" },
        }),
        thread: makeThread({
          id: "th_b",
          status: "active",
          statusChangedAt: Date.parse("2027-01-02T10:00:00.000Z"), // working for 15 min
          displayTitle: "Builder thread",
        }),
      },
      {
        agent: makeAgent({
          threadId: "th_w",
          role: "lead",
          taskKey: null,
          providerId: "codex",
          createdAt: "2027-01-01T09:00:00.000Z",
        }),
        thread: makeThread({
          id: "th_w",
          status: "idle",
          hasPendingInteraction: true,
          latestAttentionAt: Date.parse("2027-01-02T10:10:00.000Z"), // waiting for 5 min
          displayTitle: "Lead thread",
        }),
      },
    ];

    const { rerender } = render(<TestHarness tasks={tasks} live={live} showFactory={false} />);

    // Blocked and done stay non-button spans
    expect(screen.queryByRole("button", { name: /blocked/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /done/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "1 agents working. Show details" }));
    const dialog = screen.getByRole("dialog", { name: /Agents working/ });
    expect(within(dialog).getByText("Builder")).toBeInTheDocument();
    expect(within(dialog).getByText("APP-1")).toBeInTheDocument();
    expect(within(dialog).getByText("Ship dialog")).toBeInTheDocument();
    expect(within(dialog).getByText("worker-1")).toBeInTheDocument();
    expect(within(dialog).getByText(/Claude Code · claude-sonnet-4/)).toBeInTheDocument();
    expect(within(dialog).getByText("working for 15 min")).toBeInTheDocument();
    expect(within(dialog).queryByText("Demo App (APP)")).not.toBeInTheDocument();

    rerender(<TestHarness tasks={tasks} live={live} showFactory={true} />);
    expect(within(dialog).getByText("Demo App (APP)")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "1 agents working. Show details" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "1 need you. Show details" }));
    const needDialog = screen.getByRole("dialog", { name: /Need you/ });
    expect(within(needDialog).getByText("Open the thread to answer or approve")).toBeInTheDocument();
    expect(within(needDialog).getByText("waiting for 5 min")).toBeInTheDocument();
    expect(within(needDialog).getByText("Demo App (APP)")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "1 need you. Show details" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "1 in flight. Show details" }));
    const flightDialog = screen.getByRole("dialog", { name: /In flight/ });
    expect(within(flightDialog).getByText("APP-1")).toBeInTheDocument();
    expect(within(flightDialog).getByText("In progress")).toBeInTheDocument();
    expect(within(flightDialog).getByText("Builder (working)")).toBeInTheDocument();
    expect(within(flightDialog).getByText("Opens Builder thread (working)")).toBeInTheDocument();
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

  it("shows error alerts when live threads or board data cannot be read and marks in-flight agent status unknown", async () => {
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
    expect(screen.getByText("Agent status unknown")).toBeInTheDocument();
    expect(screen.getByText("Agent status unknown · opens task")).toBeInTheDocument();
    expect(screen.queryByText("No active agent")).not.toBeInTheDocument();
    expect(screen.queryByText("No active thread · opens task")).not.toBeInTheDocument();
  });

  it("passes liveThreadsError through buildMetricViews to in-flight rows and renders pendingPrompt as plain text", async () => {
    const user = userEvent.setup();
    const live: MetricLiveAgent[] = [
      {
        agent: makeAgent({ threadId: "th_cmd", role: "build", taskKey: null }),
        thread: makeThread({
          id: "th_cmd",
          status: "idle",
          hasPendingInteraction: true,
          pendingPrompt: {
            text: "Needs your approval to run a command: echo <img src=x onerror=alert(1)>",
            createdAt: Date.parse("2027-01-02T10:09:00.000Z"),
          },
          latestAttentionAt: Date.parse("2027-01-02T10:09:00.000Z"),
          displayTitle: "Builder",
        }),
      },
    ];
    render(<TestHarness tasks={[]} live={live} />);
    await user.click(screen.getByRole("button", { name: "1 need you. Show details" }));
    const dialog = screen.getByRole("dialog", { name: /Need you/ });
    expect(within(dialog).getByText("Needs your approval to run a command: echo <img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(dialog.querySelector("img")).toBeNull();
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
