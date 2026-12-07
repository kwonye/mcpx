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
