import { test, expect } from "@playwright/test";
import { IPC } from "../src/shared/ipc-channels";
import { goTo, withDashboard } from "./helpers";

test("offers a read-only retry after the Projects list fails to load", async () => {
  test.setTimeout(60_000);
  await withDashboard(async ({ app, window }) => {
    await app.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => { throw new Error("Private fixture diagnostic"); });
    }, IPC.GET_STATUS);
    await window.reload();
    await goTo(window, "Projects");

    const alert = window.getByRole("alert").filter({ hasText: "Couldn't load projects" });
    await expect(alert).toBeVisible();
    await expect(alert).not.toContainText("Private fixture diagnostic");
    await expect(window.getByText("No projects yet")).toHaveCount(0);

    await app.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => ({ daemon: { running: false }, servers: [], projects: {} }));
    }, IPC.GET_STATUS);
    await alert.getByRole("button", { name: "Retry" }).click();
    await expect(alert).toHaveCount(0);
    await expect(window.getByText("No projects yet")).toBeVisible();
  }, { config: { gateway: { autoStart: false } } });
});
