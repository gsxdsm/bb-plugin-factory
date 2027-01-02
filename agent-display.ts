export type AgentStatusTone = "working" | "attention" | "error" | "idle";

export const TONE_TEXT: Record<AgentStatusTone, string> = {
  working: "text-sky-600 dark:text-sky-400",
  attention: "text-amber-600 dark:text-amber-400",
  error: "text-destructive",
  idle: "text-muted-foreground",
};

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
