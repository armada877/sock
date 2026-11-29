# hc fixtures

`hc.openrpc.json` is the pinned API of herdr-core. It is an exact copy.

- Source repo: `https://github.com/herdrdev/herdr-core`
- Commit: `3965a46` (tag `v0.1.18`)
- Version: hc 0.1.18
- Protocol generation: 1
- Source file: `schema/hc.openrpc.json`
- License: Apache-2.0. See `LICENSE` in this folder and `NOTICE` at the repo
  root. The MIT license of Socket does not apply to this file.

The schema drift test and the fake core read this file. Do not edit it by hand.

## Refresh the copy

1. Read the new `schema/README.md` and `CHANGELOG.md` in the herdr-core repo.
2. Copy `schema/hc.openrpc.json` over `hc.openrpc.json`.
3. Change the commit, version, and generation in this file. Change the
   version and the commit in `NOTICE`.
4. Copy the herdr-core `LICENSE` over `LICENSE` in this folder. If herdr-core
   has a `NOTICE` file, add its text to `NOTICE`.
5. Run `npm test`. Fix each schema that the drift test reports.
