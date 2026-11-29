# 0001: Node, TypeScript, zod, and SQLite

Status: accepted

## Context

Socket needs one language for the controller, the tool schemas, and later
adapters. It must run on a local Linux machine. It must have few moving parts.

## Decisions

1. **Node 26 with native type stripping.** Node runs `.ts` files without a
   build step. The code has no emitted files to keep in sync.
2. **ESM and npm.** ESM is the default module format of current Node. npm
   ships with Node.
3. **`tsconfig.json` options:** `strict`, `noEmit`, `erasableSyntaxOnly`,
   `verbatimModuleSyntax`, and `nodenext` for `module` and
   `moduleResolution`. Type stripping removes types only. These options
   reject syntax that stripping cannot handle, such as enums.
4. **`node --test` for tests and `tsc --noEmit` for types.** Both tools are
   standard. No bundler and no build step are needed.
5. **`zod` is the one schema source.** Types come from `z.infer`. Runtime
   checks and types cannot differ.
6. **SQLite through built-in `node:sqlite`, later.** The store needs durable
   operations and messages. The built-in module needs no native package.
7. **Exact version pins, at least two weeks old.** Exact pins make installs
   repeatable. The delay avoids new releases with undiscovered faults.

## Consequences

- Code uses `.ts` extensions in relative imports.
- Code cannot use enums, namespaces, or parameter properties.
- The package needs Node 26 or later.
