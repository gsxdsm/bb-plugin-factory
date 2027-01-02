// The Factory page's Overview: four views of every factory, over one small summary from the server.
// A view on the Factory page, not a page of its own, so the factory tabs stay above it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import type { OverviewDay, OverviewNeed, OverviewNow, OverviewQuota } from "./overview-rpc";
import { OVERVIEW_VIEWS, type OverviewView } from "./overview";
import { dayStart, listTitle, needsOf, parseDay, rowsOf, unreadable, type Scope, type Target } from "./overview-lists";
import { LineItem, OverviewUiProvider, factoryColor, scopeTo, useUi, type Action, type OpenList, type OverviewUi } from "./overview-parts";
import { LineView, NeedsView, NumbersView, TodayView, chartStart } from "./overview-views";
import { NewTaskDialog } from "./NewTaskDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

// Drawn here, because bb's own icon set has none for a rail line or a grid of numbers.
const VIEWS: Record<OverviewView, { label: string; icon: string }> = {
  needs: { label: "Needs you", icon: "M4 13h4l2 3h4l2-3h4M4 13l3-8h10l3 8v6H4z" },
  line: { label: "The line", icon: "M7.5 12h9M2.5 12a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M16.5 12a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0" },
  today: { label: "Today", icon: "M5 6h14v14H5zM5 10h14M9 3v4M15 3v4" },
  numbers: { label: "Numbers", icon: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" },
};
const LAST_VIEW = "desvio-factory:overview-view";
/** A burst of changes asks for one fresh summary, not one each. */
const REFRESH_GAP_MS = 3_000;
const REFRESH_EVERY_MS = 5 * 60_000;
const CLOCK_MS = 30_000;

export function lastView(): OverviewView {
  try {
    const saved = window.localStorage.getItem(LAST_VIEW);
    return OVERVIEW_VIEWS.find((view) => view === saved) ?? "needs";
  } catch {
    return "needs";
  }
}
function rememberView(view: OverviewView): void {
  try {
    window.localStorage.setItem(LAST_VIEW, view);
  } catch {
    // Private browsing can refuse storage. The page then opens on Needs you.
  }
}

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * Reads on mount, when `load` changes, on refresh() and every few minutes while the page is on screen.
 * One read runs at a time: a change during it asks for one more after it. An error keeps the last answer.
 */
function useReading<T>(load: (() => Promise<T>) | null): { data: T | null; error: string | null; refresh: () => void } {
  const [state, setState] = useState<{ load: typeof load; data: T | null; error: string | null }>({ load, data: null, error: null });
  const control = useRef<{ refresh: () => void }>({ refresh: () => undefined });
  useEffect(() => {
    if (load === null) return;
    let stopped = false, running = false, again = false, lastStart = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      if (stopped) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      lastStart = Date.now();
      load().then(
        (data) => { if (!stopped) setState({ load, data, error: null }); },
        (cause) => { if (!stopped) setState((current) => ({ load, data: current.load === load ? current.data : null, error: errorText(cause) })); },
      ).finally(() => {
        running = false;
        if (again) {
          again = false;
          schedule();
        }
      });
    };
    const schedule = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        run();
      }, Math.max(0, lastStart + REFRESH_GAP_MS - Date.now()));
    };
    control.current = { refresh: schedule };
    run();
    const every = setInterval(() => { if (!document.hidden) schedule(); }, REFRESH_EVERY_MS);
    const shown = () => { if (!document.hidden && Date.now() - lastStart > REFRESH_EVERY_MS) schedule(); };
    document.addEventListener("visibilitychange", shown);
    return () => {
      stopped = true;
      control.current = { refresh: () => undefined };
      if (timer !== undefined) clearTimeout(timer);
      clearInterval(every);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [load]);
  const refresh = useCallback(() => control.current.refresh(), []);
  // Another day's answer must not show under this day's date.
  return state.load === load ? { data: state.data, error: state.error, refresh } : { data: null, error: null, refresh };
}

