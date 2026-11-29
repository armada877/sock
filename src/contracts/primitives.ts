import { z } from "zod";

export const MAX_PATH_LENGTH = 4096;
export const MAX_ID_LENGTH = 128;
export const MAX_NAME_LENGTH = 64;
export const MAX_SHORT_TEXT_LENGTH = 512;
export const MAX_TEXT_LENGTH = 8192;
export const MAX_LIST_LENGTH = 64;
export const MAX_READ_LINES = 500;
export const MAX_WAIT_SECONDS = 60;

export const identifier = z
  .string()
  .min(1)
  .max(MAX_ID_LENGTH)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);

export const name = z.string().min(1).max(MAX_NAME_LENGTH).regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/);

export const modelName = z
  .string()
  .min(1)
  .max(MAX_NAME_LENGTH)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);

export const shortText = z.string().min(1).max(MAX_SHORT_TEXT_LENGTH);

export const text = z.string().min(1).max(MAX_TEXT_LENGTH);

export const absolutePath = z
  .string()
  .min(1)
  .max(MAX_PATH_LENGTH)
  .refine((value) => value.startsWith("/"), "path must be absolute")
  .refine((value) => !value.includes("\0"), "path must not contain NUL")
  .refine((value) => !value.split("/").includes(".."), "path must not contain ..");

export const timestamp = z.iso.datetime();

export const boundedList = <Item extends z.ZodType>(item: Item) =>
  z.array(item).max(MAX_LIST_LENGTH);

export const role = z.enum(["hypervisor", "orchestrator", "worker", "assistant"]);
export type Role = z.infer<typeof role>;

export const provider = z.enum(["claude", "pi"]);
export type Provider = z.infer<typeof provider>;

export const transport = z.enum(["terminal_prompt", "managed_runtime"]);
export type Transport = z.infer<typeof transport>;
