import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { STATUS_KEY } from "../../src/renderer/hooks/useServers";
import { invalidate } from "../../src/renderer/lib/query";
import { ClientsView } from "../../src/renderer/views/clients/ClientsView";
import { installApi, renderWithProviders, server, statusReport, type TestApi } from "./helpers";

let api: TestApi;

const harness = (id: string, label: string, overrides: Record<string, unknown> = {}) => ({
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
    expect(within(screen.getByRole("list", { name: "Apps not installed" })).getByText("Not installed")).toBeInTheDocument();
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

  it("shows unavailable counts after the first status read fails", async () => {
    api.status.get.mockRejectedValue(new Error("Status unavailable"));
    renderWithProviders(<ClientsView />);

    expect(await screen.findByText(/^Server count unavailable · synced .* · .*\.claude\.json$/)).toBeInTheDocument();
    expect(screen.queryByText(/No servers yet|Loading server count/)).not.toBeInTheDocument();
  });

  it("syncs every app on demand", async () => {
    api.status.syncAll.mockResolvedValue({ results: [{ clientId: "claude", status: "SYNCED" }, { clientId: "vscode", status: "ERROR", message: "bad json" }], hasErrors: true });
    renderWithProviders(<ClientsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Sync now" }));
    expect(await screen.findByText("1 app couldn't be updated")).toBeInTheDocument();
    expect(screen.getByText("VS Code: bad json")).toBeInTheDocument();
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

  it("shows watch-only apps as watching even with an old sync record, and per-installation server counts", async () => {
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
    expect(within(globalRow).getByText(/^2 servers · /)).toBeInTheDocument();
    expect(within(projectRow).getByText(/^1 server · /)).toBeInTheDocument();
    expect(within(otherProjectRow).getByText(/^No servers yet · /)).toBeInTheDocument();
  });

  it("falls back to the status report when the background service is down", async () => {
    api.management.snapshot.mockRejectedValue(new Error("connect ENOENT"));
    api.status.get.mockResolvedValue(statusReport({ clients: { cursor: { status: "SYNCED" }, "claude-desktop": { status: "SKIPPED" } } }));
    renderWithProviders(<ClientsView />);
    expect(await screen.findByText("The background service isn't responding")).toBeInTheDocument();
    expect(within(await screen.findByRole("list", { name: "Installed apps" })).getByText("Cursor")).toBeInTheDocument();
  });
});
