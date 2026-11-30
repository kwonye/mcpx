import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { SettingsView } from "../../src/renderer/views/settings/SettingsView";
import { STATUS_KEY } from "../../src/renderer/hooks/useServers";
import { getQueryData, invalidate } from "../../src/renderer/lib/query";
import { TELEMETRY_KEY } from "../../src/renderer/shell/FirstRunNotice";
import { installApi, renderWithProviders, statusReport, telemetryStatus, type TestApi } from "./helpers";

let api: TestApi;

describe("SettingsView", () => {
  beforeEach(() => {
    api = installApi();
  });

  it("saves desktop settings and reverts on failure", async () => {
    api.settings.update.mockRejectedValueOnce(new Error("disk full"));
    renderWithProviders(<SettingsView />);
    const login = await screen.findByRole("switch", { name: "Start at login" });
    expect(login).toHaveAttribute("aria-checked", "true");
    fireEvent.click(login);
    expect(await screen.findByText("disk full")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Start at login" })).toHaveAttribute("aria-checked", "true");
  });

  it("uses platform-neutral wording for notifications", async () => {
    renderWithProviders(<SettingsView />);
    expect(await screen.findByText("Tell me when a server stops working or needs me to sign in again.")).toBeInTheDocument();
    expect(screen.queryByText(/macOS notification/)).not.toBeInTheDocument();
  });

  it("moves secrets to the system keychain", async () => {
    renderWithProviders(<SettingsView />);
    const keychain = await screen.findByRole("switch", { name: "Use the macOS Keychain" });
    await waitFor(() => expect(keychain).not.toBeDisabled());
    fireEvent.click(keychain);
    await waitFor(() => expect(api.secrets.setBackend).toHaveBeenCalledWith("keychain"));
    expect(await screen.findByText("Secrets moved to the system keychain")).toBeInTheDocument();
  });

  it("updates telemetry choices and resets the anonymous id", async () => {
    renderWithProviders(<SettingsView />);
    fireEvent.click(await screen.findByRole("switch", { name: "Crash reports" }));
    await waitFor(() => expect(api.telemetry.updatePreferences).toHaveBeenCalledWith({ errorReportingEnabled: false }));
    fireEvent.click(screen.getByRole("button", { name: "Reset ID" }));
    expect(await screen.findByText("Anonymous ID reset")).toBeInTheDocument();
  });

  it.each([false, true])("settles a rejected privacy write using reconciliation (read succeeds: %s)", async (readSucceeds) => {
    const save = Promise.withResolvers<object>();
    const read = Promise.withResolvers<ReturnType<typeof telemetryStatus>>();
    const confirmed = { ...telemetryStatus(), errorReportingEnabled: false };
    api.telemetry.status.mockResolvedValueOnce(confirmed).mockReturnValueOnce(read.promise);
    api.telemetry.updatePreferences.mockReturnValueOnce(save.promise);
    renderWithProviders(<SettingsView />);
    const usage = await screen.findByRole("switch", { name: "Anonymous usage analytics" });
    const crash = screen.getByRole("switch", { name: "Crash reports" });
    usage.focus();
    fireEvent.click(usage);
    expect(usage).not.toBeChecked();
    fireEvent.click(crash);
    expect(api.telemetry.updatePreferences).toHaveBeenCalledExactlyOnceWith({ usageAnalyticsEnabled: false });

    await act(async () => { save.reject(new Error("Synthetic preference write failure")); });
    const actual = { ...confirmed, usageAnalyticsEnabled: false, usageActive: false };
    await act(async () => {
      if (readSucceeds) read.resolve(actual);
      else read.reject(new Error("Synthetic status read failure"));
    });

    expect(await screen.findByText("Synthetic preference write failure")).toBeInTheDocument();
    expect(usage).toHaveFocus();
    expect(usage).toBeEnabled();
    expect(usage).not.toHaveAttribute("aria-busy");
    expect(usage).toHaveAttribute("aria-checked", String(!readSucceeds));
    expect(crash).not.toBeChecked();
    expect(getQueryData(TELEMETRY_KEY)).toEqual(readSucceeds ? actual : confirmed);
    expect(api.telemetry.status).toHaveBeenCalledTimes(2);
    expect(api.telemetry.updatePreferences).toHaveBeenCalledTimes(1);
    expect(api.telemetry.acknowledge).not.toHaveBeenCalled();
    expect(api.telemetry.resetId).not.toHaveBeenCalled();
  });

  it("rolls back only the failed field when saves after remount share a reconciliation read", async () => {
    const first = Promise.withResolvers<object>();
    const second = Promise.withResolvers<object>();
    const read = Promise.withResolvers<ReturnType<typeof telemetryStatus>>();
    const confirmed = { ...telemetryStatus(), installationId: "fixture-id" };
    api.telemetry.status.mockResolvedValueOnce(confirmed).mockReturnValueOnce(read.promise);
    api.telemetry.updatePreferences.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const original = renderWithProviders(<SettingsView />);
    fireEvent.click(await screen.findByRole("switch", { name: "Anonymous usage analytics" }));
    original.unmount();
    renderWithProviders(<SettingsView />);
    const usage = screen.getByRole("switch", { name: "Anonymous usage analytics" });
    const crash = screen.getByRole("switch", { name: "Crash reports" });
    fireEvent.click(crash);
    expect(crash).not.toBeChecked();

    await act(async () => { first.reject(new Error("Synthetic usage write failure")); });
    expect(usage).toBeChecked();
    expect(crash).not.toBeChecked();
    expect(crash).toHaveAttribute("aria-busy", "true");

    await act(async () => { second.resolve({}); });
    expect(api.telemetry.status).toHaveBeenCalledTimes(2);
    await act(async () => { read.reject(new Error("Synthetic status read failure")); });
    expect(getQueryData(TELEMETRY_KEY)).toEqual({ ...confirmed, errorReportingEnabled: false });
    expect(api.telemetry.updatePreferences.mock.calls).toEqual([
      [{ usageAnalyticsEnabled: false }],
      [{ errorReportingEnabled: false }]
    ]);
  });

  it("keeps a newer status that confirms the same value as the optimistic switch", async () => {
    const save = Promise.withResolvers<object>();
    const actual = { ...telemetryStatus(false), usageAnalyticsEnabled: false, blockedReason: "environment" };
    api.telemetry.status.mockResolvedValueOnce(telemetryStatus()).mockResolvedValueOnce(actual)
      .mockRejectedValueOnce(new Error("Synthetic reconciliation failure"));
    api.telemetry.updatePreferences.mockReturnValueOnce(save.promise);
    renderWithProviders(<SettingsView />);
    const usage = await screen.findByRole("switch", { name: "Anonymous usage analytics" });
    fireEvent.click(usage);
    await act(async () => { await invalidate(TELEMETRY_KEY); });
    await act(async () => { save.reject(new Error("Synthetic preference write failure")); });

    expect(usage).not.toBeChecked();
    expect(usage).toBeDisabled();
    expect(getQueryData(TELEMETRY_KEY)).toEqual(actual);
    expect(api.telemetry.status).toHaveBeenCalledTimes(3);
    expect(api.telemetry.updatePreferences).toHaveBeenCalledExactlyOnceWith({ usageAnalyticsEnabled: false });
  });

  it.each([false, true])("keeps the latest optimistic value during an older write (older succeeds: %s)", async (olderSucceeds) => {
    const first = Promise.withResolvers<object>();
    const second = Promise.withResolvers<object>();
    const latest = Promise.withResolvers<object>();
    api.telemetry.status.mockResolvedValueOnce(telemetryStatus()).mockRejectedValue(new Error("Synthetic status read failure"));
    api.telemetry.updatePreferences.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(latest.promise);

    const name = "Anonymous usage analytics";
    const original = renderWithProviders(<SettingsView />);
    fireEvent.click(await screen.findByRole("switch", { name }));
    original.unmount();
    const remounted = renderWithProviders(<SettingsView />);
    fireEvent.click(screen.getByRole("switch", { name }));
    remounted.unmount();
    renderWithProviders(<SettingsView />);
    const usage = screen.getByRole("switch", { name });
    fireEvent.click(usage);
    expect(usage).not.toBeChecked();

    await act(async () => {
      if (olderSucceeds) first.resolve({});
      else first.reject(new Error("Synthetic first write failure"));
    });
    await act(async () => { second.reject(new Error("Synthetic second write failure")); });
    expect(usage).not.toBeChecked();
    expect(usage).toHaveAttribute("aria-busy", "true");

    await act(async () => { latest.reject(new Error("Synthetic latest write failure")); });
    expect(usage).toHaveAttribute("aria-checked", String(!olderSucceeds));
    expect(usage).not.toHaveAttribute("aria-busy");
    expect(api.telemetry.updatePreferences.mock.calls).toEqual([
      [{ usageAnalyticsEnabled: false }],
      [{ usageAnalyticsEnabled: true }],
      [{ usageAnalyticsEnabled: false }]
    ]);
  });

  it.each([
    { newerFirst: true, sharedRead: false, readSucceeds: false },
    { newerFirst: false, sharedRead: false, readSucceeds: false },
    { newerFirst: true, sharedRead: true, readSucceeds: false },
    { newerFirst: true, sharedRead: true, readSucceeds: true }
  ])("reconciles remounted privacy writes ($newerFirst, $sharedRead, $readSucceeds)", async ({ newerFirst, sharedRead, readSucceeds }) => {
    const older = Promise.withResolvers<object>();
    const newer = Promise.withResolvers<object>();
    const firstRead = Promise.withResolvers<ReturnType<typeof telemetryStatus>>();
    const secondRead = Promise.withResolvers<ReturnType<typeof telemetryStatus>>();
    const confirmed = { ...telemetryStatus(), usageAnalyticsEnabled: false, usageActive: false };
    const actual = { ...confirmed, errorReportingEnabled: false, errorsActive: false, installationId: "fixture-id" };
    api.telemetry.status.mockResolvedValueOnce(confirmed).mockReturnValueOnce(firstRead.promise).mockReturnValueOnce(secondRead.promise);
    api.telemetry.updatePreferences.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);

    const name = "Anonymous usage analytics";
    const original = renderWithProviders(<SettingsView />);
    const initial = await screen.findByRole("switch", { name });
    expect(initial).not.toBeChecked();
    fireEvent.click(initial);
    expect(initial).toBeChecked();
    original.unmount();
    renderWithProviders(<SettingsView />);
    const usage = screen.getByRole("switch", { name });
    fireEvent.click(usage);
    expect(usage).not.toBeChecked();

    const rejectWrite = () => newer.reject(new Error("Synthetic newer write failure"));
    const confirmWrite = () => older.resolve({});
    await act(async () => { (newerFirst ? rejectWrite : confirmWrite)(); });
    expect(usage).not.toBeChecked();
    if (!sharedRead) {
      await act(async () => { firstRead.reject(new Error("Synthetic first read failure")); });
      expect(usage).not.toBeChecked();
    }
    await act(async () => { (newerFirst ? confirmWrite : rejectWrite)(); });
    await act(async () => {
      if (readSucceeds) firstRead.resolve(actual);
      else (sharedRead ? firstRead : secondRead).reject(new Error("Synthetic reconciliation failure"));
    });

    expect(await screen.findByText("Synthetic newer write failure")).toBeInTheDocument();
    expect(usage).toHaveAttribute("aria-checked", String(!readSucceeds));
    expect(getQueryData(TELEMETRY_KEY)).toEqual(readSucceeds ? actual : { ...confirmed, usageAnalyticsEnabled: true });
    expect(api.telemetry.status).toHaveBeenCalledTimes(sharedRead ? 2 : 3);
    expect(api.telemetry.updatePreferences.mock.calls).toEqual([
      [{ usageAnalyticsEnabled: true }],
      [{ usageAnalyticsEnabled: false }]
    ]);
    expect(api.telemetry.acknowledge).not.toHaveBeenCalled();
    expect(api.telemetry.resetId).not.toHaveBeenCalled();
    expect(api.telemetry.captureTabViewed).not.toHaveBeenCalled();
  });

  it("explains when diagnostics are disabled by the environment", async () => {
    api.telemetry.status.mockResolvedValue({ ...telemetryStatus(true), blockedReason: "environment" });
    renderWithProviders(<SettingsView />);
    expect(await screen.findByText(/turned off by an environment variable/)).toBeInTheDocument();
  });

  it("loads and retries privacy status without changing diagnostics or consent", async () => {
    const initial = Promise.withResolvers<ReturnType<typeof telemetryStatus>>();
    const failedRetry = Promise.withResolvers<ReturnType<typeof telemetryStatus>>();
    const retry = Promise.withResolvers<ReturnType<typeof telemetryStatus>>();
    const privateDetails = "Could not read /Users/example/private/telemetry.json";
    api.telemetry.status.mockReturnValueOnce(initial.promise).mockReturnValueOnce(failedRetry.promise).mockReturnValueOnce(retry.promise);
    renderWithProviders(<SettingsView />);
    const privacy = within(await screen.findByRole("region", { name: "Privacy & diagnostics" }));
    expect(privacy.getByRole("status", { name: "Loading privacy settings" })).toBeInTheDocument();
    expect(privacy.queryByRole("switch")).not.toBeInTheDocument();

    await act(async () => { initial.reject(new Error(privateDetails)); });
    expect(privacy.getByRole("alert")).toHaveTextContent("Couldn't load privacy settings");
    expect(privacy.queryByText(privateDetails)).not.toBeInTheDocument();
    expect(privacy.queryByRole("switch")).not.toBeInTheDocument();
    expect(privacy.queryByRole("button", { name: "Reset ID" })).not.toBeInTheDocument();

    const retryButton = privacy.getByRole("button", { name: "Retry" });
    retryButton.focus();
    fireEvent.click(retryButton);
    expect(retryButton).toHaveAttribute("aria-disabled", "true");
    expect(retryButton).toHaveFocus();
    expect(privacy.queryByRole("switch")).not.toBeInTheDocument();
    fireEvent.click(retryButton);
    expect(api.telemetry.status).toHaveBeenCalledTimes(2);

    await act(async () => { failedRetry.reject(new Error(privateDetails)); });
    expect(privacy.getByRole("button", { name: "Retry" })).toBe(retryButton);
    expect(retryButton).toHaveFocus();
    expect(retryButton).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(retryButton);
    await act(async () => { retry.resolve({ ...telemetryStatus(false), usageAnalyticsEnabled: false }); });

    expect(privacy.queryByRole("alert")).not.toBeInTheDocument();
    expect(privacy.getByRole("switch", { name: "Anonymous usage analytics" })).not.toBeChecked();
    expect(privacy.getByRole("switch", { name: "Anonymous usage analytics" })).toHaveFocus();
    expect(privacy.getByRole("switch", { name: "Crash reports" })).toBeChecked();
    expect(privacy.getByRole("button", { name: "Reset ID" })).toBeEnabled();
    expect(api.telemetry.status).toHaveBeenCalledTimes(3);
    expect(api.telemetry.updatePreferences).not.toHaveBeenCalled();
    expect(api.telemetry.acknowledge).not.toHaveBeenCalled();
    expect(api.telemetry.resetId).not.toHaveBeenCalled();
    expect(api.telemetry.captureTabViewed).not.toHaveBeenCalled();
    expect(api.settings.update).not.toHaveBeenCalled();
    expect(api.status.get).toHaveBeenCalledTimes(1);
    expect(api.gateway.start).not.toHaveBeenCalled();
    expect(api.gateway.stop).not.toHaveBeenCalled();
    expect(api.gateway.restart).not.toHaveBeenCalled();
  });

  it("leaves focus where the user moved it during Retry", async () => {
    const recovery = Promise.withResolvers<ReturnType<typeof telemetryStatus>>();
    api.telemetry.status.mockRejectedValueOnce(new Error("initial read failed")).mockReturnValueOnce(recovery.promise);
    renderWithProviders(<SettingsView />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    const nextControl = screen.getByRole("switch", { name: "Update automatically" });
    nextControl.focus();

    await act(async () => { recovery.resolve(telemetryStatus()); });

    expect(screen.getByRole("switch", { name: "Anonymous usage analytics" })).toBeEnabled();
    expect(nextControl).toHaveFocus();
  });

  it("does not hand off focus on an automatic recovery", async () => {
    api.telemetry.status
      .mockRejectedValueOnce(new Error("initial read failed"))
      .mockRejectedValueOnce(new Error("retry failed"));
    renderWithProviders(<SettingsView />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    retry.focus();
    await act(async () => { fireEvent.click(retry); });
    expect(retry).toHaveFocus();

    await act(async () => { await invalidate(TELEMETRY_KEY); });

    expect(screen.getByRole("switch", { name: "Anonymous usage analytics" })).not.toHaveFocus();
    expect(screen.getByRole("button", { name: "Reset ID" })).not.toHaveFocus();
  });

  it("focuses Reset ID after Retry when the switches are disabled", async () => {
    api.telemetry.status
      .mockRejectedValueOnce(new Error("initial read failed"))
      .mockResolvedValueOnce({ ...telemetryStatus(), blockedReason: "environment" });
    renderWithProviders(<SettingsView />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);

    expect(await screen.findByRole("button", { name: "Reset ID" })).toHaveFocus();
  });

  it("keeps the last known privacy values visible if a refresh fails", async () => {
    api.telemetry.status.mockResolvedValueOnce({ ...telemetryStatus(), errorReportingEnabled: false });
    renderWithProviders(<SettingsView />);
    const usage = await screen.findByRole("switch", { name: "Anonymous usage analytics" });
    const crash = screen.getByRole("switch", { name: "Crash reports" });

    api.telemetry.status.mockRejectedValueOnce(new Error("refresh failed"));
    await act(async () => { await invalidate(TELEMETRY_KEY); });

    expect(usage).toBeEnabled();
    expect(usage).toBeChecked();
    expect(crash).toBeEnabled();
    expect(crash).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Reset ID" })).toBeEnabled();
  });

  it.each([
    ["up-to-date", "You're on the latest version."],
    ["downloaded", "Update ready"],
    ["error", "Couldn't reach GitHub"]
  ])("shows the %s update result", async (status, message) => {
    api.app.checkForUpdates.mockResolvedValue({ status, message });
    renderWithProviders(<SettingsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it("keeps gateway port and process id in the Advanced section", async () => {
    renderWithProviders(<SettingsView />);
    expect(await screen.findByText(/Listening on port 37373 · process 4242/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    await waitFor(() => expect(api.gateway.restart).toHaveBeenCalled());
  });

  it("shows Loading instead of Stopped/Restart before the gateway status is known", async () => {
    const initial = Promise.withResolvers<ReturnType<typeof statusReport>>();
    api.status.get.mockReturnValueOnce(initial.promise);
    renderWithProviders(<SettingsView />);
    expect(await screen.findByText("Checking gateway status…")).toBeInTheDocument();
    expect(screen.getByText("Loading")).toBeInTheDocument();
    expect(screen.queryByText("Stopped")).not.toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restart" })).not.toBeInTheDocument();
    await act(async () => { initial.resolve(statusReport()); });
    expect(await screen.findByText("Running")).toBeInTheDocument();
    expect(screen.queryByText("Loading")).not.toBeInTheDocument();
  });

  it("retries an unavailable gateway status with a read-only refetch and recovers", async () => {
    const privateDetails = "Could not read /Users/example/private/gateway.json";
    const retry = Promise.withResolvers<ReturnType<typeof statusReport>>();
    api.status.get.mockRejectedValueOnce(new Error(privateDetails)).mockReturnValueOnce(retry.promise);
    renderWithProviders(<SettingsView />);
    expect(await screen.findByText("Unavailable")).toBeInTheDocument();
    expect(screen.getByText("Couldn't check the gateway status.")).toBeInTheDocument();
    expect(screen.queryByText(privateDetails)).not.toBeInTheDocument();
    expect(screen.queryByText("Stopped")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restart" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("button", { name: "Trying again…" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Restart" })).not.toBeInTheDocument();
    await act(async () => { retry.resolve(statusReport({ daemon: { running: false } })); });
    expect(await screen.findByText("Stopped")).toBeInTheDocument();
    expect(screen.getByText("Not running")).toBeInTheDocument();
    expect(screen.queryByText("Unavailable")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restart" })).toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(2);
    expect(api.gateway.restart).not.toHaveBeenCalled();
    expect(api.gateway.start).not.toHaveBeenCalled();
    expect(api.gateway.stop).not.toHaveBeenCalled();
  });

  it("shows an explicit confirmed Running state", async () => {
    api.status.get.mockResolvedValue(statusReport({ daemon: { running: true, pid: 99, port: 4000, pidFile: "", logFile: "/tmp/daemon.log" } }));
    renderWithProviders(<SettingsView />);
    expect(await screen.findByText("Running")).toBeInTheDocument();
    expect(screen.getByText(/Listening on port 4000 · process 99/)).toBeInTheDocument();
    expect(screen.queryByText("Loading")).not.toBeInTheDocument();
  });

  it("keeps last known gateway details visible when a refresh fails", async () => {
    renderWithProviders(<SettingsView />);
    expect(await screen.findByText(/Listening on port 37373 · process 4242/)).toBeInTheDocument();

    api.status.get.mockRejectedValueOnce(new Error("refresh timed out"));
    await act(async () => {
      await invalidate(STATUS_KEY);
    });
    expect(await screen.findByText(/Showing the last known details/)).toBeInTheDocument();
    expect(screen.queryByText(/refresh timed out/)).not.toBeInTheDocument();
    expect(screen.getByText("Last known: Running")).toBeInTheDocument();
    expect(screen.getByText(/Listening on port 37373 · process 4242/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText(/Showing the last known details/)).not.toBeInTheDocument());
    expect(screen.getByText("Running")).toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(3);
    expect(api.gateway.restart).not.toHaveBeenCalled();
    expect(api.gateway.start).not.toHaveBeenCalled();
    expect(api.gateway.stop).not.toHaveBeenCalled();
  });
});
