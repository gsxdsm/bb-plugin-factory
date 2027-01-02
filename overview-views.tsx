// The Overview's four views. Each reads the same scope, so a filter or a change shows in all of them.
import type { ReactNode } from "react";
import type { CheckState, OverviewDay, OverviewNeed, OverviewQuota } from "./overview-rpc";
import { NEED_KINDS, PILE_UP, STAGES, STAGE_LABELS, countWord, factorySentence, plural, shortTime, type Stage } from "./overview";
import {
  NEED_GROUPS, comparisons, dayKey, dayStart, lineHeadline, mergeRow, mergesOf, needTarget, needsOf, pileOf, prsOf, rowsOf, tasksAt, upcoming, waitingWords,
  type ListId, type Row,
} from "./overview-lists";
import {
  Age, Count, Dot, Empty, Heading, HourChart, Key, Legend, LineItem, Machines, OPENS, Opens, Quota, RoleHours, TaskTile, UNREAD, ViewLink, placesWords, scopeTo, useMachines, useUi, when,
  type Action,
} from "./overview-parts";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export type QuotaRead = { quota: OverviewQuota | null; error: string | null };
export type DayRead = { day: OverviewDay | null; error: string | null };
const HOUR_MS = 60 * 60_000;

/** The last 24 hours by the clock, ending with the hour that's running. */
export const chartStart = (now: number): number => new Date(now).setMinutes(0, 0, 0) - 23 * HOUR_MS;

function LastDayChart({ height }: { height: number }) {
  const { scope } = useUi();
  const start = chartStart(scope.now);
  const merges = mergesOf(scope, start).map((merge) => ({ ...mergeRow(merge.prefix, merge), at: merge.at }));
  return (
    <>
      <HourChart merges={merges} start={start} hours={24} height={height} />
      <Legend />
    </>
  );
}

// ---------- Needs you ----------

const NEED_ACTIONS: Partial<Record<OverviewNeed["kind"], { action: Action; label: string }>> = {
  start: { action: "start", label: "Start" },
  paused: { action: "resume", label: "Resume" },
  report: { action: "decided", label: "Decided" },
};
const NEED_OPENS: Partial<Record<OverviewNeed["kind"], string>> = { question: "Answer", answer: "Answer", merge: "Review", report: "Read" };

function NeedButtons({ need }: { need: OverviewNeed }) {
  const { act, acting, openTarget } = useUi();
  const target = needTarget(need);
  const action = NEED_ACTIONS[need.kind];
  const opens = NEED_OPENS[need.kind];
  const busy = need.taskKey !== null && acting.has(need.taskKey);
  const about = need.taskKey ?? need.title;
  return (
    <div className="flex flex-wrap justify-end gap-1.5 @max-2xl:flex-col">
      {opens === undefined || target === null ? null : (
        <Button size="sm" variant="outline" aria-label={`${opens} ${about}`} onClick={() => openTarget(target)}>{opens}</Button>
      )}
      {action === undefined ? null : (
        <Button
          size="sm"
          variant={need.kind === "report" ? "ghost" : "outline"}
          disabled={busy}
          aria-label={`${action.label} ${about}`}
          onClick={() => act(action.action, need)}
        >
          {busy ? "Sending…" : action.label}
        </Button>
      )}
    </div>
  );
}

