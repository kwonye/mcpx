import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { DEFAULT_DESKTOP_SETTINGS, type DesktopSettings, type DesktopSettingsPatch } from "../../src/shared/desktop-settings";
import { getQueryData, invalidate } from "../../src/renderer/lib/query";
import { SettingsView } from "../../src/renderer/views/settings/SettingsView";
import { installApi, renderWithProviders, statusReport, type TestApi } from "./helpers";

let api: TestApi;
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function renderSettings() {
  return renderWithProviders(<SettingsView />, { navigation: false });
}

function setClipboard(clipboard: Pick<Clipboard, "writeText"> | undefined) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
}

function mockSettingsStore(failedWrite?: number) {
  let stored: DesktopSettings = { ...DEFAULT_DESKTOP_SETTINGS };
  const replies: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  function update(patch: DesktopSettingsPatch) {
    stored = { ...stored, ...patch };
  }
  api.settings.update.mockImplementation((patch) => {
    const reply = Promise.withResolvers<DesktopSettings>();
    // The native store merges on submission. Only delivery of the snapshot is deferred.
    if (replies.length !== failedWrite) update(patch);
    const snapshot = stored;
    replies.push({ resolve: () => reply.resolve(snapshot), reject: reply.reject });
    return reply.promise;
  });
  return { replies, update };
}

