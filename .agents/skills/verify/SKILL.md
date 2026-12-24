---
name: verify
description: Build and verify MCPX from its actual CLI and packaged Electron entry points using isolated fixtures; run before committing changed behavior.
---
# Verify MCPX

Run from a current isolated checkout. Follow root AGENTS.md and security guide.
Use installed dependencies from the frozen lockfiles:

- `cd cli && bun install --frozen-lockfile && bun run build && bun test`
- `cd app && bun install --frozen-lockfile && bun run typecheck && bun run test && bun run build`
- For changed desktop behavior run `cd app && bun run e2e` and inspect actual pass,
  fail and skip counts. Ordinary E2E skips adoption-installed unless the
  executable is supplied. It does not prove the packaged entry point.
- For an isolated macOS packaged app, run `scripts/verify-installed-macos.sh`
  from the repo root after installing deps. It builds only inside the checkout,
  does not overwrite /Applications, and requires both named adoption cases to
  pass, without skips. Don't run concurrently (the existing spec writes fixed
  synthetic screenshots under /tmp). Use the receipt for the exact version,
  artifact executable SHA and OS. Other platforms need equivalent packaged
  tests. This is local ad-hoc QA, not release signing or native-client testing.
- Test the changed flow with synthetic config, a local mock server and a real
  gateway call. Verify adoption and undo preserve unrelated edits and no raw
  fixture credential enters projections. Never use real user credentials.
- Record source SHA, scope, command, pass/fail/skip counts, artifact identity,
  duration, and missing platforms or unavailable prerequisites. Redact secrets.
  For docs-only changes, validate links and referenced scripts and note that the
  changed documentation itself needs no product test. Don't suppress failures.
