import type { DatabaseSync } from "node:sqlite";
import type { InstanceSource } from "../tools/instance.ts";
import { taskFields, taskState, type TaskFields, type TaskState } from "../contracts/index.ts";

const freeTextFields = taskFields.pick({ goal: true, constraints: true });
const structuredFields = taskFields.omit({ goal: true, constraints: true });
const END_STATES: TaskState[] = ["complete", "stopped", "failed"];

export type StoredTaskFields = Omit<TaskFields, "goal" | "constraints"> & Partial<Pick<TaskFields, "goal" | "constraints">>;

export type TaskRecord = {
  task_id: string;
  owner_id: string;
  target_id: string;
  instance_id: string;
  instance_source: InstanceSource;
  fields: StoredTaskFields | undefined;
  plan_path: string | null;
  report_path: string;
  state: TaskState;
  close_reason: string | null;
  closed_at: string | null;
  turn_at_send: number | null;
};

export type NewTask = Omit<TaskRecord, "fields" | "close_reason" | "closed_at" | "turn_at_send"> & { fields: TaskFields };

export type TaskStore = {
  insert(task: NewTask, at: Date): void;
  get(taskId: string): TaskRecord | undefined;
  setState(taskId: string, state: TaskState, at: Date): void;
  setTurnAtSend(taskId: string, turn: number): void;
  close(taskId: string, state: "complete" | "stopped", reason: string, at: Date): void;
};

type Row = Omit<TaskRecord, "fields" | "state"> & { fields_json: string | null; free_text_json: string | null; state: string };

const parse = (row: unknown): TaskRecord | undefined => {
  if (!row) return undefined;
  const { fields_json, free_text_json, state, ...rest } = row as Row;
  const fields =
    fields_json === null
      ? undefined
      : {
          ...structuredFields.parse(JSON.parse(fields_json)),
          ...(free_text_json === null ? {} : freeTextFields.parse(JSON.parse(free_text_json))),
        };
  return { ...rest, fields, state: taskState.parse(state) };
};

export function createTaskStore(db: DatabaseSync): TaskStore {
  const insert = db.prepare(
    `INSERT INTO tasks (task_id, owner_id, target_id, instance_id, instance_source, fields_json, free_text_json, plan_path, report_path, state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const select = db.prepare("SELECT * FROM tasks WHERE task_id = ?");
  const update = db.prepare(
    "UPDATE tasks SET state = ?, updated_at = ?, fields_json = CASE WHEN ? = 1 THEN NULL ELSE fields_json END, free_text_json = CASE WHEN ? = 1 THEN NULL ELSE free_text_json END WHERE task_id = ?",
  );
  const closeTask = db.prepare(
    "UPDATE tasks SET state = ?, close_reason = ?, closed_at = ?, updated_at = ?, fields_json = NULL, free_text_json = NULL WHERE task_id = ?",
  );
  const setTurn = db.prepare("UPDATE tasks SET turn_at_send = ? WHERE task_id = ?");
  return {
    setTurnAtSend(taskId, turn) {
      setTurn.run(turn, taskId);
    },
    insert(task, at) {
      const stamp = at.toISOString();
      const { goal, constraints, ...structured } = taskFields.parse(task.fields);
      insert.run(
        task.task_id,
        task.owner_id,
        task.target_id,
        task.instance_id,
        task.instance_source,
        JSON.stringify(structured),
        JSON.stringify({ goal, constraints }),
        task.plan_path,
        task.report_path,
        task.state,
        stamp,
        stamp,
      );
    },
    get: (taskId) => parse(select.get(taskId)),
    setState(taskId, state, at) {
      const ended = END_STATES.includes(state) ? 1 : 0;
      update.run(state, at.toISOString(), ended, ended, taskId);
    },
    close(taskId, state, reason, at) {
      const stamp = at.toISOString();
      closeTask.run(state, reason, stamp, stamp, taskId);
    },
  };
}
