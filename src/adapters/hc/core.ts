import type { z } from "zod";
import type { HcLink } from "./link.ts";
import type { hcHelloResult } from "./schemas.ts";

export type HcHelloResult = z.infer<typeof hcHelloResult>;
export type HcCore = { link: HcLink; coreId(): string; setCoreId(id: string): void; hello: HcHelloResult };

async function connectMainLink(openLink: () => HcLink) {
  const link = openLink();
  try {
    const hello = await link.call("hello", {});
    const status = await link.call("server.status", {});
    return { link, hello, coreId: status.core.id };
  } catch (error) {
    link.close();
    throw new Error(`hc is not reachable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function openHcCore(openLink: () => HcLink): Promise<HcCore> {
  const opened = await connectMainLink(openLink);
  let coreId = opened.coreId;
  return {
    link: opened.link,
    hello: opened.hello,
    coreId: () => coreId,
    setCoreId(id) {
      coreId = id;
    },
  };
}

export async function reopenHcCore(core: HcCore, openLink: () => HcLink): Promise<void> {
  const opened = await connectMainLink(openLink);
  core.link.close();
  core.link = opened.link;
  core.hello = opened.hello;
}
