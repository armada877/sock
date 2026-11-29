import type { TaskRecord } from "../store/tasks.ts";

export const CLOSED_MESSAGE = "The task is closed already. Nothing changed.";

export const isClosed = (task: TaskRecord): boolean => task.closed_at !== null;