export function NeedsView({ quota }: { quota: QuotaRead }) {
  const { scope, color, openBoard, newTask } = useUi();
  const needs = needsOf(scope);
  const pile = pileOf(scope);
  const waiting = prsOf(scope, true);
  const machines = useMachines().filter((machine) => machine.count !== null && machine.count > 0);
  return (
    <div>
      <div className="mb-6 grid gap-1.5">
        <h1 className="text-balance text-2xl font-semibold leading-tight tracking-tight @2xl:text-3xl">
          {needs.length === 0 ? "Nothing waits on you" : `${countWord(needs.length)} ${plural(needs.length, "thing")} can move when you say so`}
        </h1>
        <p className="max-w-[62ch] text-[15px] text-muted-foreground">
          {waitingWords(scope)}{" "}
          <Count id="working" words={(count) => (count === 0 ? "No agents are working" : `${count} ${plural(count, "agent is", "agents are")} working`)} missing="bb can't read which agents are working" />
          {", and "}
          <Count id="merged" words={(count) => (count === 0 ? "nothing has merged today" : `${count} ${plural(count, "pull request has", "pull requests have")} merged today`)} />.
        </p>
        {pile === null ? null : <ViewLink view="line">Work is piling up at {STAGE_LABELS[pile.stage]}</ViewLink>}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-7 @4xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
        <div className="space-y-7">
          {needs.length === 0 ? null : (
            <div className="overflow-hidden rounded-xl border border-border">
              {NEED_KINDS.map((kind) => {
                const group = needs.filter((need) => need.kind === kind);
                return group.length === 0 ? null : (
                  <section key={kind} className="border-t border-border px-3 pb-1.5 pt-3.5 first:border-t-0 @2xl:px-4">
                    <Heading className="mb-1" side={NEED_GROUPS[kind].note}>{NEED_GROUPS[kind].title}</Heading>
                    {group.map((need, index) => (
                      <LineItem key={`${need.taskKey ?? need.threadId}:${index}`} prefix={need.prefix} label={need.taskKey ?? need.prefix} title={need.title} detail={need.detail} target={need.taskId === null ? needTarget(need) : { kind: "task", taskId: need.taskId }} side={<NeedButtons need={need} />} />
                    ))}
                  </section>
                );
              })}
            </div>
          )}
          <section>
            <Heading side={<Count id="waitingPrs" words={(count) => `${count} ${plural(count, "pull request")}`} />}>Waiting on someone else</Heading>
            {waiting.length === 0 ? <Empty>No pull request waits on anyone else.</Empty> : waiting.map((pr) => (
              <LineItem key={`${pr.prefix}#${pr.number}`} prefix={pr.prefix} label={pr.taskKey} title={pr.title} detail={`${pr.who}: ${pr.what}`} target={pr.taskId === null ? { kind: "url", url: pr.url } : { kind: "task", taskId: pr.taskId }} side={<Age openedAt={pr.openedAt} />} />
            ))}
          </section>
        </div>
        <aside className="grid content-start gap-7">
          <section>
            <Heading side={<Count id="working" />}>Working now</Heading>
            {machines.length === 0 ? <Empty>{scope.factories.some((factory) => factory.agents === null) ? "bb can't read the agents right now." : "Nobody is working here."}</Empty> : machines.map((machine) => (
              <div key={machine.id} className="mb-2">
                <div className="flex justify-between text-xs text-muted-foreground"><span>{machine.name}</span><span className="tabular-nums">{machine.count} {plural(machine.count!, "agent")}</span></div>
                {rowsOf(scope, machine.id)!.map((row) => <AgentLine key={row.id} row={row} />)}
              </div>
            ))}
          </section>
          <Quota {...quota} />
        </aside>
      </div>
      <div className="mt-8 grid grid-cols-[minmax(0,1fr)] gap-3.5 @2xl:grid-cols-2 @4xl:grid-cols-3">
        {scope.factories.map((factory) => (
          <section key={factory.prefix} className="grid content-start gap-3 rounded-xl border border-t-[3px] border-border px-4 py-3.5" style={{ borderTopColor: color(factory.prefix) }}>
            <div className="flex items-center justify-between gap-2">
              <button type="button" className={cn("min-w-0 truncate text-sm font-semibold", OPENS)} onClick={() => openBoard(factory.prefix)}>{factory.name}</button>
              <Button size="sm" variant="outline" aria-label={`New task in ${factory.name}`} onClick={() => newTask(factory.prefix)}><Icon name="Plus" className="size-3.5" />New task</Button>
            </div>
            <div className="flex gap-5">
              {([["working", "working"], ["prs", "open PRs"], ["merged", "merged today"]] as const).map(([id, label]) => (
                <div key={id} className="text-xs text-muted-foreground"><div className="text-xl font-semibold leading-tight tracking-tight text-foreground"><Count id={id} prefix={factory.prefix} /></div>{label}</div>
              ))}
            </div>
            <p className="text-[13px] text-muted-foreground">{factorySentence({ hasLead: factory.hasLead, working: factory.agents?.length ?? null, tasks: factory.tasks })}</p>
          </section>
        ))}
      </div>
    </div>
  );
}

function AgentLine({ row }: { row: Row }) {
  const { scope, openTarget } = useUi();
  const agent = scope.factories.flatMap((factory) => factory.agents ?? []).find((entry) => entry.threadId === row.id)!;
  return (
    <button type="button" title={row.title} className="grid w-full cursor-pointer grid-cols-[14px_4.75rem_minmax(0,1fr)_auto] items-center gap-2 rounded-sm py-1 text-left text-[13px] hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" onClick={() => openTarget(row.target!)}>
      <span className="pl-1"><Dot tone="on" /></span>
      <Key prefix={row.prefix}>{row.label}</Key>
      <span className="truncate">{agent.role}</span>
      <span className="tabular-nums text-muted-foreground">{agent.startedAt === null ? "" : shortTime(scope.now - Date.parse(agent.startedAt))}</span>
    </button>
  );
}

