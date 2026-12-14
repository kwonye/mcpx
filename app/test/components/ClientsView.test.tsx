import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { HarnessInstallation, ManagementSnapshot } from "../../src/shared/ipc-contract";
import { MANAGEMENT_KEY } from "../../src/renderer/hooks/useManagement";
import { STATUS_KEY } from "../../src/renderer/hooks/useServers";
import { invalidate } from "../../src/renderer/lib/query";
import { ClientsView } from "../../src/renderer/views/clients/ClientsView";
import { installApi, renderWithProviders, server, statusReport, type TestApi } from "./helpers";

let api: TestApi;

const harness = (id: string, label: string, overrides: Partial<HarnessInstallation> = {}): HarnessInstallation => ({
  id: `${id}:global`, harness: id, label, scope: "global", configPath: `/Users/ana/.${id}.json`, skillPaths: [], detected: true, mode: "automatic", transports: ["http"], components: ["mcp"], reload: "", ...overrides
});

describe("ClientsView", () => {
  beforeEach(() => {
    api = installApi((mock) => {
      mock.status.get.mockResolvedValue(statusReport({ servers: [server("github")] }));
      mock.management.snapshot.mockResolvedValue({
        revision: 3,
        capturedAt: new Date().toISOString(),
        servers: [], skills: [], packages: [], plugins: [],
        harnesses: [
          harness("claude", "Claude Code", { sync: { status: "SYNCED", lastSyncAt: new Date().toISOString() } }),
          harness("vscode", "VS Code", { sync: { status: "ERROR", message: "mcp.json is not valid JSON" } }),
          harness("kiro", "Kiro", { detected: false, configPath: null }),
          harness("future", "Future App", { sync: { status: "NEEDS_RESTART" } })
        ],
        operations: [{ id: "op-1", label: "Moved 2 items from Cursor into mcpx", phase: "complete", startedAt: new Date().toISOString(), updatedAt: "", progress: 1, undoable: true }]
      });
    });
  });

  it("lists apps with human names and plain sync states", async () => {
    renderWithProviders(<ClientsView />);
    const installed = await screen.findByRole("list", { name: "Installed apps" });
    expect(within(installed).getByText("Claude Code")).toBeInTheDocument();
    expect(within(installed).getByText("Synced")).toBeInTheDocument();
    expect(within(installed).getByText("Sync failed")).toBeInTheDocument();
    expect(within(installed).getByText("mcp.json is not valid JSON")).toBeInTheDocument();
    expect(within(installed).getByText("Needs Restart")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Not installed (1)"));
    expect(within(screen.getByRole("list", { name: "Apps not installed" })).getByText("Not installed")).toBeInTheDocument();
  });

  it("marks cached rows as last loaded after a snapshot failure and replaces them on a successful read-only retry", async () => {
    const initial = Promise.withResolvers<ManagementSnapshot>();
    const refresh = Promise.withResolvers<ManagementSnapshot>();
    const retry = Promise.withResolvers<ManagementSnapshot>();
    api.management.snapshot.mockReturnValueOnce(initial.promise).mockReturnValueOnce(refresh.promise).mockReturnValueOnce(retry.promise);
    const snapshot = { revision: 1, capturedAt: "", servers: [], skills: [], packages: [], plugins: [], operations: [] };
    renderWithProviders(<ClientsView />);
    await act(async () => { initial.resolve({ ...snapshot, harnesses: [harness("claude", "Fixture Client A")] }); });
    const installed = screen.getByRole("list", { name: "Installed apps" });
    expect(within(installed).getByText("Fixture Client A")).toBeInTheDocument();
    expect(screen.queryByText("Showing the last loaded clients and activity.")).not.toBeInTheDocument();

    let refreshing: Promise<unknown[]>;
    act(() => { refreshing = invalidate(MANAGEMENT_KEY); });
    expect(within(installed).getByText("Fixture Client A")).toBeInTheDocument();
    await act(async () => {
      refresh.reject(new Error("Synthetic snapshot read failure"));
      await refreshing;
    });
    expect(within(installed).getByText("Fixture Client A")).toBeInTheDocument();
    const notice = screen.getByText("Showing the last loaded clients and activity.").closest('[role="status"]') as HTMLElement;
    const button = within(notice).getByRole("button", { name: "Retry" });
    button.focus();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(within(notice).getByRole("button", { name: "Retrying…" })).toBeDisabled();
    expect(within(installed).getByText("Fixture Client A")).toBeInTheDocument();
    expect(within(installed).queryByText("Fixture Client B")).not.toBeInTheDocument();

    await act(async () => { retry.resolve({ ...snapshot, revision: 2, harnesses: [harness("cursor", "Fixture Client B")] }); });
    expect(within(installed).getByText("Fixture Client B")).toBeInTheDocument();
    expect(within(installed).queryByText("Fixture Client A")).not.toBeInTheDocument();
    expect(notice).not.toBeInTheDocument();
    expect(api.management.snapshot).toHaveBeenCalledTimes(3);
    expect(api.status.get).toHaveBeenCalledTimes(1);
    expect(api.management.planAdoption).not.toHaveBeenCalled();
    expect(api.status.syncAll).not.toHaveBeenCalled();
    expect(api.management.setHarnessMode).not.toHaveBeenCalled();
  });

  it("keeps client details visible while waiting for the first server count", async () => {
    const status = Promise.withResolvers<ReturnType<typeof statusReport>>();
    api.status.get.mockReturnValue(status.promise);
    renderWithProviders(<ClientsView />);

    expect(await screen.findByText(/^Loading server count… · synced .* · .*\.claude\.json$/)).toBeInTheDocument();
    expect(screen.queryByText(/No servers yet/)).not.toBeInTheDocument();

    status.resolve(statusReport());
    expect(await screen.findByText(/^No servers yet · synced .* · .*\.claude\.json$/)).toBeInTheDocument();
  });

  it("CLT-01 retries a failed first count read while keeping installed rows mounted", async () => {
    const retry = Promise.withResolvers<ReturnType<typeof statusReport>>();
    api.status.get.mockRejectedValueOnce(new Error("Status unavailable")).mockReturnValueOnce(retry.promise);
    renderWithProviders(<ClientsView />);

    expect(await screen.findByText(/^Server count unavailable · synced .* · .*\.claude\.json$/)).toBeInTheDocument();
    expect(screen.queryByText(/No servers yet|Loading server count/)).not.toBeInTheDocument();
    const installed = screen.getByRole("list", { name: "Installed apps" });
    fireEvent.click(screen.getByRole("button", { name: "Retry server counts" }));
    expect(screen.getByRole("button", { name: "Retrying server counts…" })).toBeDisabled();
    expect(screen.getByRole("list", { name: "Installed apps" })).toBe(installed);

    await act(async () => {
      retry.resolve(statusReport({ servers: [server("fixture", { clients: [{ clientId: "claude:global", managed: true, status: "SYNCED" }] })] }));
    });
    expect(within(installed).getByText(/^1 server · synced /)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry server counts" })).not.toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(2);
    expect(api.management.snapshot).toHaveBeenCalledTimes(1);
    expect(api.status.syncAll).not.toHaveBeenCalled();
    expect(api.management.planAdoption).not.toHaveBeenCalled();
    expect(api.management.setHarnessMode).not.toHaveBeenCalled();
  });

  it("syncs every app on demand", async () => {
    api.status.syncAll.mockResolvedValue({ results: [{ clientId: "claude", status: "SYNCED" }, { clientId: "vscode", status: "ERROR", message: "bad json" }], hasErrors: true });
    renderWithProviders(<ClientsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Sync now" }));
    expect(await screen.findByText("1 app couldn't be updated")).toBeInTheDocument();
    expect(screen.getByText("VS Code: bad json")).toBeInTheDocument();
  });

  it.each([
    { source: "snapshot", message: "OPAQUE_ROW_DIAGNOSTIC OPAQUE_ROW_CREDENTIAL" },
    { source: "snapshot", message: undefined },
    { source: "fallback", message: "OPAQUE_ROW_DIAGNOSTIC OPAQUE_ROW_CREDENTIAL" },
    { source: "fallback", message: undefined }
  ])("CLT-03 explains incompatibility on the affected $source row with message $message", async ({ source, message }) => {
    const unsupported = { status: "UNSUPPORTED_HTTP" as const, message };
    const synced = { status: "SYNCED" as const };
    api.status.get.mockResolvedValue(statusReport({ clients: { "claude-desktop": unsupported, codex: synced } }));
    if (source === "snapshot") {
      api.management.snapshot.mockResolvedValue({
        revision: 1, capturedAt: "", servers: [], skills: [], packages: [], plugins: [], operations: [],
        harnesses: [harness("claude-desktop", "Claude Desktop", { sync: unsupported }), harness("codex", "Codex", { sync: synced })]
      });
    } else {
      api.management.snapshot.mockRejectedValue(new Error("Synthetic snapshot read failure"));
    }
    const { container } = renderWithProviders(<ClientsView />);

    const installed = await screen.findByRole("list", { name: "Installed apps" });
    if (source === "fallback") await screen.findByText("The background service isn't responding");
    const affected = within(within(installed).getByText("Claude Desktop").closest("li")!);
    const unaffected = within(within(installed).getByText("Codex").closest("li")!);
    const explanation = "This app can't connect to URL-based servers, so mcpx can't manage it.";
    expect(affected.getByText("Not supported")).toBeInTheDocument();
    expect(affected.getByText(explanation)).toBeInTheDocument();
    expect(unaffected.getByText("Synced")).toBeInTheDocument();
    expect(screen.getAllByText(explanation)).toHaveLength(1);
    expect(container).not.toHaveTextContent(/OPAQUE_ROW_/);
    expect(api.status.get).toHaveBeenCalledTimes(1);
    expect(api.management.snapshot).toHaveBeenCalledTimes(1);
    expect(api.status.syncAll).not.toHaveBeenCalled();
    expect(api.management.setHarnessMode).not.toHaveBeenCalled();
    expect(api.management.planAdoption).not.toHaveBeenCalled();
  });

  it.each([
    { synced: 0, title: "No apps updated" },
    { synced: 1, title: "Some apps couldn't be updated" }
  ])("CLT-04 reports unsupported apps with $synced successful syncs", async ({ synced, title }) => {
    const diagnostic = { message: "OPAQUE_SYNC_DIAGNOSTIC OPAQUE_SYNC_CREDENTIAL", configPath: "/OPAQUE_CONFIG_PATH" };
    api.status.syncAll.mockResolvedValue({
      results: [
        { ...diagnostic, clientId: "claude-desktop@/OPAQUE_PROJECT_PATH", status: "UNSUPPORTED_HTTP" },
        { ...diagnostic, clientId: "OPAQUE_UNKNOWN_ID", status: "UNSUPPORTED_HTTP" },
        { clientId: "constructor", status: "UNSUPPORTED_HTTP" },
        { clientId: "kiro", status: "SKIPPED" },
        ...(synced ? [{ clientId: "codex", status: "SYNCED" }] : [])
      ],
      hasErrors: false
    });
    const { container } = renderWithProviders(<ClientsView />);
    await screen.findByRole("combobox", { name: "How mcpx manages Claude Code" });
    expect(api.status.get).toHaveBeenCalledTimes(1);
    expect(api.management.snapshot).toHaveBeenCalledTimes(1);
    expect(api.status.syncAll).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    const notification = within((await screen.findByText(title)).closest('[role="status"]')!);
    const explanation = "No support for URL-based servers: Claude Desktop, Unrecognized app.";
    expect(notification.getByText(synced
      ? `1 app up to date. ${explanation} Restart open apps to pick up changes.`
      : explanation)).toBeInTheDocument();
    expect(screen.queryByText("Sync complete")).not.toBeInTheDocument();
    expect(container.innerHTML).not.toMatch(/opaque[ _]/i);
    expect(api.status.syncAll).toHaveBeenCalledTimes(1);
    expect(api.status.get).toHaveBeenCalledTimes(2);
    expect(api.management.snapshot).toHaveBeenCalledTimes(2);
    expect(api.status.tokenCounts).not.toHaveBeenCalled();
    expect(api.management.setHarnessMode).not.toHaveBeenCalled();
    expect(api.management.planAdoption).not.toHaveBeenCalled();
  });

  it.each(["observe", "selected"] as const)("CLT-06 describes detection when the second app is in %s mode", async (mode) => {
    api.management.snapshot.mockResolvedValue({
      revision: 1, capturedAt: "", servers: [], skills: [], packages: [], plugins: [], operations: [],
      harnesses: [
        harness("cursor", "Cursor", { mode: "observe" }),
        harness("codex", "Codex", { mode, sync: { status: "SYNCED" } })
      ]
    });
    renderWithProviders(<ClientsView />);

    const installed = within(await screen.findByRole("list", { name: "Installed apps" }));
    expect(screen.getByText("Supported apps detected on this computer.")).toBeInTheDocument();
    expect(installed.getAllByText("Watching only")).toHaveLength(mode === "observe" ? 2 : 1);
    expect(installed.getByRole("combobox", { name: "How mcpx manages Cursor" })).toHaveDisplayValue("Watch only");
    expect(installed.getByRole("combobox", { name: "How mcpx manages Codex" }))
      .toHaveDisplayValue(mode === "observe" ? "Watch only" : "Manage what I pick");
    expect(api.status.get).toHaveBeenCalledTimes(1);
    expect(api.management.snapshot).toHaveBeenCalledTimes(1);
    expect(api.status.syncAll).not.toHaveBeenCalled();
    expect(api.management.setHarnessMode).not.toHaveBeenCalled();
    expect(api.management.planAdoption).not.toHaveBeenCalled();
  });

  it("changes how mcpx manages an app", async () => {
    renderWithProviders(<ClientsView />);
    const select = await screen.findByRole("combobox", { name: "How mcpx manages Claude Code" });
    fireEvent.change(select, { target: { value: "observe" } });
    await waitFor(() => expect(api.management.setHarnessMode).toHaveBeenCalledWith("claude:global", "observe"));
  });

  it("reviews and adopts existing setups", async () => {
    api.management.planAdoption.mockResolvedValue({
      id: "plan-1", createdAt: "", configHash: "", errors: [],
      items: [
        { id: "a", harness: "cursor", kind: "mcp", name: "notion", path: "/x", nativeKey: "", fingerprint: "", action: "import", canonicalId: "", reload: "" },
        { id: "b", harness: "vscode", kind: "mcp", name: "postgres", path: "/y", nativeKey: "", fingerprint: "", action: "conflict", canonicalId: "", reason: "Different config", reload: "" }
      ]
    });
    renderWithProviders(<ClientsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Find existing setups" }));
    const dialog = await screen.findByRole("dialog", { name: "Bring existing setups into mcpx" });
    expect(within(dialog).getByRole("checkbox", { name: "Move notion from Cursor" })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: "Move postgres from VS Code" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Move selected" }));
    await waitFor(() => expect(api.management.applyAdoption).toHaveBeenCalledWith(expect.objectContaining({ id: "plan-1" }), ["a"]));
  });

  it("undoes an operation from recent activity", async () => {
    renderWithProviders(<ClientsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(api.management.rollback).toHaveBeenCalledWith("op-1"));
  });

  it("CLT-01 preserves watch-only rows and marks cached per-installation counts until a retry succeeds", async () => {
    // Real convention: report clientIds are installation ids — the bare harness id
    // for global installs, a scoped id for project installs (see installationAdapters).
    const projectId = "claude@/Users/ana/src/api";
    const otherProjectId = "claude@/Users/ana/src/docs";
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const mapping = (clientId: string, managed: boolean, status = "SYNCED") => ({ clientId, managed, status });
    api.status.get.mockResolvedValue(statusReport({
      servers: [
        server("github", { clients: [mapping("claude", true), mapping(projectId, true), mapping(otherProjectId, false, "ERROR")] }),
        server("linear", { clients: [mapping("claude", true), mapping(projectId, false), mapping(otherProjectId, false, "ERROR")] })
      ]
    }));
    api.management.snapshot.mockResolvedValue({
      revision: 4, capturedAt: new Date().toISOString(), servers: [], skills: [], packages: [], plugins: [], operations: [],
      harnesses: [
        harness("claude", "Claude Code", { id: "claude", mode: "observe", sync: { status: "SYNCED", lastSyncAt: twoHoursAgo } }),
        harness("claude", "Claude Code · api", { id: projectId, scope: "project", projectPath: "/Users/ana/src/api", configPath: "/Users/ana/src/api/.mcp.json", mode: "selected", sync: { status: "SYNCED" } }),
        harness("claude", "Claude Code · docs", { id: otherProjectId, scope: "project", projectPath: "/Users/ana/src/docs", configPath: "/Users/ana/src/docs/.mcp.json", mode: "observe", sync: { status: "ERROR", lastSyncAt: twoHoursAgo } }),
        harness("claude", "Claude Code · web", { id: "claude@/Users/ana/src/web", scope: "project", projectPath: "/Users/ana/src/web", detected: false, mode: "observe", sync: { status: "SYNCED" } })
      ]
    });
    renderWithProviders(<ClientsView />);
    const installed = await screen.findByRole("list", { name: "Installed apps" });

    const globalRow = within(installed).getByText("Claude Code").closest("li") as HTMLElement;
    expect(within(globalRow).getByText("Watching only")).toBeInTheDocument();
    expect(within(globalRow).queryByText("Synced")).not.toBeInTheDocument();
    expect(within(globalRow).getByText(/^2 servers · previously synced 2 hr ago/)).toBeInTheDocument();

    const projectRow = within(installed).getByText("Claude Code · api").closest("li") as HTMLElement;
    expect(within(projectRow).getByText(/^1 server · /)).toBeInTheDocument();
    expect(within(projectRow).getByRole("combobox", { name: "How mcpx manages Claude Code · api" })).toHaveValue("selected");

    const otherProjectRow = within(installed).getByText("Claude Code · docs").closest("li") as HTMLElement;
    expect(within(otherProjectRow).getByText(/^No servers yet · /)).toBeInTheDocument();
    expect(within(otherProjectRow).getByText("Watching only")).toBeInTheDocument();
    expect(within(otherProjectRow).queryByText(/previously synced|Sync failed/)).not.toBeInTheDocument();

    // A missing project configuration stays discoverable, not masked as watching.
    const missing = screen.getByRole("list", { name: "Apps not installed" });
    const missingRow = within(missing).getByText("Claude Code · web").closest("li") as HTMLElement;
    expect(within(missingRow).getByText("Not installed")).toBeInTheDocument();
    expect(within(missingRow).queryByRole("combobox")).not.toBeInTheDocument();

    const refresh = Promise.withResolvers<ReturnType<typeof statusReport>>();
    api.status.get.mockReturnValueOnce(refresh.promise);
    let refreshing: Promise<unknown[]>;
    act(() => { refreshing = invalidate(STATUS_KEY); });
    expect(api.status.get).toHaveBeenCalledTimes(2);
    expect(within(globalRow).getByText(/^2 servers · /)).toBeInTheDocument();
    expect(within(projectRow).getByText(/^1 server · /)).toBeInTheDocument();
    expect(within(otherProjectRow).getByText(/^No servers yet · /)).toBeInTheDocument();

    await act(async () => {
      refresh.reject(new Error("Status unavailable"));
      await refreshing;
    });
    expect(within(globalRow).getByText(/^2 servers \(last loaded\) · /)).toBeInTheDocument();
    expect(within(projectRow).getByText(/^1 server \(last loaded\) · /)).toBeInTheDocument();
    expect(within(otherProjectRow).getByText(/^0 servers \(last loaded\) · /)).toBeInTheDocument();

    const retry = Promise.withResolvers<ReturnType<typeof statusReport>>();
    api.status.get.mockReturnValueOnce(retry.promise);
    fireEvent.click(screen.getByRole("button", { name: "Retry server counts" }));
    expect(screen.getByRole("button", { name: "Retrying server counts…" })).toBeDisabled();
    expect(within(globalRow).getByText(/^2 servers \(last loaded\) · /)).toBeInTheDocument();
    await act(async () => {
      retry.resolve(statusReport({ servers: [server("fixture", { clients: [mapping("claude", true)] })] }));
    });
    expect(within(globalRow).getByText(/^1 server · /)).toBeInTheDocument();
    expect(within(projectRow).getByText(/^No servers yet · /)).toBeInTheDocument();
    expect(screen.queryByText(/last loaded/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry server counts" })).not.toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(3);
    expect(api.management.snapshot).toHaveBeenCalledTimes(1);
    expect(api.status.syncAll).not.toHaveBeenCalled();
    expect(api.management.planAdoption).not.toHaveBeenCalled();
    expect(api.management.setHarnessMode).not.toHaveBeenCalled();
  });

  it("falls back to the status report when the background service is down", async () => {
    api.management.snapshot.mockRejectedValue(new Error("connect ENOENT"));
    api.status.get.mockResolvedValue(statusReport({ clients: { cursor: { status: "SYNCED" }, "claude-desktop": { status: "SKIPPED" } } }));
    renderWithProviders(<ClientsView />);
    expect(await screen.findByText("The background service isn't responding")).toBeInTheDocument();
    expect(screen.queryByText("Kiro")).not.toBeInTheDocument();
    expect(within(await screen.findByRole("list", { name: "Installed apps" })).getByText("Cursor")).toBeInTheDocument();
  });

  it("CLT-02 explains an empty fallback and replaces it after the service retry", async () => {
    api.status.get.mockResolvedValue(statusReport());
    const retry = Promise.withResolvers<ManagementSnapshot>();
    api.management.snapshot.mockRejectedValueOnce(new Error("Synthetic snapshot read failure")).mockReturnValueOnce(retry.promise);
    renderWithProviders(<ClientsView />);

    expect(await screen.findByText("No clients in the last status report")).toBeInTheDocument();
    expect(screen.queryByText(/No supported apps found yet/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByText("No clients in the last status report")).toBeInTheDocument();
    await act(async () => {
      retry.resolve({
        revision: 1, capturedAt: "", servers: [], skills: [], packages: [], plugins: [], operations: [],
        harnesses: [harness("cursor", "Fixture Cursor")]
      });
    });
    expect(within(screen.getByRole("list", { name: "Installed apps" })).getByText("Fixture Cursor")).toBeInTheDocument();
    expect(screen.queryByText("No clients in the last status report")).not.toBeInTheDocument();
    expect(api.management.snapshot).toHaveBeenCalledTimes(2);
    expect(api.status.get).toHaveBeenCalledTimes(1);
    expect(api.status.syncAll).not.toHaveBeenCalled();
    expect(api.management.planAdoption).not.toHaveBeenCalled();
  });

  it("CLT-02 retains installation guidance after successful empty detection", async () => {
    api.status.get.mockResolvedValue(statusReport());
    api.management.snapshot.mockResolvedValue({
      revision: 1, capturedAt: "", servers: [], skills: [], packages: [], plugins: [], operations: [], harnesses: []
    });
    renderWithProviders(<ClientsView />);

    expect(await screen.findByText("No supported apps found yet. Install one, then choose Sync now.")).toBeInTheDocument();
    expect(screen.queryByText("No clients in the last status report")).not.toBeInTheDocument();
  });

  it("CLT-05 shows distinct fallback project names and counts by installation ID", async () => {
    const path = "/fixture/docs";
    const projectId = `claude@${path}`;
    const global = { clientId: "claude", managed: true, status: "SYNCED" };
    const project = { ...global, clientId: projectId };
    api.management.snapshot.mockRejectedValue(new Error("Synthetic snapshot read failure"));
    api.status.get.mockResolvedValue(statusReport({
      projects: { [path]: { name: "Fixture Docs", path } },
      servers: [server("fixture-one", { clients: [global, project] }), server("fixture-two", { clients: [global] })]
    }));
    renderWithProviders(<ClientsView />);

    const installed = await screen.findByRole("list", { name: "Installed apps" });
    const globalRow = within(installed).getByText("Claude Code").closest("li")!;
    const projectRow = within(installed).getByText("Claude Code · Fixture Docs").closest("li")!;
    expect(within(globalRow).getByText("2 servers")).toBeInTheDocument();
    expect(within(projectRow).getByText("1 server")).toBeInTheDocument();
    expect(within(installed).queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("shows only evidence-backed apps in the status fallback", async () => {
    const snapshot = Promise.withResolvers<ManagementSnapshot>();
    const initial = Promise.withResolvers<ReturnType<typeof statusReport>>();
    const refresh = Promise.withResolvers<ReturnType<typeof statusReport>>();
    api.management.snapshot.mockReturnValueOnce(snapshot.promise);
    api.status.get.mockReturnValueOnce(initial.promise).mockReturnValueOnce(refresh.promise);
    renderWithProviders(<ClientsView />);
    await act(async () => {
      initial.resolve(statusReport());
      snapshot.reject(new Error("Synthetic snapshot read failure"));
    });
    expect(screen.queryByRole("list", { name: "Installed apps" })).not.toBeInTheDocument();

    act(() => { void invalidate(STATUS_KEY); });
    await act(async () => {
      refresh.resolve(statusReport({
        clients: { cursor: { status: "SYNCED" }, "claude-desktop": { status: "SKIPPED" } },
        servers: [server("fixture", { clients: [
          { clientId: "codex", status: "SYNCED", managed: true },
          { clientId: "kiro", status: "SKIPPED", managed: false }
        ] })]
      }));
    });
    const installed = screen.getByRole("list", { name: "Installed apps" });
    expect(within(installed).getAllByRole("listitem")).toHaveLength(2);
    expect(within(installed).getByText("Cursor")).toBeInTheDocument();
    expect(within(installed).getByText("Codex")).toBeInTheDocument();
    const missing = screen.getByRole("list", { name: "Apps not installed" });
    expect(within(missing).getAllByRole("listitem")).toHaveLength(1);
    expect(within(missing).getByText("Claude Desktop")).toBeInTheDocument();
    expect(api.management.planAdoption).not.toHaveBeenCalled();
    expect(api.status.syncAll).not.toHaveBeenCalled();
  });

  it.each(["snapshot", "fallback"])("distinguishes failed attempts from successful syncs in %s rows", async (source) => {
    const snapshot = Promise.withResolvers<ManagementSnapshot>();
    const lastSyncAt = new Date(Date.now() - 5 * 60_000).toISOString();
    const failed = { status: "ERROR" as const, lastSyncAt };
    const succeeded = { status: "SYNCED" as const, lastSyncAt };
    api.management.snapshot.mockReturnValueOnce(snapshot.promise);
    api.status.get.mockResolvedValue(statusReport({ clients: { cursor: failed, codex: succeeded } }));
    renderWithProviders(<ClientsView />);
    await act(async () => {
      if (source === "fallback") snapshot.reject(new Error("Synthetic snapshot read failure"));
      else snapshot.resolve({
        revision: 1, capturedAt: "", servers: [], skills: [], packages: [], plugins: [], operations: [],
        harnesses: [harness("cursor", "Cursor", { sync: failed }), harness("codex", "Codex", { sync: succeeded })]
      });
    });
    const installed = screen.getByRole("list", { name: "Installed apps" });
    const row = (name: string) => within(within(installed).getByText(name).closest("li")!);
    expect(row("Cursor").getByText("Sync failed")).toBeInTheDocument();
    expect(row("Cursor").queryByText(/· synced /)).not.toBeInTheDocument();
    expect(row("Cursor").getByText(/· sync attempted 5 min ago/)).toBeInTheDocument();
    expect(row("Codex").getByText(/· synced 5 min ago/)).toBeInTheDocument();
    expect(api.status.syncAll).not.toHaveBeenCalled();
    expect(api.management.planAdoption).not.toHaveBeenCalled();
  });
});
