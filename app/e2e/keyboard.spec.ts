import { expect, test } from "@playwright/test";
import { withDashboard } from "./helpers";

test("finds, filters and opens servers without leaving the keyboard", async () => {
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  const config = {
    gateway: { autoStart: false },
    servers: {
      docs: { transport: "stdio", command: "echo" },
      files: { transport: "stdio", command: "echo", enabled: false }
    }
  };
  await withDashboard(async ({ window }) => {
    const search = window.getByRole("searchbox", { name: "Search servers" });
    await expect(search).toBeVisible();
    await window.keyboard.press(`${modifier}+f`);
    await expect(search).toBeFocused();
    await search.fill("files");
    await window.keyboard.press("Enter");
    await expect(window.getByRole("heading", { name: "files" })).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(search).toHaveValue("files");
    await window.keyboard.press(`${modifier}+4`);
    await expect(window.getByRole("heading", { name: "Projects" })).toBeVisible();
    await window.keyboard.press(`${modifier}+k`);
    const jump = window.getByRole("combobox", { name: /Search sections/ });
    await expect(jump).toBeFocused();
    await jump.fill("docs");
    await window.keyboard.press("Enter");
    await expect(window.getByRole("heading", { name: "docs" })).toBeVisible();
    await window.keyboard.press(`${modifier}+n`);
    await expect(window.getByRole("textbox", { name: "URL or command" })).toBeFocused();
  }, { config });
});