// ---------- The line ----------

type Stop = { id: ListId; label: string; stage: Stage | null };
const STOPS: Stop[] = [
  ...STAGES.map((stage) => ({ id: `stage:${stage}` as ListId, label: STAGE_LABELS[stage], stage })),
  { id: "merged", label: "Merged today", stage: null },
  { id: "live", label: "Live today", stage: null },
];
const NOT_RECORDED = "not recorded yet";
const LINE_TASKS = 4;
const LINE_GRID = "grid grid-cols-[104px_.8fr_1.35fr_1.35fr_1fr_1.35fr_1.35fr_.9fr_.8fr]";

export function LineView({ quota }: { quota: QuotaRead }) {
  const { scope, color, openBoard, openList } = useUi();
  const { title, detail } = lineHeadline(scope);
  const pile = pileOf(scope);
  const needs = needsOf(scope).length;
  const slow = (stop: Stop) => stop.stage !== null && stop.stage === pile?.stage;
  const missing = (stop: Stop) => (stop.id === "live" ? NOT_RECORDED : UNREAD);
  return (
    <div>
      <h1 className="text-balance text-[22px] font-semibold tracking-tight">{title}</h1>
      <p className="mb-3 max-w-[70ch] text-sm text-muted-foreground">{detail}</p>
      {needs === 0 ? null : <div className="mb-4"><ViewLink view="needs">{countWord(needs)} {plural(needs, "thing waits", "things wait")} on you</ViewLink></div>}

      <div className="hidden @4xl:block" data-testid="line-wide">
        <div className={LINE_GRID}>
          <div />
          {STOPS.map((stop) => (
            <div key={stop.id} className={cn("px-1.5 pb-3.5 pt-2.5 text-center", slow(stop) ? "rounded-t-xl bg-destructive/10" : "")}>
              <div className="min-h-8 text-[26px] font-semibold leading-8 tracking-tight"><Count id={stop.id} missing={missing(stop)} /></div>
              <div className="text-xs text-muted-foreground">{stop.label}</div>
            </div>
          ))}
          {scope.factories.map((factory, row) => {
            const last = row === scope.factories.length - 1;
            const fill = color(factory.prefix);
            return (
              <div key={factory.prefix} className="contents">
                <div className="self-start py-4 pr-2">
                  <button type="button" className={cn("break-words text-left text-sm font-semibold", OPENS)} onClick={() => openBoard(factory.prefix)}>{factory.name}</button>
                  <div className="text-xs text-muted-foreground"><Count id="working" prefix={factory.prefix} words={(count) => `${count} working`} /></div>
                </div>
                {STOPS.map((stop, index) => {
                  const tasks = stop.stage === null || stop.stage === "backlog" ? null : tasksAt(factory, stop.stage);
                  const ends = stop.stage === null || stop.stage === "backlog";
                  const rows = rowsOf(scopeTo(scope, factory.prefix), stop.id);
                  return (
                    <div key={stop.id} className={cn("relative grid min-w-0 content-start gap-1.5 px-1 pb-6 pt-5", slow(stop) ? cn("bg-destructive/10", last ? "rounded-b-xl" : "") : "")}>
                      <span aria-hidden="true" className={cn("absolute top-[26px] h-1", index === 0 ? "left-1/2 right-0" : index === STOPS.length - 1 ? "left-0 right-1/2" : "inset-x-0")} style={{ background: fill }} />
                      {ends ? (
                        <button
                          type="button"
                          disabled={rows === null || rows.length === 0}
                          aria-label={`${factory.name}, ${stop.label}: ${rows === null ? missing(stop) : rows.length}`}
                          title={rows === null ? missing(stop) : undefined}
                          className="relative z-[1] -mt-[9px] grid h-[34px] min-w-[34px] place-items-center justify-self-center rounded-full border-4 bg-background px-1.5 text-sm font-semibold tabular-nums enabled:cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          style={{ borderColor: fill }}
                          onClick={() => openList({ id: stop.id, prefix: factory.prefix })}
                        >
                          {rows === null ? "?" : rows.length}
                        </button>
                      ) : (
                        <span aria-hidden="true" className="relative z-[1] mb-1.5 size-4 justify-self-center rounded-full border-4 bg-background" style={{ borderColor: fill, background: tasks !== null && tasks.length > 0 ? fill : undefined }} />
                      )}
                      {ends ? null : tasks === null ? <span className="text-center text-xs text-muted-foreground">{UNREAD}</span> : tasks.slice(0, LINE_TASKS).map((task) => <TaskTile key={task.id} prefix={factory.prefix} task={task} colored={false} />)}
                      {tasks !== null && tasks.length > LINE_TASKS ? <button type="button" className={cn("text-center text-xs text-muted-foreground", OPENS)} onClick={() => openList({ id: stop.id, prefix: factory.prefix })}>{tasks.length - LINE_TASKS} more</button> : null}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      <ol className="@4xl:hidden" data-testid="line-tall">
        {STOPS.map((stop, index) => {
          const tasks = stop.stage === null || stop.stage === "backlog" ? [] : scope.factories.flatMap((factory) => (tasksAt(factory, stop.stage!) ?? []).map((task) => ({ task, prefix: factory.prefix })));
          // Four of five would hide one tile behind a button as large as the tile.
          const shown = tasks.length > 6 ? tasks.slice(0, 4) : tasks;
          return (
            <li key={stop.id} className="relative grid grid-cols-[34px_minmax(0,1fr)] pb-4">
              {index === STOPS.length - 1 ? null : <span aria-hidden="true" className="absolute -bottom-3 left-3 top-3 w-1 rounded-sm bg-foreground/85" />}
              <span aria-hidden="true" className={cn("relative z-[1] ml-1 mt-0.5 size-5 rounded-full border-4 bg-background", slow(stop) ? "border-destructive" : "border-foreground")} />
              <div className="min-w-0">
                <h2 className="mb-1.5 flex flex-wrap items-baseline gap-x-2 text-[15px] font-semibold">
                  <Count id={stop.id} missing={missing(stop)} />
                  {stop.label}
                  {slow(stop) ? <span className="text-xs font-normal text-destructive">Work is piling up here</span> : null}
                </h2>
                {shown.length === 0 ? null : <div className="grid grid-cols-2 gap-1.5 @2xl:grid-cols-4">{shown.map(({ task, prefix }) => <TaskTile key={task.id} prefix={prefix} task={task} colored />)}</div>}
                {shown.length === tasks.length ? null : <button type="button" className={cn("mt-1.5 min-h-8 text-[13px] text-muted-foreground", OPENS)} onClick={() => openList({ id: stop.id, prefix: null })}>{tasks.length - shown.length} more</button>}
              </div>
            </li>
          );
        })}
      </ol>

      <div className="mt-5 grid grid-cols-[minmax(0,1fr)] gap-8 border-t border-border pt-5 @2xl:grid-cols-2 @4xl:grid-cols-3">
        <Machines />
        <section><Heading side="last 24 hours">Merged by hour</Heading><LastDayChart height={84} /></section>
        <Quota {...quota} />
      </div>
      <p className="mt-6 text-xs text-muted-foreground">A stop is marked as piling up when one factory has {PILE_UP} or more tasks there.</p>
    </div>
  );
}

// ---------- Today ----------

const Serif = ({ children, className }: { children: ReactNode; className?: string }) => <h2 className={cn("font-serif text-[22px] leading-tight", className)}>{children}</h2>;

/** past: midnight of the earlier day on screen, or null for today. */
export function TodayView({ past, day: { day: all, error }, quota, nightlyAt }: { past: number | null; day: DayRead; quota: QuotaRead; nightlyAt: number }) {
  const { scope, openView, openList, openTarget, name } = useUi();
  const shown = new Set(scope.factories.map((factory) => factory.prefix));
  const day = all?.factories.filter((factory) => shown.has(factory.prefix)) ?? null;
  const start = past ?? scope.today;
  const go = (offset: number) => {
    const next = dayStart(start, offset);
    openView("today", next >= scope.today ? null : dayKey(next));
  };
  const merges = past === null
    ? mergesOf(scope, scope.today)
    : (day ?? []).flatMap((factory) => factory.merged.map((merge) => ({ ...merge, prefix: factory.prefix }))).sort((a, b) => b.at - a.at);
  const rows = merges.map((merge) => ({ ...mergeRow(merge.prefix, merge), at: merge.at }));
  const before = day === null ? null : day.reduce((sum, factory) => sum + factory.mergedBefore, 0);
  const pile = pileOf(scope);
  const needs = needsOf(scope).length;
  const lines = comparisons(day ?? []);
  const beforeName = past === null ? "Yesterday" : "The day before";
  const thisName = past === null ? "Today" : "This day";
  const live = past === null ? rowsOf(scope, "live") : day === null || day.every((factory) => factory.live === null) ? null : day.flatMap((factory) => (factory.live ?? []).map((entry) => mergeRow(factory.prefix, entry)));
  const hours = Math.round((dayStart(start, 1) - start) / HOUR_MS);
  const loading = <Empty>{error === null ? "Loading…" : "This can't be read right now."}</Empty>;
  return (
    <div className="mx-auto max-w-[1060px]">
      <div className="mb-3.5 flex items-center gap-2 text-sm text-muted-foreground">
        <Button size="sm" variant="outline" className="w-8 px-0" aria-label="Previous day" onClick={() => go(-1)}><Icon name="ChevronLeft" className="size-4" /></Button>
        <span className="font-semibold text-foreground">{new Date(start).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</span>
        <Button size="sm" variant="outline" className="w-8 px-0" aria-label="Next day" disabled={past === null} onClick={() => go(1)}><Icon name="ChevronRight" className="size-4" /></Button>
        <span className="ml-auto whitespace-nowrap text-xs">{past === null ? `as of ${when(scope.now, scope.now)}` : <button type="button" className={OPENS} onClick={() => openView("today", null)}>Back to today</button>}</span>
      </div>
      <h1 className="mb-4 max-w-[24ch] text-balance font-serif text-[30px] leading-[1.12] tracking-tight @2xl:text-[40px]">
        {past !== null && day === null ? (error === null ? "Loading this day…" : "This day can't be read right now")
          : merges.length === 0 ? (past === null ? "Nothing has merged yet today" : "A quiet day: nothing merged")
          : `${merges.length} ${plural(merges.length, "change")} merged${past === null ? " so far today" : ""}`}
      </h1>
      {past !== null ? null : (
        <p className="mb-7 max-w-[60ch] font-serif text-[16.5px] leading-relaxed @2xl:text-lg">
          {waitingWords(scope)}{" "}
          <Count id="working" words={(count) => `${countWord(count)} ${plural(count, "agent is", "agents are")} working`} missing="bb can't read which agents are working" />
          {", and "}
          <Count id="prs" words={(count) => `${countWord(count).toLowerCase()} ${plural(count, "pull request is", "pull requests are")} open`} />.
          {pile === null ? "" : ` ${pile.name}'s ${STAGE_LABELS[pile.stage]} is the slow spot.`}
          {needs === 0 ? "" : <>{" "}<Count id="needs" words={(count) => `${countWord(count)} ${plural(count, "thing needs", "things need")} your go-ahead`} />.</>}
        </p>
      )}
      <div className={cn("grid grid-cols-[minmax(0,1fr)] gap-x-14 gap-y-8", past === null ? "@4xl:grid-cols-[minmax(0,1fr)_270px]" : "")}>
        <div className="space-y-8">
          <section>
            <Serif>Merged, hour by hour</Serif>
            <p className="mb-3.5 text-sm text-muted-foreground">
              {before === null ? (error === null ? "…" : UNREAD) : <button type="button" className={OPENS} onClick={() => go(-1)}>{before} {past === null ? "yesterday" : "the day before"}</button>}
              {` and ${merges.length}${past === null ? " so far today" : " this day"}.${past === null ? " The chart covers the last 24 hours." : ""}`}
            </p>
            {past === null ? <LastDayChart height={130} /> : <><HourChart merges={rows} start={start} hours={hours} height={130} /><Legend /></>}
          </section>
          <section>
            <Serif>{past === null ? "Yesterday and today compared" : "Compared with the day before"}</Serif>
            <p className="mb-3.5 max-w-[60ch] text-sm text-muted-foreground">Middle values for pull requests opened each day. {past === null ? "Today's can still move a lot." : ""}</p>
            {day === null ? loading : lines.length === 0 ? <Empty>No pull request was opened on either day.</Empty> : (
              <table className="w-full text-sm">
                <thead><tr className="text-xs text-muted-foreground"><th className="text-left font-normal"><span className="sr-only">Measure</span></th><th className="pb-1 text-right font-normal">{beforeName}</th><th /><th className="pb-1 text-right font-normal">{thisName}</th></tr></thead>
                <tbody>
                  {lines.map((line) => (
                    <tr key={`${line.prefix}${line.label}`} className="border-t border-border/60">
                      <td className="py-2"><Key prefix={line.prefix} className="mr-2">{line.prefix}</Key>{line.label}</td>
                      <td className="whitespace-nowrap py-2 pl-3 text-right tabular-nums text-muted-foreground">{line.before}</td>
                      <td className="w-10 py-2 text-center">
                        {line.change === null ? null : line.change === "same" ? <span className="text-muted-foreground" title="No change">=</span>
                          : <span className={line.change === "better" ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}><span aria-hidden="true">{line.change === "better" ? "↓" : "↑"}</span><span className="sr-only">{line.change}</span></span>}
                      </td>
                      <td className="whitespace-nowrap py-2 text-right text-[17px] font-medium tabular-nums">{line.after}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section>
            <Serif>Hours worked by role</Serif>
            <p className="mb-3.5 text-sm text-muted-foreground">Time in finished turns, {past === null ? "since midnight" : "on this day"}.</p>
            {day === null ? loading : <RoleHours day={day} />}
          </section>
          <section>
            <Serif>{past === null ? "What landed today" : "What landed"}</Serif>
            <p className="mb-3.5 text-sm text-muted-foreground">
              {live === null ? "Going live isn't recorded yet. The Lead records it after a deploy."
                : live.length === 0 ? "Nothing is recorded as live." : <button type="button" className={OPENS} onClick={() => openList({ title: `${live.length} went live`, rows: live })}>{live.length} went live</button>}
            </p>
            {merges.length === 0 ? <Empty>Nothing merged.</Empty> : (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-7 @2xl:grid-cols-2">
                {scope.factories.map((factory) => {
                  const own = rows.filter((row) => row.prefix === factory.prefix);
                  return own.length === 0 ? null : (
                    <div key={factory.prefix}>
                      <h3 className="mb-1.5"><Key prefix={factory.prefix}>{factory.name}</Key></h3>
                      {own.slice(0, 5).map((row) => <Opens key={row.id} target={row.target} className="block w-full break-words border-t border-border/60 py-1.5 text-sm hover:underline">{row.title} <span className="tabular-nums text-muted-foreground">{row.detail}</span></Opens>)}
                      {own.length > 5 ? <button type="button" className={cn("mt-1.5 text-[13px] text-muted-foreground", OPENS)} onClick={() => openList({ title: `${own.length} merged, ${name(factory.prefix)}`, rows: own })}>{own.length - 5} more</button> : null}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
        {past !== null ? null : (
          <aside className="grid grid-cols-[minmax(0,1fr)] content-start gap-7 @2xl:grid-cols-2 @4xl:grid-cols-1">
            <section>
              <Heading>Coming up</Heading>
              {upcoming(scope, quota.quota, nightlyAt).map((event) => (
                <div key={`${event.at}${event.text}`} className="grid grid-cols-[5.25rem_minmax(0,1fr)] gap-2.5 border-t border-border/60 py-1.5 text-[13px]">
                  <span className="text-muted-foreground">{event.at === null ? "On hold" : when(event.at, scope.now)}</span>
                  {event.target === null ? <span>{event.text}</span> : <button type="button" className="min-w-0 cursor-pointer break-words text-left hover:underline" onClick={() => openTarget(event.target!)}>{event.text}</button>}
                </div>
              ))}
            </section>
            <Quota {...quota} />
          </aside>
        )}
      </div>
    </div>
  );
}

// ---------- Numbers ----------

const CHECK_LOOK: Record<CheckState, { text: string; look: ReactNode }> = {
  pass: { text: "passed", look: <Icon name="Check" className="inline size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" /> },
  fail: { text: "sent back", look: <Icon name="X" className="inline size-3.5 text-destructive" aria-hidden="true" /> },
  working: { text: "checking now", look: <Dot tone="on" /> },
  none: { text: "not started", look: <span aria-hidden="true" className="text-muted-foreground">–</span> },
  off: { text: "not needed", look: <span aria-hidden="true" className="text-muted-foreground/50">·</span> },
};
const Check = ({ state }: { state: CheckState }) => <span title={CHECK_LOOK[state].text}>{CHECK_LOOK[state].look}<span className="sr-only">{CHECK_LOOK[state].text}</span></span>;

function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn("min-w-0 rounded-[10px] border border-border px-3 py-2.5", className)}>{children}</section>;
}
const TILES: [ListId, string][] = [["working", "working"], ["answers", "need an answer"], ["needs", "need you"], ["stage:building", "building"], ["stage:qa", "in QA"], ["prs", "open PRs"], ["merged", "merged today"], ["hold", "on hold"]];
const COUNTS: [string, ListId][] = [["Working", "working"], ["Waiting to start", "stage:waiting"], ["Backlog", "stage:backlog"], ["Open PRs", "prs"], ["Merged today", "merged"], ["Live today", "live"]];
const compact = (value: number) => Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);
const CELL = "border-t border-border/60 px-1.5 py-1.5";

export function NumbersView({ quota, day: { day: all, error } }: { quota: QuotaRead; day: DayRead }) {
  const { scope, openBoard, openList, openTarget } = useUi();
  const prs = prsOf(scope);
  const merged = mergesOf(scope, scope.today);
  const shown = new Set(scope.factories.map((factory) => factory.prefix));
  const machines = useMachines();
  const agentWords = (threadId: string) => {
    const agent = scope.factories.flatMap((factory) => factory.agents ?? []).find((entry) => entry.threadId === threadId)!;
    return agent.startedAt === null ? agent.role : `${agent.role}, ${shortTime(scope.now - Date.parse(agent.startedAt))}`;
  };
  const overall: [string, string, (factory: (typeof scope.factories)[number]) => string | null][] = [
    ["Merged in all", "Since the factory started", ({ totals }) => String(totals.merged)],
    ["Review rounds per PR", "Middle value", ({ totals }) => (totals.pace.rounds.median === null ? null : String(Math.round(totals.pace.rounds.median * 10) / 10))],
    ["Sent back at least once", "Share of pull requests", ({ totals }) => (totals.pace.sentBack.sample === 0 ? null : `${Math.round((totals.pace.sentBack.prs / totals.pace.sentBack.sample) * 100)}%`)],
    ["Opened to ready", "Middle value", ({ totals }) => (totals.pace.readyMs.median === null ? null : shortTime(totals.pace.readyMs.median))],
    ["QA tests passed first time", "QA's first run of its hidden scenarios", ({ totals }) => (totals.scenarios === null || totals.scenarios.judged === 0 ? null : `${Math.round((totals.scenarios.passed / totals.scenarios.judged) * 100)}%`)],
    ["Tokens per task", "Middle value for merged tasks", ({ totals }) => (totals.tokensPerTask.median === null ? null : compact(totals.tokensPerTask.median))],
    ["Trouble after merge", "Merged pull requests with a revert, a failed build or a report", ({ totals }) => (totals.bugs === null ? null : String(totals.bugs))],
  ];
  return (
    <div className="text-[13px]">
      <h1 className="sr-only">Numbers</h1>
      <div className="mb-3 grid grid-cols-4 gap-px overflow-hidden rounded-[10px] border border-border bg-border @4xl:grid-cols-8">
        {TILES.map(([id, label]) => {
          const rows = rowsOf(scope, id);
          const body = <><span className={cn("block font-semibold leading-7 tracking-tight tabular-nums", rows === null ? "text-xs font-normal text-muted-foreground" : "text-[22px] @2xl:text-[26px]")}>{rows === null ? UNREAD : rows.length}</span><span className="text-[11.5px] leading-tight text-muted-foreground">{label}</span></>;
          return rows === null || rows.length === 0 ? <div key={id} className="bg-background p-2.5">{body}</div>
            : <button key={id} type="button" className="cursor-pointer bg-background p-2.5 text-left align-top hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring" onClick={() => openList({ id, prefix: null })}>{body}</button>;
        })}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 @4xl:grid-cols-12">
        <Panel className="@4xl:col-span-5">
          <Heading>{scope.factories.length > 1 ? "Factories side by side" : "This factory"}</Heading>
          <div className="overflow-x-auto">
            <table className="w-full tabular-nums">
              <thead><tr><th><span className="sr-only">Measure</span></th>{scope.factories.map((factory) => <th key={factory.prefix} className="px-1.5 pb-1 text-right"><button type="button" title={factory.name} className={OPENS} onClick={() => openBoard(factory.prefix)}><Key prefix={factory.prefix}>{factory.prefix}</Key></button></th>)}</tr></thead>
              <tbody>
                {COUNTS.map(([label, id]) => <tr key={label}><th scope="row" className={cn(CELL, "pl-0 text-left font-normal")}>{label}</th>{scope.factories.map((factory) => <td key={factory.prefix} className={cn(CELL, "text-right")}><Count id={id} prefix={factory.prefix} missing={id === "live" ? "–" : UNREAD} /></td>)}</tr>)}
                {overall.map(([label, about, read]) => <tr key={label}><th scope="row" title={about} className={cn(CELL, "pl-0 text-left font-normal")}>{label}</th>{scope.factories.map((factory) => { const value = read(factory); return <td key={factory.prefix} className={cn(CELL, "text-right", value === null || value === "0" ? "text-muted-foreground" : "")}>{value ?? "–"}</td>; })}</tr>)}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel className="@4xl:col-span-7">
          <Heading side="oldest first">Open pull requests</Heading>
          {prs.length === 0 ? <Empty>No pull request is open.</Empty> : (
            <>
              <table className="w-full tabular-nums">
                <thead><tr className="text-[11px] text-muted-foreground">
                  <th className="pb-1 text-left font-normal">PR</th><th className="px-1.5 text-left font-normal">Task</th><th className="hidden w-full @2xl:table-cell"><span className="sr-only">Title</span></th>
                  {(["Reviewer 1", "Reviewer 2", "Security", "QA"] as const).map((check, index) => <th key={check} className="px-1 text-center font-normal"><abbr className="no-underline" title={check}>{["R1", "R2", "Sec", "QA"][index]}</abbr></th>)}
                  <th className="px-1.5 text-left font-normal">Waits on</th><th className="text-right font-normal">Age</th>
                </tr></thead>
                <tbody>
                  {prs.map((pr) => (
                    <tr key={`${pr.prefix}#${pr.number}`}>
                      <td className={cn(CELL, "pl-0")}><button type="button" className={OPENS} aria-label={`Pull request ${pr.number}`} onClick={() => openTarget({ kind: "url", url: pr.url })}>#{pr.number}</button></td>
                      <td className={CELL}><Opens target={pr.taskId === null ? null : { kind: "task", taskId: pr.taskId }} className={pr.taskId === null ? "" : "hover:underline"}><Key prefix={pr.prefix}>{pr.taskKey}</Key></Opens></td>
                      <td className={cn(CELL, "hidden max-w-0 truncate @2xl:table-cell")} title={pr.title}>{pr.title}</td>
                      {([pr.checks.review1, pr.checks.review2, pr.checks.security, pr.checks.qa]).map((state, index) => <td key={index} className={cn(CELL, "px-1 text-center")}><Check state={state} /></td>)}
                      <td className={cn(CELL, "text-left @2xl:whitespace-nowrap")} title={`${pr.who}: ${pr.what}`}>{pr.who}</td>
                      <td className={cn(CELL, "pr-0 text-right")}><Age openedAt={pr.openedAt} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div aria-hidden="true" className="mt-2.5 flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-muted-foreground">
                {(Object.keys(CHECK_LOOK) as CheckState[]).map((state) => <span key={state} className="inline-flex items-center gap-1.5">{CHECK_LOOK[state].look}{CHECK_LOOK[state].text}</span>)}
              </div>
            </>
          )}
          {merged.length === 0 ? null : (
            <>
              <Heading className="mt-4" side={<Count id="merged" words={(count) => `all ${count} today`} />}>Merged last</Heading>
              {merged.slice(0, 3).map((merge) => {
                const row = mergeRow(merge.prefix, merge);
                return <div key={row.id} className="grid grid-cols-[4.75rem_minmax(0,1fr)_auto] items-center gap-2 border-t border-border/60 py-1.5"><Key prefix={merge.prefix}>{merge.taskKey}</Key><Opens target={row.target} className="truncate hover:underline">{merge.title}</Opens><span className="whitespace-nowrap text-muted-foreground">{row.detail}</span></div>;
              })}
            </>
          )}
        </Panel>
        <Panel className="@4xl:col-span-4">
          <Heading side="by machine">Working now</Heading>
          {machines.map((machine) => (
            <div key={machine.id} className="mb-2.5">
              <div className="flex flex-wrap justify-between gap-x-2"><span className="font-semibold">{machine.name}</span><span className="text-muted-foreground" title="Every thread on the machine takes a place, including work outside these factories."><Count id={machine.id} words={(count) => `${count} here`} />{machine.used === null && machine.limit === null ? "" : `, ${placesWords(machine.used, machine.limit)}`}</span></div>
              {(rowsOf(scope, machine.id) ?? []).map((row) => <Opens key={row.id} target={row.target} className="grid w-full grid-cols-[4.75rem_minmax(0,1fr)] gap-2 border-t border-border/60 py-1 hover:bg-state-hover"><Key prefix={row.prefix}>{row.label}</Key><span className="truncate">{agentWords(row.id)}</span></Opens>)}
            </div>
          ))}
        </Panel>
        <Panel className="@4xl:col-span-4">
          <Heading side="last 24 hours">Merged by hour</Heading>
          <LastDayChart height={92} />
          <Heading className="mt-4" side="today">Hours worked by role</Heading>
          {all === null ? <Empty>{error === null ? "Loading…" : "This can't be read right now."}</Empty> : <RoleHours day={all.factories.filter((factory) => shown.has(factory.prefix))} />}
        </Panel>
        <Panel className="@4xl:col-span-4"><Quota {...quota} /></Panel>
      </div>
    </div>
  );
}
