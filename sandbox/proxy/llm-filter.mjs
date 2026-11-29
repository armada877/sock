import http from "node:http";
import fs from "node:fs";

const MAX_BODY_BYTES = 32 * 1024 * 1024;
const RULES = [
  { method: "GET", path: "/v1/models" },
  { method: "POST", path: "/v1/chat/completions" },
];

export function isAllowed(method, url) {
  return RULES.some((rule) => rule.method === method && rule.path === url);
}

export function parseEndpoint(text) {
  const [kind, ...rest] = text.split(":");
  if (kind === "unix") return { socketPath: rest.join(":") };
  if (kind === "tcp") return { host: rest[0], port: Number(rest[1]) };
  throw new Error(`bad endpoint ${text}`);
}

export function makeServer(upstreamEndpoint, llmPort) {
  if (!llmPort) throw new Error("LLM_PORT is not set");
  const upstreamHost = `localhost:${llmPort}`;
  return http.createServer((request, response) => {
    if (!isAllowed(request.method ?? "", request.url ?? "")) {
      response.writeHead(403, { "content-type": "text/plain" }).end("blocked by the sandbox filter\n");
      return;
    }
    if (Number(request.headers["content-length"] ?? 0) > MAX_BODY_BYTES) {
      response.writeHead(413).end();
      return;
    }
    const headers = { ...request.headers, host: upstreamHost };
    delete headers.connection;
    delete headers.origin;
    delete headers.upgrade;
    const upstream = http.request({ ...upstreamEndpoint, path: request.url, method: request.method, headers }, (reply) => {
      response.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(response);
    });
    upstream.on("error", () => {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
    let received = 0;
    request.on("data", (chunk) => {
      received += chunk.length;
      if (received <= MAX_BODY_BYTES || response.headersSent) return;
      request.unpipe(upstream);
      upstream.destroy();
      response.writeHead(413, { connection: "close" }).end(() => request.socket.destroy());
    });
    request.pipe(upstream);
  });
}

export function listen(server, endpoint) {
  if (endpoint.socketPath) {
    fs.rmSync(endpoint.socketPath, { force: true });
    process.umask(0o177);
    server.listen(endpoint.socketPath);
    return;
  }
  server.listen(endpoint.port, endpoint.host);
}

if (import.meta.main) {
  listen(makeServer(parseEndpoint(process.env.FILTER_UPSTREAM), process.env.LLM_PORT), parseEndpoint(process.env.FILTER_LISTEN));
}
