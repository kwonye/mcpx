import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Dashboard } from "../../src/renderer/App";
import { STATUS_KEY, TOKENS_KEY } from "../../src/renderer/hooks/useServers";
import { invalidate } from "../../src/renderer/lib/query";
import { useNavigation } from "../../src/renderer/shell/navigation";
import { ServersView } from "../../src/renderer/views/servers/ServersView";
import { SignInHost } from "../../src/renderer/views/servers/SignInHost";
import { installApi, renderWithProviders, server, statusReport, type TestApi } from "./helpers";

let api: TestApi;

function renderServers() {
  return renderWithProviders(<><ServersView /><SignInHost /></>);
}

function OpenDetail() {
  const { openServer } = useNavigation();
  return <button onClick={() => openServer("github")}>Select github</button>;
}

describe("ServersView", () => {
  beforeEach(() => {
    api = installApi((mock) => {
      mock.status.get.mockResolvedValue(statusReport({
        servers: [
          server("github"),
          server("linear"),
          server("postgres", { spec: { transport: "stdio", command: "uvx", args: ["mcp-server-postgres"] }, transport: "stdio", target: "uvx mcp-server-postgres" }),
          server("slack", { enabled: false })
        ]
      }));
      mock.status.tokenCounts.mockResolvedValue({
        gatewayRunning: true,
        counts: { github: { tools: 4, resources: 0, prompts: 0, total: 3400 }, postgres: { tools: 0, resources: 0, prompts: 0, total: 0, error: "refused", errorCode: "unreachable" } },
        totalGlobalTokens: 3400,
        totalProjectTokens: {}
      });
      mock.auth.pending.mockResolvedValue([{ serverName: "linear", oauthSupport: "supported" }]);
    });
  });

  it("lists servers with one status vocabulary, attention first", async () => {
    renderServers();
    const list = await screen.findByRole("list", { name: "Servers" });
    await waitFor(() => expect(within(list).getByText("Needs sign-in")).toBeInTheDocument());
    const rows = within(list).getAllByRole("listitem").map((row) => row.textContent);
    expect(rows[0]).toContain("linear");
    expect(rows[1]).toContain("postgres");
    expect(within(list).getByText("Error")).toBeInTheDocument();
    expect(within(list).getByText("Connected")).toBeInTheDocument();
    expect(within(list).getByText("Off")).toBeInTheDocument();
    expect(within(list).getByText("3.4k tokens")).toBeInTheDocument();
  });

  it("filters by state and target, preserves the search on return, and clears empty results", async () => {
    renderServers();
    const search = await screen.findByRole("searchbox", { name: "Search servers" });
    fireEvent.click(await screen.findByRole("button", { name: "Needs attention 2" }));
    expect(within(screen.getByRole("list", { name: "Servers" })).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.change(search, { target: { value: " UVX " } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.getByRole("heading", { name: "postgres" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Back to servers" }));
    const restored = screen.getByRole("searchbox");
    expect(restored).toHaveValue(" UVX ");
    fireEvent.change(restored, { target: { value: "slack" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(restored).toHaveFocus();
    expect(restored).toHaveValue("");
    expect(within(screen.getByRole("list", { name: "Servers" })).getAllByRole("listitem")).toHaveLength(4);
    expect(api.status.get).toHaveBeenCalledTimes(1);
  });

  it("retains a filtered row and its error when a switch fails", async () => {
    api.servers.setEnabled.mockRejectedValue(new Error("Config is locked"));
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: "Off 1" }));
    fireEvent.click(screen.getByRole("switch", { name: "slack enabled" }));
    expect(await screen.findByText("Config is locked")).toBeVisible();
    expect(screen.getByRole("switch", { name: "slack enabled" })).not.toBeChecked();
  });

  it("doesn't request context counts when all servers are off", async () => {
    api.status.get.mockResolvedValue(statusReport({ servers: [server("slack", { enabled: false })] }));
    renderServers();
    await screen.findByRole("switch", { name: "slack enabled" });
    expect(api.status.tokenCounts).not.toHaveBeenCalled();
  });

  it("shows the shell content before slow context counts arrive", async () => {
    api.status.tokenCounts.mockReturnValue(new Promise(() => {}));
    renderServers();
    expect(await screen.findByRole("list", { name: "Servers" })).toBeInTheDocument();
    expect(screen.getAllByText("Checking").length).toBeGreaterThan(0);
  });

  it("toggles a server with its switch", async () => {
    renderServers();
    fireEvent.click(await screen.findByRole("switch", { name: "slack enabled" }));
    await waitFor(() => expect(api.servers.setEnabled).toHaveBeenCalledWith("slack", true));
  });

  it("shows a toggle failure next to the server", async () => {
    api.servers.setEnabled.mockRejectedValue(new Error("Config is locked"));
    renderServers();
    fireEvent.click(await screen.findByRole("switch", { name: "github enabled" }));
    expect(await screen.findByText("Config is locked")).toBeInTheDocument();
  });

  it("opens sign-in for a server that needs it", async () => {
    renderServers();
    await screen.findByText("Needs sign-in");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const dialog = await screen.findByRole("dialog", { name: "Sign in to linear" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign in with browser" }));
    await waitFor(() => expect(api.auth.startOAuth).toHaveBeenCalledWith("linear"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("Signed in to linear")).toBeInTheDocument();
  });

  it("filters servers by name while keeping order and global totals", async () => {
    renderServers();
    const search = await screen.findByRole("searchbox", { name: "Search servers" });
    const summary = await screen.findByText("1 of 4 connected · 3.4k context tokens");
    fireEvent.change(search, { target: { value: "  S " } });
    const rows = within(screen.getByRole("list", { name: "Servers" })).getAllByRole("listitem").map((row) => row.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("postgres");
    expect(rows[1]).toContain("slack");
    expect(summary).toBeVisible();
    expect(summary).toHaveTextContent("1 of 4 connected · 3.4k context tokens");
    expect(screen.getByText("2 matching servers")).toHaveAttribute("role", "status");
    expect(screen.queryByText("Add your first server")).not.toBeInTheDocument();
    expect(api.servers.setEnabled).not.toHaveBeenCalled();
    expect(api.servers.remove).not.toHaveBeenCalled();
  });

  it("keeps server actions attached to the matching row", async () => {
    renderServers();
    const search = await screen.findByRole("searchbox", { name: "Search servers" });
    fireEvent.change(search, { target: { value: "Slack" } });
    const list = screen.getByRole("list", { name: "Servers" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(within(list).getByRole("switch", { name: "slack enabled" }));
    await waitFor(() => expect(api.servers.setEnabled).toHaveBeenCalledWith("slack", true));
    fireEvent.click(within(list).getByRole("button", { name: /^slack, / }));
    expect(await screen.findByRole("heading", { name: "slack", level: 1 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to servers" }));
    expect(screen.getByRole("searchbox", { name: "Search servers" })).toHaveValue("Slack");
    expect(within(screen.getByRole("list", { name: "Servers" })).getAllByRole("listitem")).toHaveLength(1);
  });

  it("shows a distinct no-results state that clears the search", async () => {
    renderServers();
    fireEvent.change(await screen.findByRole("searchbox", { name: "Search servers" }), { target: { value: "nope" } });
    expect(screen.getByText("No matching servers")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Servers" })).not.toBeInTheDocument();
    expect(screen.queryByText("Add your first server")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    const search = screen.getByRole("searchbox", { name: "Search servers" });
    expect(search).toHaveValue("");
    expect(search).toHaveFocus();
    expect(within(screen.getByRole("list", { name: "Servers" })).getAllByRole("listitem")).toHaveLength(4);
  });

  it("explains the product in its empty state", async () => {
    api.status.get.mockResolvedValue(statusReport());
    renderServers();
    expect(await screen.findByText("Add your first server")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add server" })).toBeInTheDocument();
    expect(screen.queryByRole("searchbox", { name: "Search servers" })).not.toBeInTheDocument();
  });

  it("offers a retry when status cannot load", async () => {
    api.status.get.mockRejectedValueOnce(new Error("config is corrupt"));
    renderServers();
    expect(await screen.findByText("config is corrupt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Servers" })).toBeInTheDocument();
  });

  it.each(["populated", "empty"])("marks the %s cached inventory stale until a read-only retry succeeds", async (inventory) => {
    const populated = inventory === "populated";
    const report = statusReport({ servers: populated ? [server("github"), server("slack")] : [] });
    api.status.get.mockResolvedValue(report);
    renderServers();
    if (populated) {
      fireEvent.change(await screen.findByRole("searchbox", { name: "Search servers" }), { target: { value: "git" } });
    } else {
      expect(await screen.findByText("Add your first server")).toBeInTheDocument();
    }

    const diagnosticMarker = "inert-inventory-refresh-marker";
    api.status.get.mockRejectedValueOnce(populated ? new Error(diagnosticMarker) : diagnosticMarker);
    await act(async () => { await invalidate(STATUS_KEY); });

    const warning = screen.getByText("Couldn't refresh your servers").closest('[role="status"]')!;
    expect(warning).toHaveTextContent(populated ? "Showing the last loaded inventory." : "The last loaded inventory was empty.");
    expect(screen.queryByText(diagnosticMarker, { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByText("Add your first server")).not.toBeInTheDocument();
    if (populated) {
      expect(screen.getByRole("searchbox", { name: "Search servers" })).toHaveValue("git");
      const list = screen.getByRole("list", { name: "Servers" });
      expect(within(list).getAllByRole("listitem")).toHaveLength(1);
      expect(within(list).getByRole("button", { name: /^github, / })).toBeInTheDocument();
    } else {
      expect(screen.queryByRole("list", { name: "Servers" })).not.toBeInTheDocument();
    }

    let resolveRetry!: (value: ReturnType<typeof statusReport>) => void;
    api.status.get.mockReturnValueOnce(new Promise((resolve) => { resolveRetry = resolve; }));
    fireEvent.click(within(warning).getByRole("button", { name: "Try again" }));
    expect(warning).toBeInTheDocument();
    expect(screen.queryByText(diagnosticMarker, { exact: false })).not.toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(3);
    expect(api.status.syncAll).not.toHaveBeenCalled();
    expect(api.status.tokenCounts).toHaveBeenCalledTimes(populated ? 1 : 0);
    for (const action of [api.servers.add, api.servers.update, api.servers.remove, api.servers.setEnabled]) {
      expect(action).not.toHaveBeenCalled();
    }

    await act(async () => { resolveRetry(report); });
    expect(warning).not.toBeInTheDocument();
    expect(screen.queryByText(diagnosticMarker, { exact: false })).not.toBeInTheDocument();
    if (populated) {
      expect(screen.getByRole("searchbox", { name: "Search servers" })).toHaveValue("git");
      expect(screen.getByRole("button", { name: /^github, / })).toBeInTheDocument();
    } else {
      expect(screen.getByText("Add your first server")).toBeInTheDocument();
    }
  });

  it.each(["known", "missing"])("announces initial detail loading before resolving a %s server", async (result) => {
    let resolveStatus!: (value: ReturnType<typeof statusReport>) => void;
    api.status.get.mockReturnValue(new Promise((resolve) => { resolveStatus = resolve; }));
    renderWithProviders(<><OpenDetail /><ServersView /></>);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Select github" }));
    });

    const loading = screen.getByRole("status", { name: "Loading server details" });
    expect(screen.getByRole("button", { name: "Back to servers" })).toBeInTheDocument();
    expect(screen.queryByText("This server no longer exists")).not.toBeInTheDocument();

    await act(async () => {
      resolveStatus(statusReport({ servers: result === "known" ? [server("github")] : [] }));
    });
    expect(loading).not.toBeInTheDocument();
    if (result === "known") {
      expect(screen.getByRole("heading", { name: "github", level: 1 })).toBeInTheDocument();
    } else {
      expect(screen.getByText("This server no longer exists")).toBeInTheDocument();
    }
  });

  it("keeps the detail route and offers a retry when its status cannot load", async () => {
    api.status.get.mockRejectedValueOnce(new Error("Status unavailable"));
    renderWithProviders(<><OpenDetail /><ServersView /></>);
    fireEvent.click(screen.getByRole("button", { name: "Select github" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load your servers");
    expect(alert).toHaveTextContent("Status unavailable");
    expect(screen.getByRole("button", { name: "Back to servers" })).toBeInTheDocument();
    expect(screen.queryByText("This server no longer exists")).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "github", level: 1 })).toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(2);
  });

  it("SRV-03 marks cached details stale, retries the status read, and reports missing after successful absence", async () => {
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: /^github, / }));
    await screen.findByText("Connected");

    let rejectRefresh!: (error: Error) => void;
    api.status.get.mockReturnValueOnce(new Promise((_, reject) => { rejectRefresh = reject; }));
    act(() => { void invalidate(STATUS_KEY); });
    expect(screen.getByRole("heading", { name: "github", level: 1 })).toBeInTheDocument();
    const diagnosticMarker = "inert-detail-refresh-marker";
    await act(async () => { rejectRefresh(new Error(diagnosticMarker)); });

    const warning = screen.getByText("Showing the last loaded server details.").closest('[role="status"]')!;
    expect(warning).toHaveTextContent("Couldn't refresh this server");
    expect(screen.getByRole("heading", { name: "github", level: 1 })).toBeInTheDocument();
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.queryByText(diagnosticMarker, { exact: false })).not.toBeInTheDocument();

    let resolveRetry!: (value: ReturnType<typeof statusReport>) => void;
    api.status.get.mockReturnValueOnce(new Promise((resolve) => { resolveRetry = resolve; }));
    fireEvent.click(within(warning).getByRole("button", { name: "Try again" }));
    expect(warning).toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(3);
    expect(api.status.tokenCounts).toHaveBeenCalledTimes(1);
    expect(api.status.syncAll).not.toHaveBeenCalled();
    expect(api.servers.setEnabled).not.toHaveBeenCalled();

    await act(async () => { resolveRetry(statusReport({ servers: [server("github", { enabled: false })] })); });
    expect(warning).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "github", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "github enabled" })).not.toBeChecked();

    api.status.get.mockResolvedValueOnce(statusReport());
    await act(async () => { await invalidate(STATUS_KEY); });
    expect(screen.getByText("This server no longer exists")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Back to servers" })[0]);
    expect(screen.getByRole("heading", { name: "Servers", level: 1 })).toBeInTheDocument();
  });

  it.each([
    { args: ["two words"], displayed: ['"two words"'] },
    { args: ["two", "words"], displayed: ['"two"', '"words"'] },
    { args: [""], displayed: ['""'] },
    { args: ["line\nbreak", '"quoted"', "\\"], displayed: ['"line\\nbreak"', '"\\"quoted\\""', '"\\\\"'] },
    { args: [], displayed: [] }
  ])("SRV-05 shows argument boundaries for $args", async ({ args, displayed }) => {
    api.status.get.mockResolvedValue(statusReport({
      servers: [server("github", { spec: { transport: "stdio", command: "fixture", args, cwd: "/fixture" } })]
    }));
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: /^github, / }));
    const connection = within(screen.getByRole("region", { name: "Connection" }));
    expect(connection.getByText("Command").nextElementSibling).toHaveTextContent(/^fixture$/);
    const argumentDetails = within(connection.getByText("Arguments").nextElementSibling as HTMLElement);
    expect(argumentDetails.queryAllByRole("listitem").map((item) => item.textContent)).toEqual(displayed);
    if (args.length === 0) expect(argumentDetails.getByText("No arguments")).toBeInTheDocument();
    expect(connection.getByText("/fixture")).toBeInTheDocument();
    expect(connection.queryByRole("button")).not.toBeInTheDocument();
  });

  it.each([
    { transport: "http", label: "URL", otherLabel: "Command", target: "https://fixture.invalid/mcp" },
    { transport: "stdio", label: "Command", otherLabel: "URL", target: "fixture --summary" }
  ])("SRV-11 labels the summary-only $transport target as $label", async ({ transport, label, otherLabel, target }) => {
    api.status.get.mockResolvedValue(statusReport({
      servers: [server("github", { transport, target, spec: undefined })]
    }));
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: /^github, / }));
    const connection = within(screen.getByRole("region", { name: "Connection" }));
    expect(connection.getByText(label).nextElementSibling).toHaveTextContent(target);
    expect(connection.queryByText(otherLabel)).not.toBeInTheDocument();
    expect(connection.queryByText("Arguments")).not.toBeInTheDocument();
  });

  it.each([12, 980, 34_567, 0])("M27 shows the exact measured context cost of %s tokens", async (total) => {
    const tools = total === 0 ? 0 : 2;
    const resources = total === 0 ? 0 : 1;
    api.status.tokenCounts.mockResolvedValue({
      gatewayRunning: true,
      counts: { github: { total, tools, resources, prompts: 0 } },
      totalGlobalTokens: total,
      totalProjectTokens: {}
    });
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: /^github, / }));
    const connection = within(screen.getByRole("region", { name: "Connection" }));
    const breakdown = total === 0 ? "0 tools, 0 resources, 0 prompts" : "2 tools, 1 resource, 0 prompts";
    expect(await connection.findByText(`${total.toLocaleString()} tokens · ${breakdown}`)).toBeInTheDocument();
  });

  it.each([
    { measurement: "missing", counts: {}, explanation: "Shown once the gateway has connected." },
    { measurement: "invalid", counts: { github: { total: Infinity, tools: 0, resources: 0, prompts: 0 } }, explanation: "Shown once the gateway has connected." },
    { measurement: "failed", counts: { github: { total: 0, tools: 0, resources: 0, prompts: 0, error: "fixture error" } }, explanation: "Available once the server connects." },
    { measurement: "partial", counts: { github: { total: 12, tools: 2, resources: 0, prompts: 0, error: "fixture error" } }, explanation: "Available once the server connects." }
  ])("M27 explains a $measurement context cost", async ({ counts, explanation }) => {
    api.status.tokenCounts.mockResolvedValue({ gatewayRunning: true, counts, totalGlobalTokens: 0, totalProjectTokens: {} });
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: /^github, / }));
    const connection = within(screen.getByRole("region", { name: "Connection" }));
    expect(await connection.findByText(explanation)).toBeInTheDocument();
    expect(connection.queryByText(/tokens ·/)).not.toBeInTheDocument();
  });

  it("M27 marks a cached context cost last loaded until the token query recovers", async () => {
    api.status.tokenCounts.mockResolvedValue({
      gatewayRunning: true,
      counts: { github: { total: 980, tools: 2, resources: 1, prompts: 0 } },
      totalGlobalTokens: 980,
      totalProjectTokens: {}
    });
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: /^github, / }));
    const connection = within(screen.getByRole("region", { name: "Connection" }));
    const original = "980 tokens · 2 tools, 1 resource, 0 prompts";
    const lastLoaded = `${original} · Last loaded`;
    expect(await connection.findByText(original)).toBeInTheDocument();

    const diagnostic = "fixture-token-refresh-marker";
    api.status.tokenCounts.mockRejectedValueOnce(new Error(diagnostic));
    await act(async () => { await invalidate(TOKENS_KEY); });
    expect(connection.getByText(lastLoaded)).toBeInTheDocument();
    expect(connection.queryByText(original)).not.toBeInTheDocument();
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(screen.queryByText(diagnostic, { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();

    api.status.tokenCounts.mockResolvedValueOnce({
      gatewayRunning: true,
      counts: { github: { total: 0, tools: 0, resources: 0, prompts: 0 } },
      totalGlobalTokens: 0,
      totalProjectTokens: {}
    });
    await act(async () => { await invalidate(TOKENS_KEY); });
    expect(connection.getByText("0 tokens · 0 tools, 0 resources, 0 prompts")).toBeInTheDocument();
    expect(connection.queryByText(/980|Last loaded/)).not.toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(1);
    expect(api.status.tokenCounts).toHaveBeenCalledTimes(3);
  });

  it("M27 shows context cost unavailable when the initial token query fails", async () => {
    const diagnostic = "fixture-initial-token-marker";
    api.status.tokenCounts.mockRejectedValueOnce(new Error(diagnostic));
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: /^github, / }));
    const connection = within(screen.getByRole("region", { name: "Connection" }));
    expect(await connection.findByText("Context cost unavailable.")).toBeInTheDocument();
    expect(connection.queryByText(/tokens ·|Last loaded/)).not.toBeInTheDocument();
    expect(screen.queryByText(diagnostic, { exact: false })).not.toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(1);
    expect(api.status.tokenCounts).toHaveBeenCalledTimes(1);
  });

  const failedMapping = {
    clientId: "vscode@fixture-client-marker",
    managed: true,
    status: "ERROR",
    message: "fixture-message-marker",
    configPath: "/fixture-path-marker"
  };

  it.each([false, true])("M26 counts unique managed failures with a successful mapping present: %s", async (synced) => {
    const clients = [
      failedMapping,
      { ...failedMapping, message: "another-fixture-marker" },
      { clientId: "cursor", managed: false, status: "ERROR" },
      { clientId: "codex", managed: true, status: "SKIPPED" },
      { clientId: "kiro", managed: true, status: "UNSUPPORTED_HTTP" },
      ...(synced ? [
        { clientId: "claude", managed: true, status: "SYNCED" },
        { ...failedMapping, clientId: "cursor@fixture-second-client-marker" }
      ] : [])
    ];
    api.status.get.mockResolvedValue(statusReport({ servers: [server("github", { clients })] }));
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: /^github, / }));
    const section = screen.getByRole("region", { name: "Used by" });
    const usedBy = within(section);
    expect(usedBy.getByText(synced ? "2 apps failed to sync." : "1 app failed to sync.")).toBeInTheDocument();
    expect(usedBy.queryByText(/No apps yet/)).not.toBeInTheDocument();
    if (synced) {
      expect(usedBy.getByText("Claude Code")).toBeInTheDocument();
      expect(usedBy.queryByRole("button", { name: "Open Clients" })).not.toBeInTheDocument();
    } else {
      expect(usedBy.getByRole("button", { name: "Open Clients" })).toBeInTheDocument();
    }
    expect(section).not.toHaveTextContent(/fixture-.*-marker/);
    expect(api.status.syncAll).not.toHaveBeenCalled();
  });

  it.each([true, false])("SRV-06 offers Clients navigation in the empty Used by section when enabled is %s", async (enabled) => {
    api.status.get.mockResolvedValue(statusReport({ servers: [server("github", { enabled, clients: [] })] }));
    renderWithProviders(<Dashboard />);
    fireEvent.click(await screen.findByRole("button", { name: /^github, / }));
    const usedBy = within(screen.getByRole("region", { name: "Used by" }));
    expect(usedBy.queryByText(/failed to sync/)).not.toBeInTheDocument();
    if (enabled) {
      fireEvent.click(usedBy.getByRole("button", { name: "Open Clients" }));
      expect(await screen.findByRole("heading", { name: "Clients", level: 1 })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "github", level: 1 })).not.toBeInTheDocument();
      expect(api.status.syncAll).not.toHaveBeenCalled();
    } else {
      expect(usedBy.getByText("Turn the server on to make it available to your apps.")).toBeInTheDocument();
      expect(usedBy.queryByRole("button", { name: "Open Clients" })).not.toBeInTheDocument();
    }
  });

  it("labels project-scoped apps and keeps stable chips across alias changes and duplicate-label reordering", async () => {
    const path = "/Users/test/src/alpha-web";
    const clients = [
      { clientId: "claude", managed: true, status: "SYNCED" },
      { clientId: `claude@${path}`, managed: true, status: "SYNCED" },
      { clientId: "cursor@/Users/test/one/shared", managed: true, status: "SYNCED" },
      { clientId: "cursor@/Users/test/two/shared", managed: true, status: "SYNCED" },
      { clientId: `codex@${path}`, managed: false, status: "SYNCED" },
      { clientId: `vscode@${path}`, managed: true, status: "ERROR" }
    ];
    const report = (name: string, mappings = clients) => statusReport({
      servers: [server("github", { clients: mappings })],
      projects: { [path]: { name, path } }
    });
    api.status.get.mockResolvedValue(report("Alpha Site"));
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: /^github, / }));
    const usedBy = within(screen.getByRole("region", { name: "Used by" }));
    expect(usedBy.queryByRole("button", { name: "Open Clients" })).not.toBeInTheDocument();
    expect(usedBy.getByText("Claude Code")).toBeInTheDocument();
    const originalAliasChip = usedBy.getByText("Claude Code · Alpha Site");
    const [firstFolderChip, secondFolderChip] = usedBy.getAllByText("Cursor · shared");
    expect(firstFolderChip).toBeInTheDocument();
    expect(secondFolderChip).toBeInTheDocument();
    expect(usedBy.queryByText(/Users|Codex|VS Code/)).not.toBeInTheDocument();

    api.status.get.mockResolvedValue(report("Renamed Site", [...clients].reverse()));
    await act(async () => { await invalidate(STATUS_KEY); });

    expect(usedBy.getByText("Claude Code · Renamed Site")).toBe(originalAliasChip);
    const [firstAfter, secondAfter] = usedBy.getAllByText("Cursor · shared");
    expect(firstAfter).toBe(secondFolderChip);
    expect(secondAfter).toBe(firstFolderChip);
    expect(api.status.get).toHaveBeenCalledTimes(2);
    expect(api.status.syncAll).not.toHaveBeenCalled();
  });

  it("opens the detail page and removes a server after confirmation", async () => {
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: /^github, / }));
    expect(await screen.findByRole("heading", { name: "github", level: 1 })).toBeInTheDocument();
    expect(screen.getByText("Claude Code")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    const confirm = screen.getByRole("alertdialog", { name: "Remove github?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(api.servers.remove).toHaveBeenCalledWith("github"));
    expect(await screen.findByText("Removed github")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Servers", level: 1 })).toBeInTheDocument();
  });

  it.each([
    { kind: "header", region: "Headers", key: "X-Fixture", spec: { transport: "http", url: "https://fixture.invalid/mcp" } },
    { kind: "env", region: "Environment variables", key: "FIXTURE", spec: { transport: "stdio", command: "fixture" } }
  ])("shows $kind binding keys and storage types without exposing values", async ({ region, kind, key, spec }) => {
    const sentinel = "fake-literal-binding-sentinel";
    api.status.get.mockResolvedValue(statusReport({
      servers: [server("github", { spec, authBindings: [
        { kind, key, value: sentinel },
        { kind, key: "FIXTURE_SECRET", value: "secret://fake-binding-reference" },
        ...(kind === "header" ? [{ kind, key: "Authorization", value: "oauth://fake-binding-reference" }] : [])
      ] })]
    }));
    const { container } = renderServers();
    fireEvent.click(await screen.findByRole("button", { name: /^github, / }));
    const bindings = within(screen.getByRole("region", { name: region }));
    expect(container.innerHTML).not.toContain(sentinel);
    expect(container.innerHTML).not.toContain("fake-binding-reference");
    expect(bindings.getByText(key)).toBeInTheDocument();
    expect(bindings.getByText("Plain text")).toBeInTheDocument();
    expect(bindings.getByText("Secret")).toBeInTheDocument();
    if (kind === "header") expect(bindings.getByText("Browser sign-in")).toBeInTheDocument();
  });
});