function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export function OverviewPage({ view, day, filter, onFilter, onOpen, onOpenBoard, renderTask }: {
  view: OverviewView;
  /** A past day in Today, as its link names it. */
  day: string | null;
  /** The factory the page is narrowed to, or null for all of them. */
  filter: string | null;
  onFilter: (prefix: string | null) => void;
  onOpen: (view: OverviewView, day: string | null) => void;
  onOpenBoard: (prefix: string) => void;
  /** The board's own task dialog. */
  renderTask: (taskId: string, close: () => void) => ReactNode;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const clock = useClock();
  const [list, setList] = useState<OpenList | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ prefix: string | null } | null>(null);
  const [acting, setActing] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<{ text: string; bad: boolean } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const scrolled = useRef<Partial<Record<OverviewView, number>>>({});

  const loadNow = useCallback((): Promise<OverviewNow> => {
    const now = Date.now();
    return rpc.call("factory_overview", { since: Math.min(dayStart(now), chartStart(now)) });
  }, [rpc]);
  const loadQuota = useCallback((): Promise<OverviewQuota> => rpc.call("factory_overview_quota", null), [rpc]);
  const overview = useReading(loadNow);
  const quotaRead = useReading(loadQuota);

  // The clock ticks on its own, but never behind the summary it's measured against.
  const now = Math.max(clock, overview.data?.at ?? 0);
  const today = dayStart(now);
  const past = view === "today" ? parseDay(day, now) : null;
  const wantsDay = view === "today" || view === "numbers";
  const start = past ?? today;
  const loadDay = useMemo(
    () => (wantsDay ? (): Promise<OverviewDay> => rpc.call("factory_overview_day", { start, end: dayStart(start, 1), before: dayStart(start, -1) }) : null),
    [rpc, wantsDay, start],
  );
  const dayRead = useReading(loadDay);
  useRealtime("board-changed", () => {
    overview.refresh();
    dayRead.refresh();
  });

  useEffect(() => rememberView(view), [view]);
  const openView = useCallback((next: OverviewView, nextDay: string | null = null) => {
    if (scroller.current !== null) scrolled.current[view] = scroller.current.scrollTop;
    onOpen(next, nextDay);
  }, [onOpen, view]);
  // Each view keeps its place while the person looks at another.
  useEffect(() => {
    if (scroller.current !== null) scroller.current.scrollTop = scrolled.current[view] ?? 0;
  }, [view]);
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      const next = OVERVIEW_VIEWS[["1", "2", "3", "4"].indexOf(event.key)];
      if (next === undefined || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || typing(event.target)) return;
      if (document.querySelector('[role="dialog"], [role="menu"]') !== null) return;
      event.preventDefault();
      openView(next);
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, [openView]);

  const openTarget = useCallback((target: Target) => {
    setList(null);
    if (target.kind === "task") setTaskId(target.taskId);
    else if (target.kind === "thread") navigate.toThread(target.threadId, { split: true });
    else if (!navigate.openUrl(target.url)) window.open(target.url, "_blank", "noopener,noreferrer");
  }, [navigate]);

  const refresh = overview.refresh;
  const act = useCallback((action: Action, need: OverviewNeed) => {
    const key = need.taskKey;
    if (key === null) return;
    setNotice(null);
    setActing((current) => new Set(current).add(key));
    const call = action === "start" ? rpc.call("task_start", { taskKey: key }).then(() => `The Lead was told to start ${key}.`)
      : action === "resume" ? rpc.call("task_resume", { taskKey: key }).then(({ leadTold }) => (leadTold ? `${key} is resumed, and the Lead knows.` : `${key} is resumed, but its Lead couldn't be told. Tell the Lead yourself.`))
      : rpc.call("task_report_decided", { taskKey: key }).then(() => `${key} is off your list.`);
    call.then((text) => setNotice({ text, bad: false }), (cause) => setNotice({ text: `${key}: ${errorText(cause)}`, bad: true })).finally(() => {
      setActing((current) => new Set([...current].filter((entry) => entry !== key)));
      refresh();
    });
  }, [rpc, refresh]);

  const data = overview.data;
  // A filter for a factory that has since been archived would hide everything.
  const narrowed = data?.factories.some((factory) => factory.prefix === filter) === true ? filter : null;
  const whole: Scope | null = useMemo(() => (data === null ? null : { factories: data.factories, machines: data.machines, now, today }), [data, now, today]);
  const ui: OverviewUi | null = useMemo(() => {
    if (whole === null) return null;
    const byPrefix = new Map(whole.factories.map((factory) => [factory.prefix, factory]));
    return {
      scope: scopeTo(whole, narrowed),
      many: whole.factories.length > 1,
      color: (prefix) => factoryColor(byPrefix.get(prefix)?.slot ?? -1),
      name: (prefix) => byPrefix.get(prefix)?.name ?? prefix,
      openList: setList, openTarget, openView, openBoard: onOpenBoard,
      newTask: (prefix) => setAdding({ prefix: prefix ?? narrowed ?? (whole.factories.length === 1 ? whole.factories[0]!.prefix : null) }),
      act, acting,
    };
  }, [whole, narrowed, openTarget, openView, onOpenBoard, act, acting]);

  if (ui === null || data === null) {
    return <div className="flex min-h-0 flex-1 flex-col px-4 py-6 md:px-5"><p role={overview.error === null ? "status" : "alert"} className={cn("text-sm", overview.error === null ? "text-muted-foreground" : "text-destructive")}>{overview.error ?? "Loading the overview…"}</p></div>;
  }
  const quota = { quota: quotaRead.data, error: quotaRead.error };
  const dayView = { day: dayRead.data, error: dayRead.error };
  const waiting = needsOf(ui.scope).length;
  const gap = unreadable(ui.scope);
  const switcher = (place: "top" | "bottom") => OVERVIEW_VIEWS.map((id, index) => (
    <button
      key={id}
      type="button"
      aria-current={id === view ? "page" : undefined}
      title={place === "top" ? `Press ${index + 1}` : undefined}
      onClick={() => openView(id)}
      className={cn(
        "relative cursor-pointer whitespace-nowrap font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        place === "top" ? "flex min-h-[30px] items-center gap-1.5 rounded-md px-2.5 text-[13px] @4xl:px-3" : "grid min-h-12 content-center justify-items-center gap-0.5 rounded-lg px-0.5 text-[11px]",
        id === view ? cn("text-foreground", place === "top" ? "bg-background shadow-sm" : "bg-state-active") : "text-muted-foreground hover:text-foreground",
      )}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" className={place === "top" ? "hidden size-4 @4xl:block" : "size-5"} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"><path d={VIEWS[id].icon} /></svg>
      {VIEWS[id].label}
      {id === "needs" && waiting > 0 ? <>{" "}<span className={cn("min-w-[17px] rounded-full bg-foreground px-1.5 text-center text-[11px] font-semibold leading-[17px] tabular-nums text-background", place === "bottom" ? "absolute left-[calc(50%+6px)] top-0.5" : "")}>{waiting}</span></> : null}
    </button>
  ));
  return (
    <OverviewUiProvider value={ui}>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="sticky top-0 z-10 flex items-center gap-3 bg-background px-4 py-2.5 md:px-5">
          <nav aria-label="Overview views" className="hidden gap-0.5 rounded-lg bg-muted p-[3px] @2xl:flex">{switcher("top")}</nav>
          {ui.many ? (
            <div role="group" aria-label="Show" className="flex min-w-0 items-center gap-0.5 overflow-x-auto @2xl:ml-auto">
              {[null, ...data.factories.map((factory) => factory.prefix)].map((prefix) => (
                <button key={prefix ?? ""} type="button" aria-pressed={prefix === narrowed} title={prefix === null ? "Show every factory" : `Show only ${ui.name(prefix)}`} onClick={() => onFilter(prefix)} className={cn("inline-flex min-h-[34px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[13px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring @2xl:min-h-7", prefix === narrowed ? "bg-state-active font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>
                  {prefix === null ? "All" : <><span aria-hidden="true" className="size-2 rounded-[2px]" style={{ background: ui.color(prefix) }} />{prefix}</>}
                </button>
              ))}
            </div>
          ) : null}
          <Button size="sm" className={cn("shrink-0 @max-2xl:ml-auto", ui.many ? "" : "ml-auto")} aria-label="New task" onClick={() => ui.newTask(null)}><Icon name="Plus" className="size-3.5" /><span className="hidden @4xl:inline">New task</span></Button>
        </div>
        <div className="px-4 pb-8 pt-2 md:px-5">
          {overview.error === null ? null : <p role="alert" className="mb-3 text-sm text-destructive">This may be out of date: {overview.error}</p>}
          {gap === null ? null : <p role="status" className="mb-3 text-sm text-amber-700 dark:text-amber-400">{gap}</p>}
          {notice === null ? null : (
            <div role={notice.bad ? "alert" : "status"} className={cn("mb-4 flex items-start justify-between gap-3 rounded-md border border-border px-3 py-2 text-sm", notice.bad ? "text-destructive" : "")}>
              <span className="min-w-0 break-words">{notice.text}</span>
              <button type="button" aria-label="Dismiss" className="cursor-pointer text-muted-foreground hover:text-foreground" onClick={() => setNotice(null)}><Icon name="X" className="size-4" /></button>
            </div>
          )}
          {view === "needs" ? <NeedsView quota={quota} /> : view === "line" ? <LineView quota={quota} /> : view === "today" ? <TodayView past={past} day={dayView} quota={quota} nightlyAt={data.nightlyAt} /> : <NumbersView quota={quota} day={dayView} />}
        </div>
      </div>
      <nav aria-label="Overview views" className="grid shrink-0 grid-cols-4 gap-1 border-t border-border bg-background px-2 pb-[calc(0.25rem+env(safe-area-inset-bottom))] pt-1.5 @2xl:hidden">{switcher("bottom")}</nav>
      <ListDialog list={list} onClose={() => setList(null)} />
      {taskId === null ? null : renderTask(taskId, () => { setTaskId(null); refresh(); })}
      <AddTask adding={adding} factories={data.factories} onPick={(prefix) => setAdding({ prefix })} onClose={() => setAdding(null)} onCreated={refresh} />
    </OverviewUiProvider>
  );
}

/** The list behind a number. One the scope can rebuild follows changes while it's open. */
function ListDialog({ list, onClose }: { list: OpenList | null; onClose: () => void }) {
  // Kept while the dialog closes, so it doesn't go blank on its way out.
  const [shown, setShown] = useState(list);
  if (list !== null && list !== shown) setShown(list);
  return (
    <Dialog open={list !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">{shown === null ? null : <ListBody list={shown} />}</DialogContent>
    </Dialog>
  );
}
function ListBody({ list }: { list: OpenList }) {
  const ui = useUi();
  const scope = "id" in list ? scopeTo(ui.scope, list.prefix) : ui.scope;
  const rows = "id" in list ? rowsOf(scope, list.id) ?? [] : list.rows;
  const where = "id" in list && ui.many && scope.factories.length === 1 ? `, ${scope.factories[0]!.name}` : "";
  return (
    <>
      <DialogHeader>
        <DialogTitle>{"id" in list ? `${listTitle(scope, list.id, rows.length)}${where}` : list.title}</DialogTitle>
        <DialogDescription className="sr-only">Pick one to open it.</DialogDescription>
      </DialogHeader>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">Nothing is left here.</p> : (
        <ul>{rows.map((row) => <li key={row.id} className="border-t border-border/60 first:border-t-0"><LineItem {...row} /></li>)}</ul>
      )}
    </>
  );
}

/** New task, after picking a factory when the page shows several. */
function AddTask({ adding, factories, onPick, onClose, onCreated }: { adding: { prefix: string | null } | null; factories: OverviewNow["factories"]; onPick: (prefix: string) => void; onClose: () => void; onCreated: () => void }) {
  const chosen = factories.find((factory) => factory.prefix === adding?.prefix);
  return (
    <>
      <Dialog open={adding !== null && chosen === undefined} onOpenChange={(open) => (open ? undefined : onClose())}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader><DialogTitle>New task</DialogTitle><DialogDescription>Which factory is it for?</DialogDescription></DialogHeader>
          <div className="grid gap-2">
            {factories.map((factory) => (
              <Button key={factory.prefix} variant="outline" className="justify-start" onClick={() => onPick(factory.prefix)}>
                <span aria-hidden="true" className="size-2 rounded-[2px]" style={{ background: factoryColor(factory.slot) }} />
                {factory.name}
                <span className="font-mono text-[10px] text-muted-foreground">{factory.prefix}</span>
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      {chosen === undefined ? null : <NewTaskDialog key={chosen.prefix} open prefix={chosen.prefix} projectName={chosen.name} onCreated={onCreated} onClose={onClose} />}
    </>
  );
}
