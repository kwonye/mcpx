// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getPathMock = vi.fn<(name: string) => string>();

vi.mock("electron", () => ({
  app: {
    getPath: getPathMock
  }
}));

describe("settings store", () => {
  let tempDir: string;
  let settingsFilePath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcpx-settings-test-"));
    settingsFilePath = path.join(tempDir, "settings.json");
    getPathMock.mockReturnValue(tempDir);
  });

  afterEach(() => {
    vi.resetModules();
    getPathMock.mockReset();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("returns defaults when settings file is missing", async () => {
    const { loadDesktopSettings } = await import("../../src/main/settings-store");
    const settings = loadDesktopSettings();

    expect(settings).toMatchObject({
      autoUpdateEnabled: true,
      startOnLoginEnabled: true,
      activeTab: "overview"
    });

    const persisted = JSON.parse(fs.readFileSync(settingsFilePath, "utf8"));
    expect(persisted).toEqual(settings);
  });

  it("does not rewrite current settings on reads or redundant updates", async () => {
    const { loadDesktopSettings, updateDesktopSettings } = await import("../../src/main/settings-store");
    const original = loadDesktopSettings();
    const write = vi.spyOn(fs, "writeFileSync");
    try {
      expect(loadDesktopSettings()).toEqual(original);
      updateDesktopSettings({ activeTab: original.activeTab });
      expect(write).not.toHaveBeenCalled();
      updateDesktopSettings({ activeTab: "projects" });
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      write.mockRestore();
    }
  });

  it("normalizes partial settings and persists missing defaults", async () => {
    fs.writeFileSync(settingsFilePath, JSON.stringify({
      autoUpdateEnabled: false
    }), "utf8");

    const { loadDesktopSettings } = await import("../../src/main/settings-store");
    const settings = loadDesktopSettings();

    expect(settings).toMatchObject({
      autoUpdateEnabled: false,
      startOnLoginEnabled: true,
      activeTab: "overview"
    });

    const persisted = JSON.parse(fs.readFileSync(settingsFilePath, "utf8"));
    expect(persisted).toEqual(settings);
  });

  it("falls back to defaults when settings file is invalid JSON", async () => {
    fs.writeFileSync(settingsFilePath, "{invalid-json", "utf8");

    const { loadDesktopSettings } = await import("../../src/main/settings-store");
    const settings = loadDesktopSettings();

    expect(settings).toMatchObject({
      autoUpdateEnabled: true,
      startOnLoginEnabled: true,
      activeTab: "overview"
    });

    const persisted = JSON.parse(fs.readFileSync(settingsFilePath, "utf8"));
    expect(persisted).toEqual(settings);
  });
});
