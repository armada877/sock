import type { Evidence, ResultEnvelope } from "../contracts/index.ts";
import { HcError } from "../adapters/hc/link.ts";
import type { ToolContext } from "./handler.ts";
import { refuse } from "./result.ts";

export const failureFromHost = <Data>(context: ToolContext, error: unknown, evidence: Evidence[]): ResultEnvelope<Data> => {
  if (error instanceof HcError) {
    return refuse(context, "failed", error.code, error.message, evidence);
  }
  throw error;
};

export const isNotFound = (error: unknown): boolean =>
  error instanceof HcError && (error.code === "hc_not_found" || error.code === "hc_finished");

export const isHostFailure = (error: unknown): boolean => error instanceof HcError;

export const isUnavailable = (error: unknown): boolean =>
  error instanceof HcError && error.code === "hc_unavailable";
