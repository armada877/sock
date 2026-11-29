import type { ResultEnvelope } from "../../contracts/index.ts";
import { connectController, type CallerKey, type ControllerClient } from "../../controller/client.ts";

export type ControllerLink = {
  call(tool: string, input: unknown): Promise<ResultEnvelope<unknown>>;
  close(): void;
};

export type Connect = (socketPath: string, caller: CallerKey) => Promise<ControllerClient>;

export function makeControllerLink(socketPath: string, caller: CallerKey, connect: Connect = connectController): ControllerLink {
  let client: ControllerClient | undefined;
  let connecting: Promise<ControllerClient> | undefined;

  const open = (): Promise<ControllerClient> => {
    const attempt = connect(socketPath, caller).then(
      (opened) => {
        client = opened;
        connecting = undefined;
        return opened;
      },
      (error: unknown) => {
        connecting = undefined;
        throw error;
      },
    );
    connecting = attempt;
    return attempt;
  };

  const connected = async (): Promise<ControllerClient> => {
    if (client?.isClosed()) client = undefined;
    return client ?? connecting ?? open();
  };

  return {
    async call(tool, input) {
      const current = await connected();
      try {
        return await current.call(tool, input);
      } finally {
        if (current.isClosed() && client === current) client = undefined;
      }
    },
    close() {
      client?.close();
      client = undefined;
      connecting = undefined;
    },
  };
}
