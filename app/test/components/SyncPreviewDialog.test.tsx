import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { HarnessSyncPlan, SyncPlan } from "../../src/shared/ipc-contract";
import { ClientsView } from "../../src/renderer/views/clients/ClientsView";
import { installApi, renderWithProviders, server, statusReport, type TestApi } from "./helpers";

let api: TestApi;

function makeHarnessPlan(overrides: Partial<HarnessSyncPlan> = {}): HarnessSyncPlan {
  return {
    id: "claude",
    harness: "claude",
    label: "Claude Code",
    scope: "global",
    mode: "selected",
    format: "json",
    configPath: "/Users/ana/.claude.json",
    configExists: true,
    container: ["mcpServers"],
    status: "changes",
    changes: [],
    documentChanges: [],
    summary: { create: 0, update: 0, remove: 0, conflict: 0, unchanged: 0, documentChanges: 0 },
    message: "Reload the harness configuration or restart its session.",
    ...overrides
  };
}

function makePlan(harnesses: HarnessSyncPlan[]): SyncPlan {
  const summary = {
    clients: harnesses.length,
    clientsWithChanges: harnesses.filter((h) => h.status === "changes").length,
    clientsWithConflicts: harnesses.filter((h) => h.status === "conflict").length,
    clientsBlockedOrError: harnesses.filter((h) => h.status === "blocked" || h.status === "error" || h.status === "unsupported").length,
    create: harnesses.reduce((n, h) => n + h.summary.create, 0),
    update: harnesses.reduce((n, h) => n + h.summary.update, 0),
    remove: harnesses.reduce((n, h) => n + h.summary.remove, 0),
    conflict: harnesses.reduce((n, h) => n + h.summary.conflict, 0),
    unchanged: harnesses.reduce((n, h) => n + h.summary.unchanged, 0),
    documentChanges: harnesses.reduce((n, h) => n + h.summary.documentChanges, 0)
  };
  return {
    revision: 4,
    gatewayUrl: "http://127.0.0.1:37373/mcp",
    harnesses,
    summary
  };
}

