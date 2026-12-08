import { afterEach, beforeEach, expect, it } from "bun:test";
import { defaultConfig, loadConfig, saveConfig } from "../src/core/config.js";
import { managementCommand } from "../src/core/management.js";
import { setupTempEnv } from "./helpers.js";

let restore: (() => void) | undefined;

beforeEach(() => {
  restore = setupTempEnv("mcpx-management-").restore;
});

afterEach(() => {
  restore?.();
  restore = undefined;
});

it("retains an explicitly provided scope through management server updates", async () => {
  const config = defaultConfig();
  config.servers.github = { transport: "stdio", command: "old-command", scope: "/old/project" };
  saveConfig(config);

  await managementCommand("server.update", ["github", { transport: "stdio", command: "new-command", scope: "/new/project" }]);

  expect(loadConfig().servers.github).toMatchObject({ command: "new-command", scope: "/new/project" });
});

it("rejects a non-string management server scope", async () => {
  await expect(managementCommand("server.update", ["github", { transport: "stdio", command: "node", scope: 42 }])).rejects.toThrow();
});

it("plans client synchronization read-only through sync.plan and validates target types", async () => {
  const config = defaultConfig();
  config.servers.github = { transport: "http", url: "https://mcp.github.example/mcp" };
  saveConfig(config);

  const plan = await managementCommand("sync.plan", [["claude"]]) as {
    harnesses: Array<{ id: string; changes: Array<{ name: string; action: string }> }>;
  };
  expect(plan.harnesses).toHaveLength(1);
  expect(plan.harnesses[0].id).toBe("claude");
  expect(plan.harnesses[0].changes[0]).toMatchObject({ name: "github (mcpx)", action: "create" });

  await expect(managementCommand("sync.plan", [[123]])).rejects.toThrow();
});
