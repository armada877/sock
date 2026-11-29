# 0005. Gate firewall from a one-shot init container

Status: accepted, not yet run live.
Updated 2026-11-06: the port of the local model server is the host setting
`SANDBOX_LLM_PORT`, written as `<LLM port>` below.

## Context

Pasta covers the global host addresses. It does not stop a connection to the
LAN, the tailnet, or other internal ranges that the host route can reach. The
tinyproxy allow-list is the first control. It does not stop a process in the
gate that is not tinyproxy.

## Decision

- Load nftables rules in the gate namespace. Accept the gate loopback and
  one DNS address. Reject every internal, multicast, reserved, and
  IPv4-mapped range (`0.0.0.0/8`, `10/8`, `100.64/10`, `127/8`,
  `169.254/16`, `172.16/12`, `192.168/16`, `224/4`, `240/4`, `::1`,
  `64:ff9b::/96`, `::ffff:0:0/96`, `fc00::/7`, `fe80::/10`, `ff00::/8`).
  The chain policy stays accept, so public addresses stay under pasta and
  the tinyproxy allow-list.
- Load the rules from a one-shot container, `sb-gate-init`. It joins the
  gate namespace and has `NET_ADMIN`. The gate keeps `--cap-drop=ALL`, so
  tinyproxy and the filter cannot change the rules. A `setpriv` drop inside
  the gate would be weaker.
- The gate waits for `/sock/firewall-ready`. `scripts/sandbox` creates the
  file after the rules load and compare, so the init container needs no
  volume and no file capability.
- The init container runs by image ID, so a moving tag cannot replace it.
  `up` fails when any other container shares the gate namespace.
- The DNS exception is `9.9.9.9` (Quad9), udp and tcp port 53 only. The gate
  does not use the resolver of the host. Pasta can forward `169.254.1.1` to
  that resolver, but the result depends on the host setup, and the address is
  in a reject range. A fixed public resolver works the same way on each host.
- The choice is `9.9.9.9`, not `1.1.1.1`, so that it does not mix with the
  must-block probe `[2606:4700:4700::1111]:443`.
- Rule: the DNS address is a public resolver. It is never a LAN router, a
  loopback stub resolver, or a link-local address, and never in a reject
  range. A test checks this.
- By default, Podman adds the upstream servers and search domains of the host
  resolver to the container `resolv.conf`. These can name a resolver on the
  local network or a private search domain, for example
  `nameserver 192.0.2.53` and `search example.internal`. So the gate starts
  with `--dns 9.9.9.9 --dns-search .`, and the address comes from `gate.nft`.
  The resolver check fails closed on any other nameserver or on any `search`
  or `domain` line.
- `100.100.100.100` and the rest of `169.254.0.0/16` stay blocked.

## Covered by pasta, not by these rules

The global host addresses (S6). Pasta binds outgoing connections to the
default route interface and the gate has no IPv6.

## Consequences

- Every `up` checks the capabilities, the rules, the resolver, and the probes.
- A change of the DNS address needs one edit in `gate.nft`.
- The rule listing is compared with a reference table that the same `nft`
  loads from the same file. The check does not depend on the `nft` text format.

## Control note: local models off

The gate control normally is `127.0.0.1:<LLM port>`, which needs the LLM server. In the
mode `SANDBOX_NO_LOCAL_MODELS=1` the control is `<DNS_ADDRESS>:53`, the one
address that `gate.nft` accepts. It still proves a real connection through
the firewall, and it fails when the probe runner is broken. The mode changes
no rule. See `docs/specs/sandbox.md`, section "Local models off".
