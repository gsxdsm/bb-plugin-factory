export const TASK_TITLE_MAX = 500;
export const TASK_SHORT_TITLE_MAX = 200;
export const TASK_DESCRIPTION_MAX = 30_000;
export const TASK_PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
