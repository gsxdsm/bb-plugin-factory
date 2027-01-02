import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOW, dayFixture, overviewFixture, quotaFixture } from "./overview-fixture";
import type { OverviewNow } from "./overview-rpc";
import { buildOverviewSubPath, parseFactorySubPath } from "./settings-page-helpers";

const call = vi.fn();
const rpc = { call };
const navigate = { toThread: vi.fn(), openUrl: vi.fn(() => true), toPluginPanel: vi.fn() };
let changed: (() => void)[] = [];
vi.mock("@get-bb/plugin-sdk/app", () => ({
  useRpc: () => rpc,
  useBbNavigate: () => navigate,
  useRealtime: (_event: string, handler: () => void) => {
    const latest = React.useRef(handler);
    latest.current = handler;
    React.useEffect(() => {
      const run = () => latest.current();
      changed.push(run);
      return () => { changed = changed.filter((entry) => entry !== run); };
    }, []);
  },
}));
vi.mock("@/components/ui/icon", () => ({ Icon: () => <span aria-hidden="true" /> }));

import { OverviewPage, lastView } from "./OverviewPage";

let answers: Record<string, (input: unknown) => unknown>;
const openBoard = vi.fn();
function Host({ path = "overview/needs", filter: initial = null }: { path?: string; filter?: string | null }) {
  const [route, setRoute] = useState(path);
  const [filter, setFilter] = useState<string | null>(initial);
  const parsed = parseFactorySubPath(route);
  if (parsed.kind !== "overview") throw new Error("not the overview");
  const open = React.useCallback((view: Parameters<typeof buildOverviewSubPath>[0], day: string | null) => setRoute(buildOverviewSubPath(view, day)), []);
  return (
    <>
      <output data-testid="route">{route}</output>
      <OverviewPage view={parsed.view ?? lastView()} day={parsed.day} filter={filter} onFilter={setFilter} onOpen={open} onOpenBoard={openBoard} renderTask={(id, close) => <div data-testid="task">{id}<button type="button" onClick={close}>Close task</button></div>} />
    </>
  );
}
const show = async (props: React.ComponentProps<typeof Host> = {}) => {
  render(<Host {...props} />);
  await screen.findAllByRole("button", { name: /New task/ });
  await act(async () => undefined);
};
const calls = (method: string) => call.mock.calls.filter(([name]) => name === method);
const route = () => screen.getByTestId("route").textContent;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  window.localStorage.clear();
  changed = [];
  answers = {
    factory_overview: () => overviewFixture(), factory_overview_day: () => dayFixture(), factory_overview_quota: () => quotaFixture(),
    task_start: () => ({ ok: true }), task_resume: () => ({ leadTold: true }), task_report_decided: () => ({ ok: true }),
  };
  call.mockReset().mockImplementation(async (name: string, input: unknown) => answers[name]!(input));
  navigate.toThread.mockReset();
  navigate.openUrl.mockReset().mockReturnValue(true);
  openBoard.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("numbers and their lists", () => {
  const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
  const numberIn = (name: string) => {
    const match = /: (\d+)(?: merged)?$/.exec(name) ?? /^(?:all )?(\d+|[a-z]+)/i.exec(name);
    const word = match?.[1]?.toLowerCase() ?? "";
    return WORDS.includes(word) ? WORDS.indexOf(word) : /^\d+$/.test(word) ? Number(word) : null;
  };
  for (const view of ["needs", "line", "today", "numbers"]) {
    for (const filter of [null, "SHOP", "DOCS", "GAME"]) {
      it(`${view} with ${filter ?? "every factory"}: each number opens a list of that length`, async () => {
        await show({ path: `overview/${view}`, filter });
        if (view === "today" || view === "numbers") await screen.findAllByText("Builder").catch(() => undefined);
        const names = (button: HTMLElement) => (button.getAttribute("aria-label") ?? button.textContent ?? "").trim();
        // Everything that starts with or ends in a count, minus task and pull request names and links to another view.
        const buttons = screen.getAllByRole<HTMLButtonElement>("button").filter((button) => !button.disabled && button.closest("nav") === null && numberIn(names(button)) !== null && !/[A-Z]{2,}-\d|#\d|Pull request \d|yesterday|waits? on you| more$/.test(names(button)));
        if (filter === null) expect(buttons.length).toBeGreaterThan(8);
        for (const button of buttons) {
          fireEvent.click(button);
          const dialog = await screen.findByRole("dialog");
          expect(within(dialog).getAllByRole("listitem"), `${names(button)} -> ${within(dialog).getByRole("heading").textContent}`).toHaveLength(numberIn(names(button))!);
          fireEvent.keyDown(dialog, { key: "Escape" });
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        }
      }, 30_000);
    }
  }
});

describe("the overview", () => {
  it("switches views with the keys 1 to 4, but not while typing or with a dialog open", async () => {
    await show();
    fireEvent.keyDown(window, { key: "2" });
    expect(route()).toBe("overview/line");
    fireEvent.keyDown(window, { key: "4", metaKey: true });
    expect(route()).toBe("overview/line");
    const input = document.body.appendChild(document.createElement("input"));
    fireEvent.keyDown(input, { key: "3" });
    expect(route()).toBe("overview/line");
    input.remove();
    fireEvent.click(screen.getAllByRole("button", { name: "18" })[0]!);
    fireEvent.keyDown(window, { key: "3" });
    expect(route()).toBe("overview/line");
  });

  it("keeps the filter while switching, and the badge counts what the filter shows", async () => {
    await show();
    await userEvent.click(screen.getByRole("button", { name: "GAME" }));
    fireEvent.keyDown(window, { key: "2" });
    expect(screen.getByRole("button", { name: "GAME" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: "Everything is paused" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Needs you/ })[0]).toHaveTextContent("Needs you 1");
  });

  it("opens on the view used last", async () => {
    await show({ path: "overview/numbers" });
    cleanup();
    await show({ path: "" });
    expect(screen.getByRole("heading", { name: "Open pull requests oldest first" })).toBeInTheDocument();
  });

  it("starts, resumes and settles a task, then says what happened and reads again", async () => {
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Start SHOP-1" }));
    expect(calls("task_start")).toEqual([["task_start", { taskKey: "SHOP-1" }]]);
    expect(await screen.findByText("The Lead was told to start SHOP-1.")).toBeInTheDocument();
    await waitFor(() => expect(calls("factory_overview").length).toBeGreaterThan(1), { timeout: 4_000 });
    answers.task_resume = () => ({ leadTold: false });
    await userEvent.click(screen.getByRole("button", { name: "Resume GAME-7" }));
    expect(await screen.findByText(/its Lead couldn't be told/)).toBeInTheDocument();
    answers.task_report_decided = () => { throw new Error("The report has changed."); };
    await userEvent.click(screen.getByRole("button", { name: "Decided SHOP-2" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("SHOP-2: The report has changed.");
    expect(screen.getByRole("button", { name: "Decided SHOP-2" })).toBeEnabled();
  }, 10_000);

  it("opens the thread, task or pull request behind a row", async () => {
    await show();
    await userEvent.click(screen.getByRole("button", { name: "Answer Online shop's Lead" }));
    expect(navigate.toThread).toHaveBeenCalledWith("thr_lead", { split: true });
    await userEvent.click(screen.getByRole("button", { name: "Review SHOP-13" }));
    expect(navigate.openUrl).toHaveBeenCalledWith("https://github.com/example/shop/pull/113");
    await userEvent.click(screen.getByRole("button", { name: "Read SHOP-2" }));
    expect(screen.getByTestId("task")).toHaveTextContent("SHOP-id-2");
    await userEvent.click(screen.getByRole("button", { name: "Online shop" }));
    expect(openBoard).toHaveBeenCalledWith("SHOP");
  });

  it("asks which factory a new task is for, unless the page already shows one", async () => {
    await show();
    await userEvent.click(screen.getByRole("button", { name: "New task" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: /Help pages/ }));
    expect(await screen.findByLabelText(/title/i)).toBeInTheDocument();
    cleanup();
    await show({ filter: "GAME" });
    await userEvent.click(screen.getByRole("button", { name: "New task" }));
    expect(await screen.findByLabelText(/title/i)).toBeInTheDocument();
  });

  it("reads an earlier day by its own hours, and steps back to today", async () => {
    await show({ path: "overview/today/2027-01-08" });
    const start = new Date(2027, 0, 8).getTime();
    expect(calls("factory_overview_day")).toEqual([["factory_overview_day", { start, end: new Date(2027, 0, 9).getTime(), before: new Date(2027, 0, 7).getTime() }]]);
    expect(screen.getByText(/^Friday, /)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Coming up" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Next day" }));
    expect(route()).toBe("overview/today");
    expect(screen.getByRole("heading", { name: "Coming up" })).toBeInTheDocument();
  });

  it("reads once for a burst of changes, and never two at a time", async () => {
    await show();
    let finish = () => {};
    answers.factory_overview = () => new Promise<OverviewNow>((resolve) => { finish = () => resolve(overviewFixture()); });
    vi.setSystemTime(NOW + 10_000);
    for (let index = 0; index < 5; index++) act(() => changed.forEach((run) => run()));
    await waitFor(() => expect(calls("factory_overview")).toHaveLength(2));
    act(() => changed.forEach((run) => run()));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls("factory_overview")).toHaveLength(2);
    vi.setSystemTime(NOW + 20_000);
    await act(async () => finish());
    await waitFor(() => expect(calls("factory_overview")).toHaveLength(3), { timeout: 4_000 });
  }, 10_000);

  it("says what can't be read instead of showing 0, and keeps the last answer after an error", async () => {
    answers.factory_overview = () => { const data = overviewFixture(); data.factories[1]!.tasks = null; data.factories[1]!.agents = null; return data; };
    answers.factory_overview_quota = () => { throw new Error("no"); };
    await show({ path: "overview/numbers" });
    expect(screen.getByText(/bb can't read the tasks of Help pages/)).toBeInTheDocument();
    expect(screen.getAllByText("can't read").length).toBeGreaterThan(3);
    expect(screen.getByText("Quota can't be read right now.")).toBeInTheDocument();
    answers.factory_overview = () => { throw new Error("The server is restarting."); };
    vi.setSystemTime(NOW + 10_000);
    act(() => changed.forEach((run) => run()));
    expect(await screen.findByText("This may be out of date: The server is restarting.")).toBeInTheDocument();
    expect(screen.getByText("Open pull requests")).toBeInTheDocument();
  });

  it("works with one empty factory, and leaves out the filter", async () => {
    answers.factory_overview = () => { const data = overviewFixture(); return { ...data, machines: [], factories: [{ ...data.factories[2]!, tasks: [], needs: [] }] }; };
    await show();
    expect(screen.getByRole("heading", { name: "Nothing waits on you" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Show" })).toBeNull();
    for (const key of ["2", "3", "4"]) fireEvent.keyDown(window, { key });
    expect(screen.getByText("No pull request is open.")).toBeInTheDocument();
  });
});
