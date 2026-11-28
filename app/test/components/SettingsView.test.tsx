import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { SettingsView } from "../../src/renderer/views/settings/SettingsView";
import { STATUS_KEY } from "../../src/renderer/hooks/useServers";
import { invalidate } from "../../src/renderer/lib/query";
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

  it("explains when diagnostics are disabled by the environment", async () => {
    api.telemetry.status.mockResolvedValue({ ...telemetryStatus(true), blockedReason: "environment" });
    renderWithProviders(<SettingsView />);
    expect(await screen.findByText(/turned off by an environment variable/)).toBeInTheDocument();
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
