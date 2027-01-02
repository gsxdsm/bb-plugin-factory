// Pieces the four Overview views share: counts that open their list, task rows, the hour chart,
// quota and the numbers by role and machine.
import { createContext, useContext } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { OverviewDay, OverviewNeed, OverviewQuota, OverviewTask } from "./overview-rpc";
import { mergesByHour, plural, shortTime, type OverviewView } from "./overview";
import { NO_MACHINE, isOldPr, roleHours, rowsOf, type ListId, type Row, type Scope, type Target } from "./overview-lists";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

// Checked for color blindness and contrast on bb's light and dark backgrounds. A factory is never
// shown by its color alone, so one past the last color can be gray.
const FACTORY_COLORS = ["#338ced", "#e76624", "#00a888", "#b065e0", "#a88a00", "#e0528f"];
export const factoryColor = (slot: number): string => FACTORY_COLORS[slot] ?? "#808080";

export type Action = "start" | "resume" | "decided";
/** A list on screen: one the scope can rebuild as things change, or a fixed one. */
export type OpenList = { id: ListId; prefix: string | null } | { title: string; rows: Row[] };

export type OverviewUi = {
  scope: Scope;
  /** More than one factory exists, so their colors and names tell them apart. */
  many: boolean;
  color: (prefix: string) => string;
  name: (prefix: string) => string;
  openList: (list: OpenList) => void;
  openTarget: (target: Target) => void;
  openView: (view: OverviewView, day?: string | null) => void;
  openBoard: (prefix: string) => void;
  newTask: (prefix: string | null) => void;
  act: (action: Action, need: OverviewNeed) => void;
  /** Task keys with an action on its way. */
  acting: ReadonlySet<string>;
};
const UiContext = createContext<OverviewUi | null>(null);
export const OverviewUiProvider = UiContext.Provider;
export function useUi(): OverviewUi {
  const ui = useContext(UiContext);
  if (ui === null) throw new Error("The overview's parts need its page around them.");
  return ui;
}

export const scopeTo = (scope: Scope, prefix: string | null): Scope => (prefix === null ? scope : { ...scope, factories: scope.factories.filter((factory) => factory.prefix === prefix) });

export const OPENS = "cursor-pointer rounded-sm underline decoration-muted-foreground/50 decoration-dotted underline-offset-[3px] hover:decoration-current hover:decoration-solid focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
export const UNREAD = "can't read";
const factoryVar = (color: string) => ({ "--f": color }) as CSSProperties;

/** A number that opens the list behind it. */
export function Count({ id, prefix = null, words, missing = UNREAD, className }: { id: ListId; prefix?: string | null; words?: (count: number) => string; missing?: string; className?: string }) {
  const { scope, openList } = useUi();
  const rows = rowsOf(scopeTo(scope, prefix), id);
  if (rows === null) return <span className={cn("whitespace-nowrap text-[13px] font-normal tracking-normal text-muted-foreground", className === undefined ? "" : "text-xs")}>{missing}</span>;
  const text = words?.(rows.length) ?? String(rows.length);
  return rows.length === 0
    ? <span className={cn("tabular-nums", words === undefined ? "text-muted-foreground" : "", className)}>{text}</span>
    : <button type="button" className={cn("tabular-nums", OPENS, className)} onClick={() => openList({ id, prefix })}>{text}</button>;
}

/** A task's key, or a factory's, with that factory's color. */
export function Key({ prefix, children, className }: { prefix: string; children: ReactNode; className?: string }) {
  const { color } = useUi();
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] font-semibold tabular-nums", className)}>
      <span aria-hidden="true" className="size-2 shrink-0 rounded-[2px]" style={{ background: color(prefix) }} />
      {children}
    </span>
  );
}

export function Dot({ tone }: { tone: "on" | "bad" | "off" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-[7px] shrink-0 rounded-full",
        tone === "on" ? "bg-emerald-500 ring-[3px] ring-emerald-500/20" : tone === "bad" ? "bg-destructive" : "border-[1.5px] border-muted-foreground",
      )}
    />
  );
}

