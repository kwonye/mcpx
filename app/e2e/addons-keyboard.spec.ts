import { test, expect } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { goTo, withDashboard } from "./helpers";

test("navigates Add-ons by keyboard without discarding a skill draft on focus", async () => {
  test.setTimeout(60_000);
  await withDashboard(async ({ window, sandbox }) => {
    const originalMarkdown = "---\nname: fixture\ndescription: A test skill.\n---\nOriginal.\n";
    const skillDir = join(sandbox.env.MCPX_CONFIG_HOME!, "mcpx", "skills", "fixture");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), originalMarkdown);

    await goTo(window, "Add-ons");
    const installed = window.getByRole("tab", { name: "Installed" });
    const discover = window.getByRole("tab", { name: "Discover" });
    const skills = window.getByRole("tab", { name: /^Skills/ });
    await installed.focus();
    await window.keyboard.press("ArrowRight");
    await expect(discover).toBeFocused();
    await expect(installed).toHaveAttribute("aria-selected", "true");
    await window.keyboard.press("Tab");
    await expect(window.getByRole("tabpanel", { name: "Installed" })).toBeFocused();
    await window.keyboard.press("Shift+Tab");
    await expect(installed).toBeFocused();

    await window.keyboard.press("ArrowRight");
    await window.keyboard.press("ArrowRight");
    await expect(skills).toBeFocused();
    await window.keyboard.press("Space");
    const editor = window.getByRole("textbox", { name: "Contents of fixture" });
    await expect(editor).toHaveValue(originalMarkdown);
    await editor.fill("Draft content.");
    await expect(editor).toHaveValue("Draft content.");
    await skills.focus();
    await window.keyboard.press("ArrowLeft");
    await expect(discover).toBeFocused();
    await expect(skills).toHaveAttribute("aria-selected", "true");
    const confirmation = window.getByRole("alertdialog", { name: "Discard unsaved changes?" });
    await expect(confirmation).toHaveCount(0);
    await window.keyboard.press("Enter");
    await expect(confirmation.getByRole("button", { name: "Keep editing" })).toBeFocused();
    await window.keyboard.press("Enter");
    await expect(confirmation).toHaveCount(0);
    await expect(editor).toHaveValue("Draft content.");
    await expect(discover).toBeFocused();
  }, { config: { gateway: { autoStart: false } } });
});
