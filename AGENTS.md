# Socket repo rules

Socket is a local controller for teams of coding agents.

## Rules for text

- Write in Simplified Technical English (ASD-STE100). This applies to docs,
  messages, and commit messages.
- Do not write code comments. Use clear names and small functions. Put
  behaviour in `docs/specs/`. Put design reasons in `docs/decisions/`.
  Tool directives are the only exception.
- Keep runtime data, databases, sockets, and credentials out of Git. Use XDG
  directories: state for durable records, runtime for sockets.

## Commands

- `npm test` runs the tests with `node --test`.
- `npm run typecheck` runs `tsc --noEmit`.

## Stack

Node 26 runs TypeScript with native type stripping. Use ESM and npm. Use
`zod` as the one schema source. See
`docs/decisions/0001-node-typescript-zod-sqlite.md`.
