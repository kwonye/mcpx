import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { app } from "electron";
import {
  DEFAULT_DESKTOP_SETTINGS,
  type DesktopSettings,
  type DesktopSettingsPatch
} from "../shared/desktop-settings";

const VALID_TABS = ["overview", "harnesses", "activity", "servers", "projects", "plugins", "settings"] as const;

function settingsPath(): string {
  return path.join(app.getPath("userData"), "settings.json");
}

function normalizeSettings(value: unknown): DesktopSettings {
  const partial = (value && typeof value === "object")
    ? (value as Partial<DesktopSettings>)
    : {};

  const legacyTab = (partial as { activeTab?: string }).activeTab === "skills" ? "plugins" : (partial as { activeTab?: string }).activeTab;
  const activeTab = typeof legacyTab === "string" &&
    VALID_TABS.includes(legacyTab as typeof VALID_TABS[number])
    ? legacyTab
    : "overview";

  return {
    autoUpdateEnabled: typeof partial.autoUpdateEnabled === "boolean"
      ? partial.autoUpdateEnabled
      : DEFAULT_DESKTOP_SETTINGS.autoUpdateEnabled,
    startOnLoginEnabled: typeof partial.startOnLoginEnabled === "boolean"
      ? partial.startOnLoginEnabled
      : DEFAULT_DESKTOP_SETTINGS.startOnLoginEnabled,
    errorNotificationsEnabled: typeof partial.errorNotificationsEnabled === "boolean"
      ? partial.errorNotificationsEnabled
      : DEFAULT_DESKTOP_SETTINGS.errorNotificationsEnabled,
    activeTab: activeTab as DesktopSettings["activeTab"]
  };
}

export function saveDesktopSettings(settings: DesktopSettings): DesktopSettings {
  const normalized = normalizeSettings(settings);
  const filePath = settingsPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return normalized;
}

export function loadDesktopSettings(): DesktopSettings {
  const filePath = settingsPath();
  if (!fs.existsSync(filePath)) {
    return saveDesktopSettings(DEFAULT_DESKTOP_SETTINGS);
  }

  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    const normalized = normalizeSettings(parsed);
    return isDeepStrictEqual(parsed, normalized) ? normalized : saveDesktopSettings(normalized);
  } catch {
    return saveDesktopSettings(DEFAULT_DESKTOP_SETTINGS);
  }
}

export function updateDesktopSettings(patch: DesktopSettingsPatch): DesktopSettings {
  const current = loadDesktopSettings();
  const next = normalizeSettings({ ...current, ...patch });
  return isDeepStrictEqual(current, next) ? current : saveDesktopSettings(next);
}
