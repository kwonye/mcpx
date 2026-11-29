import { test, expect } from "@playwright/test";
import { openDashboardWindow, withDashboard } from "./helpers";
import { probeLinuxTrayHost } from "../src/main/platform/linux-tray";

/**
 * Lifecycle contract of the cross-platform shell: the dashboard opens on a
 * normal launch, closing it hides it (the app keeps running in the tray),
 * and activating the app shows it again.
 */
test.describe("lifecycle", () => {
  test("closing the dashboard follows the tray availability and activate reopens it", async () => {
    test.setTimeout(60000);
    await withDashboard(async ({ app, child }) => {
      const pid = child.pid;
      const trayAvailable = process.platform !== "linux" || await probeLinuxTrayHost();
      const dashboards = () => app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .filter((win) => !win.webContents.getURL().includes("#popover"))
          .map((win) => ({ id: win.id, dashboard: win.webContents.getURL().includes("#dashboard"), visible: win.isVisible() }))
      );
      // Renderer visibility does not mean the native window has reached ready-to-show.
      // Exactly one native dashboard may exist: a second one is a real duplicate.
      await expect.poll(dashboards).toEqual([{ id: expect.any(Number), dashboard: true, visible: true }]);
      const [{ id }] = await dashboards();
      await app.evaluate(({ BrowserWindow }, dashboardId) => {
        const dashboard = BrowserWindow.fromId(dashboardId);
        if (!dashboard) throw new Error("Dashboard window was not found");
        // Close on the next main-loop turn so this evaluate is acknowledged
        // before a tray-less close quits Electron.
        setImmediate(() => dashboard.close());
      }, id);
      if (!trayAvailable) {
        await expect.poll(() => child.exitCode !== null || child.signalCode !== null, { timeout: 15000 }).toBe(true);
        expect({ exitCode: child.exitCode, signalCode: child.signalCode }).toEqual({ exitCode: 0, signalCode: null });
        return;
      }
      await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((win) => win.isVisible()).length)).toBe(0);
      expect(child.exitCode).toBeNull();
      expect(child.pid).toBe(pid);

      await app.evaluate(({ app }) => { app.emit("activate"); });
      const reopened = await openDashboardWindow(app);
      await expect(reopened.getByRole("navigation", { name: "Main" })).toBeVisible();
      await expect.poll(dashboards).toEqual([{ id, dashboard: true, visible: true }]);
      expect(child.exitCode).toBeNull();
      expect(child.pid).toBe(pid);
    });
  });

  test("main-process navigation reaches the renderer", async () => {
    test.setTimeout(60000);
    await withDashboard(async ({ app, window }) => {
      await app.evaluate(({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows()) win.webContents.send("navigate", "clients");
      });
      await expect(window.getByRole("heading", { name: "Clients", level: 1 })).toBeVisible();
    });
  });
});
