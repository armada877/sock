import type { Readable } from "node:stream";

const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;

export const DEFAULT_MAX_FRAME_BYTES = 1024 * 1024;

export class FrameTooLargeError extends Error {
  maxFrameBytes: number;

  constructor(maxFrameBytes: number) {
    super(`A frame is larger than ${maxFrameBytes} bytes.`);
    this.maxFrameBytes = maxFrameBytes;
  }
}

export type LineSplitter = { push(chunk: Uint8Array): string[] };

export function makeLineSplitter(maxFrameBytes: number = DEFAULT_MAX_FRAME_BYTES): LineSplitter {
  const decoder = new TextDecoder();
  let partial: Buffer = Buffer.alloc(0);
  return {
    push(chunk) {
      let pending = Buffer.concat([partial, chunk]);
      const frames: string[] = [];
      let index = pending.indexOf(LINE_FEED);
      while (index !== -1) {
        if (index > maxFrameBytes) throw new FrameTooLargeError(maxFrameBytes);
        const end = index > 0 && pending[index - 1] === CARRIAGE_RETURN ? index - 1 : index;
        frames.push(decoder.decode(pending.subarray(0, end)));
        pending = pending.subarray(index + 1);
        index = pending.indexOf(LINE_FEED);
      }
      if (pending.length > maxFrameBytes) throw new FrameTooLargeError(maxFrameBytes);
      partial = Buffer.from(pending);
      return frames;
    },
  };
}

export function readLines(
  input: Readable,
  onLine: (line: string) => void,
  onFrameTooLarge: (error: FrameTooLargeError) => void = () => undefined,
  maxFrameBytes: number = DEFAULT_MAX_FRAME_BYTES,
): void {
  const splitter = makeLineSplitter(maxFrameBytes);
  let rejected = false;
  input.on("data", (chunk: Buffer | string) => {
    if (rejected) return;
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    let lines: string[];
    try {
      lines = splitter.push(bytes);
    } catch (error) {
      if (!(error instanceof FrameTooLargeError)) throw error;
      rejected = true;
      onFrameTooLarge(error);
      input.destroy();
      return;
    }
    for (const line of lines) onLine(line);
  });
}
