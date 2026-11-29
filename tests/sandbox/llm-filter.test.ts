import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAllowed, makeServer } from "../../sandbox/proxy/llm-filter.mjs";

const ALLOWED: Array<[string, string]> = [
  ["GET", "/v1/models"],
  ["POST", "/v1/chat/completions"],
];

const REFUSED: Array<[string, string]> = [
  ["POST", "/api/pull"],
  ["POST", "/api/push"],
  ["POST", "/api/create"],
  ["DELETE", "/api/delete"],
  ["POST", "/api/copy"],
  ["GET", "/api/chat"],
  ["POST", "/api/tags"],
  ["GET", "/v1/models/x"],
  ["GET", "/v1/models?x=1"],
  ["POST", "/v1/chat/completions?x=1"],
  ["POST", "/api/chat"],
  ["GET", "/api/tags"],
  ["POST", "/api/generate"],
  ["POST", "/api/embed"],
  ["POST", "/api/show"],
  ["GET", "/v1/chat/completions"],
  ["POST", "/v1/models"],
  ["POST", "/api/chat/../pull"],
  ["POST", "/api/pull?next=/api/chat"],
  ["POST", "http://localhost:8000/api/pull"],
];

test("the filter allows exactly the listed methods and paths", () => {
  for (const [method, path] of ALLOWED) assert.equal(isAllowed(method, path), true, `${method} ${path}`);
  for (const [method, path] of REFUSED) assert.equal(isAllowed(method, path), false, `${method} ${path}`);
});

test("the filter forwards allowed requests with a local Host header and answers 403 otherwise", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-"));
  const socketPath = join(dir, "u.sock");
  const upstream = http.createServer((request, response) => response.end(String(request.headers.host)));
  await new Promise<void>((resolve) => upstream.listen(socketPath, resolve));
  const filter = makeServer({ socketPath }, "4321");
  await new Promise<void>((resolve) => filter.listen(0, "127.0.0.1", resolve));
  const port = (filter.address() as { port: number }).port;
  const call = (method: string, path: string) =>
    new Promise<{ status: number; body: string }>((resolve) => {
      http.request({ port, method, path, headers: { host: "sb-proxy:4321" } }, (reply) => {
        let body = "";
        reply.on("data", (chunk) => (body += chunk)).on("end", () => resolve({ status: reply.statusCode ?? 0, body }));
      }).end();
    });
  try {
    const allowed = await call("GET", "/v1/models");
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body, "localhost:4321");
    assert.equal((await call("POST", "/api/pull")).status, 403);
  } finally {
    filter.close();
    upstream.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the filter refuses to start without the model server port", () => {
  assert.throws(() => makeServer({ socketPath: "/nonexistent" }, undefined), /LLM_PORT is not set/);
  assert.throws(() => makeServer({ socketPath: "/nonexistent" }, ""), /LLM_PORT is not set/);
});

const MIB = 1024 * 1024;

async function postChunked(megabytes: number) {
  const dir = mkdtempSync(join(tmpdir(), "sf-"));
  const socketPath = join(dir, "u.sock");
  let seen = 0;
  const upstream = http.createServer((request, response) => {
    request.on("data", (chunk) => (seen += chunk.length)).on("end", () => response.end("ok"));
  });
  await new Promise<void>((resolve) => upstream.listen(socketPath, resolve));
  const filter = makeServer({ socketPath }, "8000");
  await new Promise<void>((resolve) => filter.listen(0, "127.0.0.1", resolve));
  const port = (filter.address() as { port: number }).port;
  try {
    const status = await new Promise<number>((resolve) => {
      const request = http.request({ port, method: "POST", path: "/v1/chat/completions", headers: { "transfer-encoding": "chunked" } }, (reply) => {
        resolve(reply.statusCode ?? 0);
        reply.resume();
      });
      request.on("error", () => resolve(0));
      const chunk = Buffer.alloc(MIB);
      let sent = 0;
      const write = () => {
        while (sent < megabytes) {
          sent += 1;
          if (!request.write(chunk)) return void request.once("drain", write);
        }
        request.end();
      };
      write();
    });
    return { status, seen };
  } finally {
    filter.closeAllConnections();
    filter.close();
    upstream.closeAllConnections();
    upstream.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the filter cuts a chunked body over 32 MiB with 413", async () => {
  const { status, seen } = await postChunked(40);
  assert.equal(status, 413);
  assert.ok(seen <= 33 * MIB, `upstream saw ${seen} bytes`);
});

test("the filter passes a chunked body under 32 MiB", async () => {
  const { status, seen } = await postChunked(8);
  assert.equal(status, 200);
  assert.equal(seen, 8 * MIB);
});

test("the filter removes the origin and upgrade headers before it forwards", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sf-"));
  const socketPath = join(dir, "u.sock");
  const upstream = http.createServer((request, response) => response.end(JSON.stringify([request.headers.origin, request.headers.upgrade])));
  await new Promise<void>((resolve) => upstream.listen(socketPath, resolve));
  const filter = makeServer({ socketPath }, "8000");
  await new Promise<void>((resolve) => filter.listen(0, "127.0.0.1", resolve));
  const port = (filter.address() as { port: number }).port;
  try {
    const body = await new Promise<string>((resolve) => {
      http.request({ port, method: "GET", path: "/v1/models", headers: { origin: "http://x", upgrade: "websocket" } }, (reply) => {
        let text = "";
        reply.on("data", (chunk) => (text += chunk)).on("end", () => resolve(text));
      }).end();
    });
    assert.equal(body, "[null,null]");
  } finally {
    filter.close();
    upstream.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
