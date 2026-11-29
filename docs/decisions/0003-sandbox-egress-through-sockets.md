# 0003: Sandbox egress goes through Unix sockets

## Status

Accepted for the sandbox probe, 2026-10-26.
Updated 2026-11-06: the port of the local model server is the host setting
`SANDBOX_LLM_PORT`, written as `<LLM port>` below.

## Context

The agent container must reach only `api.anthropic.com:443` and the host
LLM server. An `--internal` Podman network has no route out, and a container
cannot join it and use pasta networking too. So one container has the route
out, and a second container joins the two sides. Some local model servers
refuse a request with a Host header that is not local.

## Decision

- `sb-gate` uses pasta with `-T,<LLM port>,--no-map-gw,--outbound-if4,<default
  route interface>`. Only the host loopback LLM port is reachable. The
  outbound binding stops connections to other host addresses, such as a
  bridge address and a tailnet address.
- `sb-gate` runs an HTTP filter on the Unix socket `llm.sock`. The filter
  allows only `GET /v1/models` and `POST /v1/chat/completions`. It refuses all
  other paths and methods. It refuses a query string. It sets the Host header to
  `localhost:<LLM port>`.
- `sb-gate` runs tinyproxy on `127.0.0.1:3128`. Only the CONNECT target
  `api.anthropic.com:443` passes. IP addresses, other ports, other names, and
  plain HTTP are refused.
- `sb-proxy` is only on the `--internal` network `sb-internal`. It runs the
  same filter on the TCP LLM port and a TCP forward on port 3128. Both go to
  the Unix sockets in the volume `sb-llm-sock`.
- The agent container runs a local forward from `localhost:<LLM port>` to
  `sb-proxy:<LLM port>`.
- The sockets have mode 600. Both proxy containers run as `nobody`.
- All three containers have a read-only root, no capabilities,
  `no-new-privileges`, and a limit on processes. Each writable path is a
  tmpfs or a volume.
- The LLM server and its settings do not change.

## Consequences

- The agent container has no route out except through `sb-proxy`.
- A model server on the host can serve other clients too. No allowed route
  returns the data of another client. Timing is the exception: a shared prompt
  cache can show if another client sent the same prompt.
- The sandbox must not depend on a narrow host listener. The filter of Socket
  is the only narrow path for the sandbox.
- `sb-gate` has wide egress, but it runs only the filter, tinyproxy, and socat.
- The bypass prompt key is `skipDangerousModePermissionPrompt` in
  `~/.claude/settings.json`.
