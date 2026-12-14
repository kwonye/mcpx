import { test, expect, type Page } from "@playwright/test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { goTo, withDashboard } from "./helpers";

// This spec owns the start/stop transition, so startup must not race it.
const config = { gateway: { port: 38773, autoStart: false } };

async function gatewayLabel(window: Page) {
  const nav = window.getByRole("navigation", { name: "Main" });
  return nav.getByText(/^Gateway (running|stopped)$/);
}

/**
 * Clicks the sidebar's Start/Stop control and waits for the label. The
 * control always re-reads the real daemon state after the call, so a lost
 * start race still converges on the true state; the error (if any) is shown
 * under the control and included in the failure message.
 */
async function toggleTo(window: Page, target: "Gateway running" | "Gateway stopped") {
  const nav = window.getByRole("navigation", { name: "Main" });
  await nav.getByRole("button", { name: target === "Gateway running" ? "Start gateway" : "Stop gateway" }).click();
  try {
    await expect(nav.getByText(target, { exact: true })).toBeVisible({ timeout: 20000 });
  } catch (error) {
    const feedback = await nav.getByRole("alert").textContent().catch(() => null);
    throw new Error(`${error instanceof Error ? error.message : String(error)}${feedback ? `\nGateway error: ${feedback}` : ""}`);
  }
}

test.describe("gateway control", () => {
  test("starts and stops the bundled gateway from the sidebar even with a staged CLI update", async () => {
    test.setTimeout(90000);
    await withDashboard(async ({ window, sandbox }) => {
      const updates = join(sandbox.env.MCPX_DATA_HOME!, "mcpx", "updates");
      const stagedCli = join(updates, "staged.cjs");
      const ranStaged = join(updates, "ran-staged");
      mkdirSync(updates, { recursive: true });
      writeFileSync(stagedCli, `require("node:fs").writeFileSync(${JSON.stringify(ranStaged)}, "started");`);
      writeFileSync(join(updates, "staged-version.json"), JSON.stringify({ version: "999.0.0", cliPath: stagedCli }));

      const label = await gatewayLabel(window);
      await expect(label).toBeVisible({ timeout: 15000 });
      const wasRunning = (await label.textContent())?.includes("running") ?? false;
      await toggleTo(window, wasRunning ? "Gateway stopped" : "Gateway running");
      await toggleTo(window, wasRunning ? "Gateway running" : "Gateway stopped");
      expect(existsSync(ranStaged)).toBe(false);
    }, { config });
  });

  test("shows client management while the gateway stays stopped", async () => {
    await withDashboard(async ({ window, sandbox }) => {
      const pi = join(sandbox.env.HOME!, ".pi", "agent");
      mkdirSync(pi, { recursive: true });
      writeFileSync(join(pi, "mcp.json"), JSON.stringify({ mcpServers: {} }));
      await goTo(window, "Clients");
      await expect(window.getByRole("combobox", { name: "How mcpx manages Pi", exact: true })).toBeVisible();
      await expect(window.getByText("The background service isn't responding")).toHaveCount(0);
      await expect(await gatewayLabel(window)).toHaveText("Gateway stopped");
      expect(existsSync(join(sandbox.stateHome, "mcpx", "runtime", "daemon.json"))).toBe(false);
    }, { config });
  });

  test("port and process details live in Settings > Advanced", async () => {
    test.setTimeout(60000);
    await withDashboard(async ({ window }) => {
      await goTo(window, "Settings");
      const advanced = window.getByRole("region", { name: "Advanced" });
      await expect(advanced.getByText(/Not running|Listening on port/)).toBeVisible();
      await expect(window.getByRole("navigation", { name: "Main" }).getByText(/port|PID/i)).toHaveCount(0);
    }, { config });
  });
});