describe("Add server flow", () => {
  beforeEach(() => {
    api = installApi((mock) => mock.status.get.mockResolvedValue(statusReport({ servers: [server("github")] })));
  });

  async function openAdd() {
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: "Add server" }));
    return screen.findByRole("dialog", { name: "Add a server" });
  }

  it("parses pasted input, pre-fills details and adds the server", async () => {
    api.servers.parseInput.mockResolvedValue({ kind: "client-command", name: "notion", spec: { transport: "stdio", command: "npx", args: ["-y", "notion-mcp"], env: { NOTION_TOKEN: "abc", REGION: "eu" } } });
    const dialog = await openAdd();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "URL or command" }), { target: { value: "claude mcp add notion -- npx -y notion-mcp" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    const details = await screen.findByRole("dialog", { name: "Check the details" });
    expect(within(details).getByRole("textbox", { name: "Name" })).toHaveValue("notion");
    expect(within(details).getByRole("textbox", { name: "Command" })).toHaveValue("npx");
    expect(within(details).getByRole("button", { name: "Store NOTION_TOKEN as a secret" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(details).getByRole("button", { name: "Add server" }));
    await waitFor(() => expect(api.servers.add).toHaveBeenCalled());
    const request = api.servers.add.mock.calls[0][0];
    expect(request.name).toBe("notion");
    expect(request.spec.env).toEqual({ NOTION_TOKEN: "secret://auth_notion_env_notion_token", REGION: "eu" });
    expect(request.secrets).toEqual({ auth_notion_env_notion_token: "abc" });
    const done = await screen.findByRole("dialog", { name: "notion was saved" });
    expect(within(done).getByText("No apps were updated.")).toBeInTheDocument();
  });

  it("shows parse errors inline", async () => {
    api.servers.parseInput.mockRejectedValue(new Error("Couldn't read that command: missing name"));
    const dialog = await openAdd();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "URL or command" }), { target: { value: "claude mcp add" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    expect(await within(dialog).findByText("Couldn't read that command: missing name")).toBeInTheDocument();
  });

  it("validates the name before adding", async () => {
    api.servers.parseInput.mockResolvedValue({ kind: "url", name: "github", spec: { transport: "http", url: "https://x.dev/mcp" } });
    const dialog = await openAdd();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "URL or command" }), { target: { value: "https://x.dev/mcp" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    const details = await screen.findByRole("dialog", { name: "Check the details" });
    const name = within(details).getByRole("textbox", { name: "Name" });
    expect(name).toHaveValue("github-2");
    fireEvent.change(name, { target: { value: "github" } });
    fireEvent.click(within(details).getByRole("button", { name: "Add server" }));
    expect(await within(details).findByText('A server named "github" already exists.')).toBeInTheDocument();
    expect(api.servers.add).not.toHaveBeenCalled();
  });

  it("moves to sign-in when the server asks for it, with a token fallback", async () => {
    api.servers.add.mockResolvedValue({ added: "linear", sync: { results: [] }, authRequired: true, oauthSupport: "unsupported" });
    const dialog = await openAdd();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "URL or command" }), { target: { value: "https://mcp.linear.app/mcp" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Check the details" })).getByRole("button", { name: "Add server" }));
    const signIn = await screen.findByRole("dialog", { name: "Sign in to linear" });
    fireEvent.change(within(signIn).getByLabelText("Token or API key"), { target: { value: "lin_123" } });
    fireEvent.click(within(signIn).getByRole("button", { name: "Save token" }));
    await waitFor(() => expect(api.auth.configure).toHaveBeenCalledWith({ serverName: "linear", headerName: "Authorization", authValue: "lin_123" }));
    const done = await screen.findByRole("dialog", { name: "linear was saved" });
    expect(within(done).getByText("No apps were updated. You're signed in.")).toBeInTheDocument();
  });

  it("opens from a popover intent", async () => {
    let navigate: ((route: string) => void) | undefined;
    api.app.onNavigate.mockImplementation((callback: (route: string) => void) => {
      navigate = callback;
      return () => {};
    });
    renderServers();
    await screen.findByRole("list", { name: "Servers" });
    navigate?.("servers:add");
    expect(await screen.findByRole("dialog", { name: "Add a server" })).toBeInTheDocument();
  });
});