describe("SettingsView preference and recovery paths", () => {
  beforeEach(() => {
    api = installApi();
  });

  afterEach(() => {
    if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  });

  it("reconciles a lone save with unrelated changes already in the store", async () => {
    const store = mockSettingsStore();
    renderSettings();
    const login = await screen.findByRole("switch", { name: "Start at login" });
    const notifications = screen.getByRole("switch", { name: "Notifications" });
    expect(notifications).toBeChecked();

    store.update({ errorNotificationsEnabled: false, activeTab: "settings" });
    fireEvent.click(login);
    expect(login).not.toBeChecked();
    expect(notifications).toBeChecked();
    await act(async () => { store.replies[0].resolve(); });

    expect(login).not.toBeChecked();
    expect(notifications).not.toBeChecked();
    expect(getQueryData<DesktopSettings>("desktop-settings")?.activeTab).toBe("settings");
    expect(api.settings.get).toHaveBeenCalledTimes(1);
    expect(api.settings.update).toHaveBeenCalledExactlyOnceWith({ startOnLoginEnabled: false });
  });

  it.each([true, false])("preserves independent choices when the older success arrives first: %s", async (olderFirst) => {
    const store = mockSettingsStore();
    renderSettings();
    const login = await screen.findByRole("switch", { name: "Start at login" });
    const notifications = screen.getByRole("switch", { name: "Notifications" });
    const autoUpdate = screen.getByRole("switch", { name: "Update automatically" });
    fireEvent.click(login);
    store.update({ autoUpdateEnabled: false });
    fireEvent.click(notifications);
    expect(login).not.toBeChecked();
    expect(notifications).not.toBeChecked();

    const first = olderFirst ? 0 : 1;
    const stillPending = olderFirst ? notifications : login;
    await act(async () => { store.replies[first].resolve(); });
    expect(stillPending).toHaveAttribute("aria-busy", "true");
    expect(login).not.toBeChecked();
    expect(notifications).not.toBeChecked();
    expect(autoUpdate).toHaveAttribute("aria-checked", String(olderFirst));

    await act(async () => { store.replies[1 - first].resolve(); });
    expect(stillPending).not.toHaveAttribute("aria-busy");
    expect(login).not.toBeChecked();
    expect(notifications).not.toBeChecked();
    expect(autoUpdate).not.toBeChecked();
    expect(api.settings.get).toHaveBeenCalledTimes(1);
    expect(api.settings.update.mock.calls).toEqual([[{ startOnLoginEnabled: false }], [{ errorNotificationsEnabled: false }]]);
  });

  it.each([true, false])("rolls back the failed choice when its rejection arrives first: %s", async (failureFirst) => {
    const store = mockSettingsStore(1);
    renderSettings();
    const login = await screen.findByRole("switch", { name: "Start at login" });
    const notifications = screen.getByRole("switch", { name: "Notifications" });
    const autoUpdate = screen.getByRole("switch", { name: "Update automatically" });
    store.update({ autoUpdateEnabled: false });
    fireEvent.click(login);
    fireEvent.click(notifications);

    const fail = () => act(async () => { store.replies[1].reject(new Error("fixture save failed")); });
    const succeed = () => act(async () => { store.replies[0].resolve(); });
    if (failureFirst) {
      await fail();
      expect(login).toHaveAttribute("aria-busy", "true");
      expect(notifications).toBeChecked();
      await succeed();
    } else {
      await succeed();
      expect(notifications).toHaveAttribute("aria-busy", "true");
      expect(notifications).not.toBeChecked();
      await fail();
    }

    expect(screen.getByRole("alert")).toHaveTextContent("fixture save failed");
    expect(login).not.toBeChecked();
    expect(notifications).toBeChecked();
    expect(autoUpdate).not.toBeChecked();
    expect(login).not.toHaveAttribute("aria-busy");
    expect(notifications).not.toHaveAttribute("aria-busy");
    expect(api.settings.get).toHaveBeenCalledTimes(1);
    expect(api.settings.update.mock.calls).toEqual([[{ startOnLoginEnabled: false }], [{ errorNotificationsEnabled: false }]]);
  });

  it.each(["success", "failure"])("retains a pending save through remount and shows its %s", async (outcome) => {
    const failed = outcome === "failure";
    const store = mockSettingsStore(failed ? 0 : undefined);
    const first = renderSettings();
    const login = await screen.findByRole("switch", { name: "Start at login" });
    fireEvent.click(login);
    expect(login).not.toBeChecked();
    expect(login).toHaveAttribute("aria-busy", "true");

    first.unmount();
    renderSettings();
    const restored = screen.getByRole("switch", { name: "Start at login" });
    expect.soft(restored).not.toBeChecked();
    expect.soft(restored).toHaveAttribute("aria-busy", "true");
    fireEvent.click(restored);
    expect.soft(api.settings.update).toHaveBeenCalledExactlyOnceWith({ startOnLoginEnabled: false });
    expect(api.settings.get).toHaveBeenCalledTimes(1);

    await act(async () => {
      if (failed) store.replies[0].reject(new Error("fixture save failed after navigation"));
      else store.replies[0].resolve();
    });
    expect.soft(restored).toHaveAttribute("aria-checked", String(failed));
    expect.soft(restored).not.toHaveAttribute("aria-busy");
    if (failed) {
      expect(screen.getByRole("alert")).toHaveTextContent("fixture save failed after navigation");
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    }
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("ignores the settlement of a save from a cleared app cache", async () => {
    const previous = mockSettingsStore();
    const first = renderSettings();
    const login = await screen.findByRole("switch", { name: "Start at login" });
    previous.update({ errorNotificationsEnabled: false });
    fireEvent.click(login);
    first.unmount();

    api = installApi();
    const current = mockSettingsStore();
    renderSettings();
    const restored = await screen.findByRole("switch", { name: "Start at login" });
    const notifications = screen.getByRole("switch", { name: "Notifications" });
    expect(restored).toBeChecked();
    expect(restored).not.toHaveAttribute("aria-busy");
    fireEvent.click(restored);

    await act(async () => { previous.replies[0].resolve(); });
    expect(restored).not.toBeChecked();
    expect(restored).toHaveAttribute("aria-busy", "true");
    expect(notifications).toBeChecked();
    expect(api.settings.update).toHaveBeenCalledExactlyOnceWith({ startOnLoginEnabled: false });

    await act(async () => { current.replies[0].resolve(); });
    expect(restored).not.toBeChecked();
    expect(restored).not.toHaveAttribute("aria-busy");
    expect(notifications).toBeChecked();
  });

  it("retries an unavailable secrets location without calling the backend setter", async () => {
    const retry = Promise.withResolvers<string>();
    api.secrets.backend.mockRejectedValueOnce(new Error("fixture backend read failed")).mockReturnValueOnce(retry.promise);
    renderSettings();
    const secrets = within(await screen.findByRole("region", { name: "Secrets" }));
    expect(await secrets.findByText(/Couldn't read where secrets are stored/)).toBeInTheDocument();

    const tryAgain = secrets.getByRole("button", { name: "Try again" });
    expect(secrets.getByText("Unavailable")).toBeInTheDocument();
    expect(secrets.queryByRole("switch")).not.toBeInTheDocument();
    fireEvent.click(tryAgain);
    expect(secrets.getByRole("button", { name: "Trying again…" })).toBeDisabled();
    expect(secrets.queryByRole("switch")).not.toBeInTheDocument();

    await act(async () => { retry.resolve("keychain"); });
    const keychain = secrets.getByRole("switch", { name: "Use the macOS Keychain" });
    expect(keychain).toBeEnabled();
    expect(keychain).toBeChecked();
    expect(secrets.queryByText("Unavailable")).not.toBeInTheDocument();
    expect(secrets.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(api.secrets.backend).toHaveBeenCalledTimes(2);
    expect(api.secrets.setBackend).not.toHaveBeenCalled();
    expect(api.settings.update).not.toHaveBeenCalled();
  });

  it("gives copy feedback when the clipboard API is absent and leaves the address selectable", async () => {
    setClipboard(undefined);
    renderSettings();
    const copy = await screen.findByRole("button", { name: "Copy gateway address" });
    const address = screen.getByText(String(statusReport().gatewayUrl));
    copy.focus();
    expect(copy).toHaveFocus();
    // A keyboard-activated native button dispatches a click with detail 0.
    fireEvent.click(copy, { detail: 0 });

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't copy");
    expect(screen.getByRole("alert")).toHaveTextContent("Select the gateway address to copy it manually.");
    expect(address).toHaveClass("selectable");
    expect(address).toBeVisible();
  });

  it("copies the exact displayed address on success and reports a rejected copy", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("fixture permission denied"));
    setClipboard({ writeText });
    renderSettings();
    const copy = await screen.findByRole("button", { name: "Copy gateway address" });
    fireEvent.click(copy);
    expect(await screen.findByText("Copied")).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(statusReport().gatewayUrl);

    fireEvent.click(copy);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't copy");
    expect(writeText).toHaveBeenCalledTimes(2);
  });

  it("labels retained settings after a late refresh failure and retries with only a read", async () => {
    const retry = Promise.withResolvers<Awaited<ReturnType<TestApi["settings"]["get"]>>>();
    renderSettings();
    const login = await screen.findByRole("switch", { name: "Start at login" });
    const autoUpdate = screen.getByRole("switch", { name: "Update automatically" });
    expect(login).toBeChecked();
    expect(autoUpdate).toBeChecked();

    api.settings.get.mockRejectedValueOnce(new Error("fixture refresh failed")).mockReturnValueOnce(retry.promise);
    await act(async () => { await invalidate("desktop-settings"); });
    expect(screen.getByText("Couldn't refresh settings")).toBeInTheDocument();
    expect(screen.getByText("Showing the last known settings.")).toBeInTheDocument();
    expect(login).toBeChecked();
    expect(autoUpdate).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("button", { name: "Trying again…" })).toBeDisabled();
    expect(login).toBeChecked();
    await act(async () => { retry.resolve({ ...DEFAULT_DESKTOP_SETTINGS, activeTab: "settings", startOnLoginEnabled: false, autoUpdateEnabled: false }); });
    expect(login).not.toBeChecked();
    expect(autoUpdate).not.toBeChecked();
    expect(screen.queryByText("Couldn't refresh settings")).not.toBeInTheDocument();
    expect(api.settings.get).toHaveBeenCalledTimes(3);
    expect(api.settings.update).not.toHaveBeenCalled();
    expect(api.secrets.setBackend).not.toHaveBeenCalled();
    expect(api.gateway.restart).not.toHaveBeenCalled();
  });
});
