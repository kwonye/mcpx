import { test, expect } from "@playwright/test";
import { IPC } from "../src/shared/ipc-channels";
import { goTo, withDashboard } from "./helpers";

for (const moveFocus of [false, true]) {
  test(moveFocus ? "privacy Retry preserves focus after the user tabs away" : "keyboard Retry hands focus to the recovered privacy settings", async () => {
    await withDashboard(async ({ app, window }) => {
      const complete = "fixture:complete-privacy-status";
      await app.evaluate(({ ipcMain }, { channel, complete }) => {
        ipcMain.removeHandler(channel);
        let recovering = false;
        ipcMain.handle(channel, () => {
          if (!recovering) throw new Error("Private fixture diagnostic");
          return new Promise((resolve) => ipcMain.once(complete, () => resolve({
            usageAnalyticsEnabled: false,
            errorReportingEnabled: true,
            noticeAcknowledgedVersion: 1
          })));
        });
        ipcMain.once(`${complete}:arm`, () => { recovering = true; });
      }, { channel: IPC.GET_TELEMETRY_STATUS, complete });
      await window.reload();
      await goTo(window, "Settings");

      const privacy = window.getByRole("region", { name: "Privacy & diagnostics" });
      const retry = privacy.getByRole("button", { name: "Retry" });
      await expect(retry).toBeVisible();
      await app.evaluate(({ ipcMain }, event) => { ipcMain.emit(event); }, `${complete}:arm`);
      await retry.focus();
      await window.keyboard.press("Enter");
      await expect.poll(() => app.evaluate(({ ipcMain }, event) => ipcMain.listenerCount(event), complete)).toBe(1);
      await expect(retry).toBeFocused();
      const nextControl = window.getByRole("switch", { name: "Update automatically" });
      if (moveFocus) {
        await window.keyboard.press("Tab");
        await expect(nextControl).toBeFocused();
      }
      await app.evaluate(({ ipcMain }, event) => { ipcMain.emit(event); }, complete);

      const usage = privacy.getByRole("switch", { name: "Anonymous usage analytics" });
      await expect(usage).toBeEnabled();
      await expect(moveFocus ? nextControl : usage).toBeFocused();
    }, { config: { gateway: { autoStart: false } } });
  });
}
