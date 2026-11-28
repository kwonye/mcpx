import { test, expect } from "@playwright/test";
import { goTo, readConfig, withDashboard } from "./helpers";

const syntheticProjects = {
  "/Users/demo/src/web": { name: "web", path: "/Users/demo/src/web", disabledServers: ["github"] },
  "/Users/demo/work/acme/billing": { name: "billing", path: "/Users/demo/work/acme/billing", disabledServers: [] },
  "/Users/demo/work/acme/portal": { name: "portal", path: "/Users/demo/work/acme/portal", disabledServers: [] },
  "/opt/repos/ops": { name: "ops", path: "/opt/repos/ops", disabledServers: [] }
};

test("filters the Projects chooser by name or path without mutating config", async () => {
  test.setTimeout(60_000);
  await withDashboard(async ({ window, sandbox }) => {
    await goTo(window, "Projects");

    const list = window.getByRole("list", { name: "Projects" });
    await expect(list.getByRole("listitem")).toHaveCount(4);

    // Select a non-first project before filtering.
    await list.getByRole("button", { name: /^web, / }).click();
    const detailHeading = window.locator(".projects__name");
    await expect(detailHeading).toHaveText("web");

    // Filter by displayed tilde path while keeping the current project active.
    const search = window.getByRole("searchbox", { name: "Search projects" });
    await search.fill("~/work/acme");
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await expect(list).toContainText("billing");
    await expect(list).toContainText("portal");
    await expect(detailHeading).toHaveText("web");

    // Filter by name (trimmed, case-insensitive) and open a filtered match.
    await search.fill("  BILL ");
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await list.getByRole("button", { name: /^billing, / }).click();
    await expect(detailHeading).toHaveText("billing");

    // Filter by non-home raw path prefix as well.
    await search.fill("/opt/repos");
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await expect(list).toContainText("ops");
    await expect(detailHeading).toHaveText("billing");

    // No-results state preserves current detail and real empty state stays hidden.
    await search.fill("nope");
    await expect(window.getByText("No matching projects")).toBeVisible();
    await expect(window.getByText("No projects yet")).toHaveCount(0);
    await expect(list).toHaveCount(0);
    await expect(detailHeading).toHaveText("billing");

    // Clearing restores the full list, focuses search, and preserves selection.
    await window.getByRole("button", { name: "Clear search" }).click();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(list.getByRole("listitem")).toHaveCount(4);
    await expect(list.getByRole("button", { name: /^billing, / })).toHaveAttribute("aria-current", "true");

    expect(readConfig(sandbox).projects).toEqual(syntheticProjects);
  }, {
    config: {
      gateway: { autoStart: false },
      servers: {
        github: { transport: "http", url: "https://github.example.com/mcp", enabled: true }
      },
      projects: syntheticProjects
    }
  });
});