describe("SyncPreviewDialog in ClientsView", () => {
  beforeEach(() => {
    api = installApi((mock) => {
      mock.status.get.mockResolvedValue(statusReport({ servers: [server("github")] }));
      mock.management.snapshot.mockResolvedValue({
        revision: 4,
        capturedAt: new Date().toISOString(),
        servers: [],
        skills: [],
        packages: [],
        plugins: [],
        operations: [],
        harnesses: [
          {
            id: "claude",
            harness: "claude",
            label: "Claude Code",
            scope: "global",
            configPath: "/Users/ana/.claude.json",
            skillPaths: [],
            detected: true,
            mode: "selected",
            transports: ["http", "stdio"],
            components: ["mcp", "skill"],
            reload: ""
          },
          {
            id: "codex",
            harness: "codex",
            label: "Codex",
            scope: "global",
            configPath: "/Users/ana/.codex/config.toml",
            skillPaths: [],
            detected: true,
            mode: "selected",
            transports: ["http", "stdio"],
            components: ["mcp", "skill"],
            reload: ""
          }
        ]
      });
    });
  });

  it("previews global drift and proposed changes before applying sync", async () => {
    api.status.planSync.mockResolvedValueOnce(makePlan([
      makeHarnessPlan({
        status: "changes",
        changes: [
          {
            name: "linear (mcpx)",
            serverName: "linear",
            action: "create",
            drifted: false,
            reason: "New managed entry will be added to the client config.",
            fields: [
              { path: "url", kind: "added", after: "http://127.0.0.1:37373", redacted: true },
              { path: "headers.Authorization", kind: "added", redacted: true }
            ]
          },
          {
            name: "github (mcpx)",
            serverName: "github",
            action: "update",
            drifted: false,
            reason: "Gateway or server settings changed since last sync.",
            fields: [{ path: "url", kind: "changed", before: "http://127.0.0.1:37373", after: "http://127.0.0.1:38383", redacted: true }]
          },
          {
            name: "old (mcpx)",
            action: "remove",
            drifted: false,
            reason: "Server is disabled or removed from mcpx; managed entry will be removed.",
            fields: [{ path: "type", kind: "removed", before: "http" }]
          },
          {
            name: "steady (mcpx)",
            serverName: "steady",
            action: "unchanged",
            drifted: false,
            fields: []
          }
        ],
        documentChanges: [
          { path: "disabledMcpServers", kind: "removed", before: ["github (mcpx)"] }
        ],
        summary: { create: 1, update: 1, remove: 1, conflict: 0, unchanged: 1, documentChanges: 1 }
      }),
      makeHarnessPlan({
        id: "codex",
        harness: "codex",
        label: "Codex",
        format: "toml",
        configPath: "/Users/ana/.codex/config.toml",
        status: "conflict",
        changes: [
          {
            name: "slack (mcpx)",
            serverName: "slack",
            action: "conflict",
            conflictKind: "local-edit",
            drifted: true,
            reason: "Managed entry \"slack (mcpx)\" was edited locally; sync will pause instead of overwriting it.",
            fields: [{ path: "http_headers.Authorization", kind: "changed", redacted: true }]
          }
        ],
        summary: { create: 0, update: 0, remove: 0, conflict: 1, unchanged: 0, documentChanges: 0 }
      })
    ]));

    renderWithProviders(<ClientsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview changes" }));

    const dialog = await screen.findByRole("dialog", { name: "Preview client changes" });
    expect(within(dialog).getByText("1 client will pause on conflict")).toBeInTheDocument();
    expect(within(dialog).getByText("linear (mcpx)")).toBeInTheDocument();
    expect(within(dialog).getByText("github (mcpx)")).toBeInTheDocument();
    expect(within(dialog).getByText("old (mcpx)")).toBeInTheDocument();
    expect(within(dialog).getByText("slack (mcpx)")).toBeInTheDocument();
    expect(within(dialog).getByText("Conflict · Local edit")).toBeInTheDocument();
    expect(within(dialog).getByText("Document settings")).toBeInTheDocument();
    expect(within(dialog).getByText("1 unchanged entry")).toBeInTheDocument();
    expect(within(dialog).getByText("http://127.0.0.1:37373 (origin only)")).toBeInTheDocument();
    expect(within(dialog).getByText("added (value omitted)")).toBeInTheDocument();
    expect(within(dialog).getByText("http://127.0.0.1:37373 -> http://127.0.0.1:38383 (origin only)")).toBeInTheDocument();
    expect(within(dialog).getByText("value changed (omitted)")).toBeInTheDocument();
    expect(api.status.planSync).toHaveBeenCalledWith(undefined);
    expect(api.status.syncAll).not.toHaveBeenCalled();

    // Cancel closes without syncing
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(api.status.syncAll).not.toHaveBeenCalled();

    // Reopen and apply
    api.status.planSync.mockResolvedValueOnce(makePlan([
      makeHarnessPlan({
        changes: [{ name: "linear (mcpx)", serverName: "linear", action: "create", drifted: false, fields: [] }],
        summary: { create: 1, update: 0, remove: 0, conflict: 0, unchanged: 0, documentChanges: 0 }
      })
    ]));
    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    const applyDialog = await screen.findByRole("dialog", { name: "Preview changes for Claude Code" });
    fireEvent.click(within(applyDialog).getByRole("button", { name: "Apply changes" }));

    await waitFor(() => expect(api.status.syncAll).toHaveBeenCalledWith());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(api.status.get).toHaveBeenCalledTimes(2);
    expect(api.management.snapshot).toHaveBeenCalledTimes(2);
  });

  it("previews and applies a single client from its More actions menu", async () => {
    api.status.planSync.mockResolvedValueOnce(makePlan([
      makeHarnessPlan({
        changes: [{ name: "github (mcpx)", serverName: "github", action: "create", drifted: false, fields: [] }],
        summary: { create: 1, update: 0, remove: 0, conflict: 0, unchanged: 0, documentChanges: 0 }
      })
    ]));

    renderWithProviders(<ClientsView />);
    fireEvent.click(await screen.findByRole("button", { name: "More actions for Claude Code" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Preview changes" }));

    expect(api.status.planSync).toHaveBeenCalledWith(["claude"]);
    const dialog = await screen.findByRole("dialog", { name: "Preview changes for Claude Code" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply changes" }));

    await waitFor(() => expect(api.status.syncAll).toHaveBeenCalledWith(["claude"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows Done without Apply changes for up-to-date and conflict-only plans", async () => {
    api.status.planSync.mockResolvedValueOnce(makePlan([
      makeHarnessPlan({
        status: "up-to-date",
        changes: [{ name: "github (mcpx)", serverName: "github", action: "unchanged", drifted: false, fields: [] }],
        summary: { create: 0, update: 0, remove: 0, conflict: 0, unchanged: 1, documentChanges: 0 }
      })
    ]));

    renderWithProviders(<ClientsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview changes" }));
    const upToDateDialog = await screen.findByRole("dialog");
    expect(within(upToDateDialog).getByText("All previewed clients are up to date")).toBeInTheDocument();
    expect(within(upToDateDialog).queryByRole("button", { name: "Apply changes" })).not.toBeInTheDocument();
    fireEvent.click(within(upToDateDialog).getByRole("button", { name: "Done" }));

    api.status.planSync.mockResolvedValueOnce(makePlan([
      makeHarnessPlan({
        status: "conflict",
        changes: [
          {
            name: "github (mcpx)",
            serverName: "github",
            action: "conflict",
            conflictKind: "unmanaged-collision",
            drifted: false,
            reason: "An unmanaged entry already exists.",
            fields: []
          }
        ],
        summary: { create: 0, update: 0, remove: 0, conflict: 1, unchanged: 0, documentChanges: 0 }
      })
    ]));

    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    const conflictDialog = await screen.findByRole("dialog");
    expect(within(conflictDialog).getByText("Conflict · Unmanaged entry")).toBeInTheDocument();
    expect(within(conflictDialog).getByText("Resolve conflicts locally before syncing")).toBeInTheDocument();
    expect(within(conflictDialog).queryByRole("button", { name: "Apply changes" })).not.toBeInTheDocument();
    fireEvent.click(within(conflictDialog).getByRole("button", { name: "Done" }));
    expect(api.status.syncAll).not.toHaveBeenCalled();
  });

  it("prevents overlapping preview requests and recovers from preview and apply failures", async () => {
    const pending = Promise.withResolvers<SyncPlan>();
    api.status.planSync.mockReturnValueOnce(pending.promise);

    renderWithProviders(<ClientsView />);
    const previewButton = await screen.findByRole("button", { name: "Preview changes" });
    fireEvent.click(previewButton);
    expect(previewButton).toBeDisabled();

    // Overlapping request via row menu is ignored while first preview is in flight
    fireEvent.click(screen.getByRole("button", { name: "More actions for Claude Code" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Preview changes" }));
    expect(api.status.planSync).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.reject(new Error("Synthetic preview failure"));
    });
    expect(await screen.findByText("Couldn't preview sync changes")).toBeInTheDocument();
    expect(screen.getByText("Synthetic preview failure")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Retrying succeeds and surfaces an apply failure inline inside the dialog
    api.status.planSync.mockResolvedValueOnce(makePlan([
      makeHarnessPlan({
        changes: [{ name: "github (mcpx)", serverName: "github", action: "create", drifted: false, fields: [] }],
        summary: { create: 1, update: 0, remove: 0, conflict: 0, unchanged: 0, documentChanges: 0 }
      })
    ]));
    api.status.syncAll.mockRejectedValueOnce(new Error("Write permission denied"));

    fireEvent.click(screen.getByRole("button", { name: "Preview changes" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply changes" }));
    expect(await within(dialog).findByText("Couldn't apply changes")).toBeInTheDocument();
    expect(within(dialog).getByText("Write permission denied")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("renders omitted and origin-only diffs safely without displaying sentinel payloads", async () => {
    api.status.planSync.mockResolvedValueOnce(makePlan([
      makeHarnessPlan({
        status: "conflict",
        changes: [
          {
            name: "sentinel (mcpx)",
            serverName: "sentinel",
            action: "conflict",
            conflictKind: "local-edit",
            drifted: true,
            reason: "Managed entry \"sentinel (mcpx)\" was edited locally; sync will pause instead of overwriting it.",
            fields: [
              { path: "args", kind: "changed", redacted: true },
              { path: "env.FOO", kind: "removed", redacted: true },
              { path: "url", kind: "changed", after: "http://127.0.0.1:37373", redacted: true }
            ]
          }
        ],
        summary: { create: 0, update: 0, remove: 0, conflict: 1, unchanged: 0, documentChanges: 0 }
      })
    ]));

    const { container } = renderWithProviders(<ClientsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview changes" }));
    const dialog = await screen.findByRole("dialog");

    expect(within(dialog).getByText("value changed (omitted)")).toBeInTheDocument();
    expect(within(dialog).getByText("removed (value omitted)")).toBeInTheDocument();
    expect(within(dialog).getByText("(value omitted) -> http://127.0.0.1:37373")).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/\(unset\)/);
  });
});
