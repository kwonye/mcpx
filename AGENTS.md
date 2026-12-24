# AGENTS.md

mcpx is a local MCP gateway and cross-client installer. `cli/` holds the CLI and
core library; `app/` is the Electron + React desktop app, which imports
`cli/src/core` through the `@mcpx/core` alias. Run `bun install` in each package.

- Checks: `cd cli && bun run build && bun test`, then
  `cd app && bun run typecheck && bun run test`. `cli/test/repo-policy.test.ts`
  enforces repository conventions; fix the code rather than growing its allowlists.
- Parse configuration and external data with zod schemas.
- Install only standard Agent Skills and MCP servers; report hooks, commands,
  subagents, and other plugin components as unsupported.
- Don't change package versions; the release workflow assigns them.
- Visual UI checks need the installed app (`cd app && bun run desktop-install:dev`),
  not the dev server. With agent-browser, pass `--cdp 9222` on each command;
  `connect` fails against Electron.

## Working agreements

Read [product](docs/PRODUCT.md), [design](docs/DESIGN.md), and
[security](docs/SECURITY.md) when changing their respective areas. Keep product
decisions and verification criteria grounded in those principles.

- Fetch current main; isolate each task in its own worktree. One owner integrates
  changes against the latest main, re-runs affected checks, and uses only an
  authorized fast-forward push. No force pushes or bypassing checks.
- Aim for outcomes, not commit counts. Establish a baseline (elapsed time,
  failure count, or reproducible behavior), choose a measurable target, and
  report the measured result and untested scope.
- Start with at most 3–5 coding tasks across projects; serialize expensive native
  packaging and fixed-path installed-app tests on the signing Mac. T3 is the
  multi-provider control plane when requested; use existing CLI or MCP.
- Before committing behavior changes, explicitly invoke [verify](.agents/skills/verify/SKILL.md).
  The ordinary E2E suite may skip installed-app cases; skipped is not passed.
  Review security-sensitive changes independently, simplify conservatively,
  and report exact evidence. Use the [review](.agents/skills/review/SKILL.md),
  [simplify](.agents/skills/simplify/SKILL.md) and [release](.agents/skills/release/SKILL.md)
  skills when relevant.
- Do not run desktop-install scripts against the user's Applications directory
  unintentionally. Verification uses an isolated package and test HOME.
- Never assume a main push is harmless: inspect actual workflow path filters
  and release status first. Code under app/e2e can trigger a release.
- Follow [maintenance routines](docs/maintenance.md) for bounded periodic work;
  no unattended production credentials, analytics, or publishing changes.
