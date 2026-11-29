import assert from "node:assert/strict";
import { test } from "node:test";
import { PassThrough } from "node:stream";
import { DEFAULT_MAX_FRAME_BYTES, FrameTooLargeError, makeLineSplitter, readLines } from "../../src/framing/lines.ts";

test("U+2028 and U+2029 stay inside a frame", () => {
  const text = JSON.stringify({ a: "x y z" });
  const frames = makeLineSplitter().push(Buffer.from(`${text}\n`));
  assert.deepEqual(frames, [text]);
  assert.equal(JSON.parse(frames[0]!).a, "x y z");
});

test("a frame split over three chunks is joined", () => {
  const splitter = makeLineSplitter();
  assert.deepEqual(splitter.push(Buffer.from('{"a"')), []);
  assert.deepEqual(splitter.push(Buffer.from(":1")), []);
  assert.deepEqual(splitter.push(Buffer.from("}\n")), ['{"a":1}']);
});

test("a multi-byte character split between chunks decodes", () => {
  const bytes = Buffer.from("é€\n");
  const splitter = makeLineSplitter();
  assert.deepEqual(splitter.push(bytes.subarray(0, 1)), []);
  assert.deepEqual(splitter.push(bytes.subarray(1, 4)), []);
  assert.deepEqual(splitter.push(bytes.subarray(4)), ["é€"]);
});

test("CR before LF is removed and many frames in one chunk split", () => {
  assert.deepEqual(makeLineSplitter().push(Buffer.from("a\r\nb\nc")), ["a", "b"]);
});

test("a partial frame over the cap is refused", () => {
  const splitter = makeLineSplitter(8);
  assert.deepEqual(splitter.push(Buffer.from("12345")), []);
  assert.throws(() => splitter.push(Buffer.from("6789")), FrameTooLargeError);
});

test("a frame at the cap passes and a complete frame over the cap is refused", () => {
  assert.deepEqual(makeLineSplitter(4).push(Buffer.from("abcd\n")), ["abcd"]);
  assert.throws(() => makeLineSplitter(4).push(Buffer.from("abcde\n")), FrameTooLargeError);
});

test("the default cap is 1 MiB", () => {
  assert.equal(DEFAULT_MAX_FRAME_BYTES, 1024 * 1024);
  assert.throws(() => makeLineSplitter().push(Buffer.alloc(DEFAULT_MAX_FRAME_BYTES + 1, 97)), FrameTooLargeError);
});

test("readLines reports the oversize frame once and closes the input", () => {
  const input = new PassThrough();
  const lines: string[] = [];
  let reports = 0;
  readLines(input, (line) => lines.push(line), () => reports++, 4);
  input.write("ok\n");
  input.write("123456");
  input.write("789\n");
  assert.deepEqual(lines, ["ok"]);
  assert.equal(reports, 1);
  assert.equal(input.destroyed, true);
});
