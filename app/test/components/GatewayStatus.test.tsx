import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { STATUS_KEY } from "../../src/renderer/hooks/useServers";
import { invalidate } from "../../src/renderer/lib/query";
import { Popover } from "../../src/renderer/popover/Popover";
import { GatewayControl } from "../../src/renderer/shell/GatewayControl";
import { installApi, renderWithProviders, statusReport, type TestApi } from "./helpers";

describe.each([
  {
    surface: "shell",
    Control: GatewayControl,
    checking: "Checking gateway",
    unavailable: "Gateway unavailable",
    running: "Gateway running",
    stopped: "Gateway stopped",
    start: "Start gateway",
    stop: "Stop gateway"
  },
  {
    surface: "popover",
    Control: Popover,
    checking: "Checking…",
    unavailable: "Unavailable",
    running: "Running",
    stopped: "Stopped",
    start: "Start gateway",
    stop: "Stop gateway"
  }
])("$surface gateway status", ({ Control, checking, unavailable, running, stopped, start, stop }) => {
  let api: TestApi;
  const stoppedReport = statusReport({ daemon: { running: false } });

  beforeEach(() => { api = installApi(); });

  it("shows unavailable after the first read fails, then recovers through a read-only retry", async () => {
    const initial = Promise.withResolvers<ReturnType<typeof statusReport>>();
    const retry = Promise.withResolvers<ReturnType<typeof statusReport>>();
    api.status.get.mockReturnValueOnce(initial.promise).mockReturnValueOnce(retry.promise);
    renderWithProviders(<Control />, { navigation: false });

    expect(screen.getByText(checking)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: start })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: stop })).not.toBeInTheDocument();
    await act(async () => { initial.reject(new Error("Fixture first read failed")); });
    expect(screen.getByText(unavailable)).toBeInTheDocument();
    expect(screen.queryByText(checking)).not.toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(1);

    const retryButton = screen.getByRole("button", { name: /Retry/ });
    fireEvent.click(retryButton);
    expect(retryButton).toBeDisabled();
    expect(api.status.get).toHaveBeenCalledTimes(2);
    await act(async () => { retry.resolve(stoppedReport); });
    expect(screen.getByText(stopped)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: start })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();
    expect(api.status.tokenCounts).not.toHaveBeenCalled();
    expect(api.gateway.start).not.toHaveBeenCalled();
    expect(api.gateway.stop).not.toHaveBeenCalled();
    expect(api.gateway.restart).not.toHaveBeenCalled();
  });

  it("marks a cached running state as last known after a failed refresh, then confirms the retry result", async () => {
    renderWithProviders(<Control />, { navigation: false });
    expect(await screen.findByText(running)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: stop })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();
    const tokenReads = api.status.tokenCounts.mock.calls.length;

    api.status.get.mockRejectedValueOnce(new Error("Fixture refresh failed"));
    await act(async () => { await invalidate(STATUS_KEY); });
    expect(screen.getByText("Last known: Running")).toBeInTheDocument();
    expect(screen.queryByText(running)).not.toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(2);

    api.status.get.mockResolvedValueOnce(stoppedReport);
    fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
    expect(await screen.findByText(stopped)).toBeInTheDocument();
    expect(screen.queryByText("Last known: Running")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: start })).toBeEnabled();
    expect(api.status.get).toHaveBeenCalledTimes(3);
    expect(api.status.tokenCounts).toHaveBeenCalledTimes(tokenReads);
    expect(api.gateway.start).not.toHaveBeenCalled();
    expect(api.gateway.stop).not.toHaveBeenCalled();
    expect(api.gateway.restart).not.toHaveBeenCalled();
  });
});