export function Opens({ target, className, children }: { target: Target | null; className?: string; children: ReactNode }) {
  const { openTarget } = useUi();
  if (target === null) return <span className={className}>{children}</span>;
  return <button type="button" className={cn("cursor-pointer text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring", className)} onClick={() => openTarget(target)}>{children}</button>;
}

/** Key, title and one line of detail, with room for an age or a button. */
export function LineItem({ prefix, label, title, detail, target, side }: { prefix: string; label: string; title: string; detail: string; target: Target | null; side?: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.75rem_minmax(0,1fr)_auto] items-center gap-x-2.5 border-t border-border/60 py-2 first:border-t-0">
      <Key prefix={prefix}>{label}</Key>
      <div className="min-w-0">
        <Opens target={target} className={cn("max-w-full break-words text-sm font-medium", OPENS)}>{title}</Opens>
        <div className="break-words text-xs text-muted-foreground">{detail}</div>
      </div>
      {side}
    </div>
  );
}

export const Age = ({ openedAt }: { openedAt: string }) => {
  const { scope } = useUi();
  const old = isOldPr({ openedAt }, scope.now);
  return <span className={cn("whitespace-nowrap text-[13px] tabular-nums", old ? "text-destructive" : "text-muted-foreground")} title={old ? "Open for more than 12 hours" : undefined}>{shortTime(scope.now - Date.parse(openedAt))}</span>;
};

export function Heading({ children, side, className }: { children: ReactNode; side?: ReactNode; className?: string }) {
  return (
    <h2 className={cn("mb-2 flex items-baseline gap-2 text-sm font-semibold", className)}>
      {children}
      {side === undefined || side === "" ? null : <>{" "}<span className="text-[13px] font-normal text-muted-foreground">{side}</span></>}
    </h2>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="py-2 text-sm text-muted-foreground">{children}</p>;

export function ViewLink({ view, children }: { view: OverviewView; children: ReactNode }) {
  const { openView } = useUi();
  return (
    <button type="button" className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-sm text-sm font-medium hover:underline hover:underline-offset-4 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" onClick={() => openView(view)}>
      {children}
      <Icon name="ChevronRight" className="size-3.5" aria-hidden="true" />
    </button>
  );
}

// ---------- Charts and bars ----------

export function Legend() {
  const { scope, color, many } = useUi();
  if (!many) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-muted-foreground">
      {scope.factories.map((factory) => (
        <span key={factory.prefix} className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-[2px]" style={{ background: color(factory.prefix) }} />
          {factory.name}
        </span>
      ))}
    </div>
  );
}

const HOUR_MS = 60 * 60_000;
const hourName = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric" });
/** Merges per hour, one color per factory. A bar opens the merges behind it. */
export function HourChart({ merges, start, hours, height }: { merges: readonly (Row & { at: number })[]; start: number; hours: number; height: number }) {
  const { scope, color, openList } = useUi();
  const buckets = mergesByHour(merges, start, hours);
  const peak = Math.max(...buckets.map((bucket) => bucket.total));
  // A lone merge shouldn't fill the chart.
  const top = Math.max(4, peak);
  const midnight = (at: number) => new Date(at).getHours() === 0;
  return (
    <div role="group" aria-label={`Merged by hour, ${merges.length} in all`}>
      <div className="flex items-end gap-[2px] border-b border-border" style={{ height }}>
        {buckets.map((bucket, index) => {
          const end = bucket.start + HOUR_MS;
          const text = `${hourName(bucket.start)} to ${hourName(end)}: ${bucket.total} merged`;
          const frame = cn("relative flex h-full min-w-0 flex-1 flex-col justify-end gap-[2px]", index > 0 && midnight(bucket.start) ? "border-l border-dashed border-muted-foreground/60" : "");
          if (bucket.total === 0) return <span key={bucket.start} className={frame} title={text} />;
          return (
            <button
              key={bucket.start}
              type="button"
              title={text}
              aria-label={text}
              className={cn(frame, "cursor-pointer hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring")}
              onClick={() => openList({ title: text, rows: merges.filter((merge) => merge.at >= bucket.start && merge.at < end) })}
            >
              {bucket.total === peak ? <span className="text-center text-[11px] leading-none tabular-nums">{peak}</span> : null}
              {scope.factories.filter((factory) => bucket.counts[factory.prefix] !== undefined).reverse().map((factory, layer) => (
                <span key={factory.prefix} className={cn("block w-full shrink-0", layer === 0 ? "rounded-t-[3px]" : "")} style={{ background: color(factory.prefix), height: `${(bucket.counts[factory.prefix]! / top) * 84}%` }} />
              ))}
            </button>
          );
        })}
      </div>
      <div aria-hidden="true" className="relative mt-1 h-4 text-[11px] text-muted-foreground">
        {buckets.map((bucket, index) => (index % 6 === 0 ? <span key={bucket.start} className="absolute whitespace-nowrap" style={{ left: `${(index / hours) * 100}%` }}>{hourName(bucket.start)}</span> : null))}
      </div>
    </div>
  );
}

function Bar({ share, tone = "plain" }: { share: number; tone?: "plain" | "low" | "mid" }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-muted">
      <div className={cn("h-full rounded-full", tone === "low" ? "bg-destructive" : tone === "mid" ? "bg-amber-500" : "bg-foreground")} style={{ width: `${Math.min(100, Math.max(0, share * 100))}%` }} />
    </div>
  );
}