describe("Edit server", () => {
  it("keeps blank secrets and can switch a row to plain text", async () => {
    api = installApi((mock) => mock.status.get.mockResolvedValue(statusReport({
      servers: [server("db", {
        transport: "stdio",
        target: "uvx db",
        spec: { transport: "stdio", command: "uvx", args: ["db"], env: { DB_URL: "secret://auth_db_env_db_url", MODE: "secret://auth_db_env_mode" } },
        authBindings: [{ kind: "env", key: "DB_URL", value: "secret://auth_db_env_db_url" }, { kind: "env", key: "MODE", value: "secret://auth_db_env_mode" }]
      })]
    })));
    renderServers();
    fireEvent.click(await screen.findByRole("button", { name: /^db, / }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Edit" }))[0]);
    const dialog = await screen.findByRole("dialog", { name: "Edit db" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Store MODE as a secret" }));
    fireEvent.change(within(dialog).getByLabelText("Value for MODE"), { target: { value: "readonly" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.servers.update).toHaveBeenCalled());
    const [name, spec, secrets] = api.servers.update.mock.calls[0];
    expect(name).toBe("db");
    expect(spec.env).toEqual({ DB_URL: "secret://auth_db_env_db_url", MODE: "readonly" });
    expect(secrets).toEqual({});
  });
});
