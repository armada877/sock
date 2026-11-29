import type { SendOutcome, TextSender } from "../sender.ts";
import type { HcCore } from "./core.ts";
import { HcError } from "./link.ts";

const SEND_TIMEOUT_MS = 20_000;

const outcomeOfFailure = (error: unknown): SendOutcome => {
  if (error instanceof HcError && (error.kind === "status_mismatch" || error.kind === "unavailable")) return "busy";
  if (error instanceof HcError && error.code === "hc_blocked") return "not_sent";
  return "uncertain";
};

export const makeHcSender = (core: HcCore): TextSender => ({
  async submit(record, text, observed) {
    if (record.address === undefined || record.core_id !== core.coreId()) return { outcome: "not_sent", turn: null };
    try {
      const sent = await core.link.call(
        "terminal.send",
        { terminal: record.address, text, ...(observed === "idle" ? { if: "idle" as const } : {}) },
        SEND_TIMEOUT_MS,
      );
      return { outcome: sent.started === true ? "activity_seen" : "uncertain", turn: sent.turn };
    } catch (error) {
      return { outcome: outcomeOfFailure(error), turn: null };
    }
  },
});