/** A time close to now: "4:15 PM", "Thu 4:15 PM", or "Jan 12" when it's over a week away. */
export function when(at: number, now: number): string {
  const date = new Date(at), today = new Date(now);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === today.toDateString()) return time;
  return Math.abs(at - now) < 6.5 * 24 * HOUR_MS ? `${date.toLocaleDateString(undefined, { weekday: "short" })} ${time}` : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

type Provider = OverviewQuota["providers"][number];
function quotaWords(provider: Provider, now: number): string {
  const resets = provider.resetsAt === null ? null : `Resets ${when(provider.resetsAt, now)}`;
  const pace = provider.state === "used_up" ? "used up"
    : provider.state === "on_pace" ? "on pace"
    : provider.state === "runs_out" && provider.runsOutAt !== null ? `runs out ${when(provider.runsOutAt, now)} at this pace` : null;
  return [resets, pace].filter((part) => part !== null).join(" · ") || "No reset time";
}

export function Quota({ quota, error }: { quota: OverviewQuota | null; error: string | null }) {
  const { scope } = useUi();
  return (
    <section>
      <Heading>Quota left</Heading>
      {quota === null ? <Empty>{error === null ? "Reading quota…" : "Quota can't be read right now."}</Empty> : quota.providers.length === 0 ? <Empty>No provider reports a quota.</Empty> : (
        <div className="grid gap-3">
          {quota.providers.map((provider) => (
            <div key={provider.id}>
              <div className="mb-1 flex justify-between gap-2 text-[13px]">
                <span className="font-medium">{provider.name}</span>
                <span className="whitespace-nowrap tabular-nums" title={provider.limit ?? undefined}>{provider.remaining === null ? (provider.state === "signed_out" ? "signed out" : UNREAD) : `${Math.round(provider.remaining)}% left`}</span>
              </div>
              {provider.remaining === null ? null : <Bar share={provider.remaining / 100} tone={provider.state === "used_up" || provider.remaining < 15 ? "low" : provider.state === "runs_out" ? "mid" : "plain"} />}
              {provider.remaining === null ? null : <div className="mt-1 text-xs text-muted-foreground">{quotaWords(provider, scope.now)}</div>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Machines with an agent of these factories, or that could take one. */
export function useMachines(): { id: ListId; name: string; count: number | null; used: number | null; limit: number | null }[] {
  const { scope } = useUi();
  const machines = scope.machines.map((machine) => ({ id: `machine:${machine.id}` as ListId, name: machine.name, count: rowsOf(scope, `machine:${machine.id}`)?.length ?? null, used: machine.used, limit: machine.limit }));
  const unknown = rowsOf(scope, NO_MACHINE)?.length ?? 0;
  return unknown === 0 ? machines : [...machines, { id: NO_MACHINE, name: "Unknown machine", count: unknown, used: null, limit: null }];
}

export function placesWords(used: number | null, limit: number | null): string {
  if (limit === null) return used === null ? "" : `${used} ${plural(used, "thread")} running`;
  return used === null ? `${limit} places for agents` : `${used} of ${limit} places taken`;
}

export function Machines() {
  const machines = useMachines();
  return (
    <section>
      <Heading>Machines</Heading>
      {machines.length === 0 ? <Empty>No machine is set up for these factories.</Empty> : (
        <div className="grid gap-3">
          {machines.map((machine) => (
            <div key={machine.id}>
              <div className="mb-1 flex justify-between gap-2 text-[13px]">
                <span className="font-medium">{machine.name}</span>
                <Count id={machine.id} words={(count) => `${count} ${plural(count, "agent")}`} />
              </div>
              {machine.used === null || machine.limit === null ? null : <Bar share={machine.used / Math.max(1, machine.limit)} />}
              <div className="mt-1 text-xs text-muted-foreground" title="Every thread on the machine takes a place, including work outside these factories.">{placesWords(machine.used, machine.limit)}</div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

const workTime = (ms: number) => (ms < HOUR_MS ? `${Math.max(1, Math.round(ms / 60_000))}m` : `${Math.round(ms / HOUR_MS)}h`);
export function RoleHours({ day }: { day: OverviewDay["factories"] }) {
  const roles = roleHours(day);
  const most = Math.max(1, ...roles.map((role) => role.ms));
  if (roles.length === 0) return <Empty>No finished work yet.</Empty>;
  return (
    <dl className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)_2.5rem] items-center gap-x-2.5 gap-y-1.5 text-[13px]">
      {roles.map((role, index) => (
        <div key={role.label} className="contents">
          <dt className="truncate">{role.label}</dt>
          <dd aria-hidden="true"><span className={cn("block h-2.5 rounded-r-[3px]", index === 0 ? "bg-foreground" : "bg-muted-foreground/60")} style={{ width: `${(role.ms / most) * 100}%` }} /></dd>
          <dd className="text-right font-medium tabular-nums">{workTime(role.ms)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A task's card on the line. */
export function TaskTile({ prefix, task, colored }: { prefix: string; task: OverviewTask; colored: boolean }) {
  const { scope, color, openTarget } = useUi();
  return (
    <button
      type="button"
      title={task.title}
      onClick={() => openTarget({ kind: "task", taskId: task.id })}
      style={factoryVar(color(prefix))}
      className={cn(
        "relative z-[1] grid w-full min-w-0 cursor-pointer gap-px rounded-lg border bg-background px-2 py-1.5 text-left shadow-sm hover:border-[var(--f)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        task.bad ? "border-destructive/60" : "border-border",
        colored ? "border-l-[3px] border-l-[var(--f)]" : "",
      )}
    >
      <span className="flex items-center gap-1.5 whitespace-nowrap text-[13px] font-semibold tabular-nums">
        <Dot tone={task.bad ? "bad" : task.on ? "on" : "off"} />
        {task.key}
        {task.openedAt === null ? null : <span className="ml-auto text-[11px] font-normal"><Age openedAt={task.openedAt} /></span>}
      </span>
      <span className="line-clamp-2 break-words text-[11.5px] leading-snug text-muted-foreground">{task.need === "start" ? "Needs your go" : task.note}</span>
    </button>
  );
}
