import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Dashboard } from "../../src/renderer/App";
import { Popover } from "../../src/renderer/popover/Popover";
import { useNavigation } from "../../src/renderer/shell/navigation";
import { Sidebar } from "../../src/renderer/shell/Sidebar";
import { ProjectsView } from "../../src/renderer/views/projects/ProjectsView";
import { ServersView } from "../../src/renderer/views/servers/ServersView";
import { installApi, renderWithProviders, server, statusReport, type TestApi } from "./helpers";

let api: TestApi;

function DashboardFixture() {
  const { route } = useNavigation();
  return (
    <>
      <Sidebar platform="darwin" />
      {route === "projects" && <ProjectsView />}
      {route === "servers" && <ServersView />}
    </>
  );
}

describe("Dashboard navigation", () => {
  beforeEach(() => {
    api = installApi((mock) => {
      mock.status.get.mockResolvedValue(statusReport({
        servers: [server("fixture-server", { enabled: false })],
        projects: { "/fixture/work": { name: "Fixture project", path: "/fixture/work" } }
      }));
    });
  });

  it.each([
    { action: /^fixture-server, .*Open details$/, heading: "fixture-server" },
    { action: /^Servers/, heading: "Servers" }
  ])("N1 keeps explicit navigation to $heading when startup settings arrive late", async ({ action, heading }) => {
    const startup = Promise.withResolvers<Awaited<ReturnType<TestApi["settings"]["get"]>>>();
    const defaults = await api.settings.get();
    api.settings.get.mockReturnValueOnce(startup.promise);
    renderWithProviders(<DashboardFixture />);

    fireEvent.click(await screen.findByRole("button", { name: action }));
    expect(screen.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await act(async () => startup.resolve({ ...defaults, activeTab: "projects" }));

    expect(screen.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    expect(screen.getByRole("button", { name: /^Servers/ })).toHaveAttribute("aria-current", "page");
  });

  it("N1 restores Projects at startup if no navigation has occurred", async () => {
    const defaults = await api.settings.get();
    api.settings.get.mockResolvedValue({ ...defaults, activeTab: "projects" });
    renderWithProviders(<DashboardFixture />);

    expect(await screen.findByRole("heading", { name: "Fixture project" })).toBeVisible();
    expect(api.settings.update).not.toHaveBeenCalled();
  });

  it("opens the second tray attention server's detail and returns to the list on a bare Servers route", async () => {
    const second = "fixture-two:auth:literal";
    const failure = { tools: 0, resources: 0, prompts: 0, total: 0, error: "Fixture error" };
    api.status.get.mockResolvedValue(statusReport({
      servers: [server("fixture-one"), server(second, { spec: { transport: "http", url: "https://fixture-two.example.com/mcp" } })]
    }));
    vi.mocked(window.mcpx.status.tokenCounts).mockResolvedValue({
      gatewayRunning: true,
      counts: { "fixture-one": failure, [second]: failure },
      totalGlobalTokens: 0,
      totalProjectTokens: {}
    });
    const defaults = await api.settings.get();
    const startup = Promise.withResolvers<typeof defaults>();
    api.settings.get.mockReturnValueOnce(startup.promise);

    let navigate: Parameters<typeof window.mcpx.app.onNavigate>[0];
    vi.mocked(window.mcpx.app.onNavigate).mockImplementation((callback) => {
      navigate = callback;
      return () => {};
    });
    vi.mocked(window.mcpx.app.openDashboard).mockImplementation(async (request) => {
      const destination = request?.serverName === undefined ? request?.route : request;
      if (destination) navigate(destination);
    });

    renderWithProviders(<><Popover /><Dashboard /></>);
    const attention = await screen.findByRole("region", { name: "Needs attention" });
    const details = within(attention).getAllByRole("button", { name: "Details" });
    expect(details).toHaveLength(2);
    expect(details[1]).toHaveAccessibleDescription(`${second} Error`);
    expect(screen.getByRole("heading", { level: 1, name: "Servers" })).toBeVisible();

    fireEvent.click(details[1]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(second);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await act(async () => startup.resolve({ ...defaults, activeTab: "projects" }));
    expect(screen.getByRole("heading", { level: 1, name: second })).toBeVisible();
    expect(screen.getByRole("button", { name: /^Servers/ })).toHaveAttribute("aria-current", "page");
    expect(api.settings.update).toHaveBeenCalledExactlyOnceWith({ activeTab: "servers" });

    await act(async () => window.mcpx.app.openDashboard({ route: "servers" }));
    expect(screen.getByRole("heading", { level: 1, name: "Servers" })).toBeVisible();
    expect(screen.getByRole("button", { name: /^fixture-two:auth:literal, .*Open details$/ })).toBeVisible();
    for (const action of [api.auth.request, api.auth.configure, api.auth.dismiss, api.auth.checkOAuthSupport, api.auth.startOAuth, api.auth.cancelOAuth, api.auth.reopenOAuth]) {
      expect(action).not.toHaveBeenCalled();
    }
    expect(api.management.snapshot).not.toHaveBeenCalled();
    expect(api.status.syncAll).not.toHaveBeenCalled();
  });

  it("N2 persists the Servers tab when Manage in Servers opens the selected detail", async () => {
    const defaults = await api.settings.get();
    let saved = { ...defaults, activeTab: "projects" };
    api.settings.get.mockImplementation(async () => saved);
    api.settings.update.mockImplementation(async (patch) => {
      saved = { ...saved, ...patch };
      return saved;
    });
    const first = renderWithProviders(<DashboardFixture />);
    fireEvent.click(await screen.findByRole("button", { name: "Manage in Servers: fixture-server" }));

    expect(await screen.findByRole("heading", { name: "fixture-server" })).toBeVisible();
    expect(api.projects.setServerEnabled).not.toHaveBeenCalled();
    expect(api.servers.setEnabled).not.toHaveBeenCalled();
    expect(api.settings.update).toHaveBeenCalledExactlyOnceWith({ activeTab: "servers" });

    fireEvent.click(screen.getByRole("button", { name: "Back to servers" }));
    expect(screen.getByRole("heading", { name: "Servers", exact: true })).toBeVisible();
    expect(api.settings.update).toHaveBeenCalledTimes(1);

    first.unmount();
    await act(async () => { renderWithProviders(<DashboardFixture />); });
    expect(screen.getByRole("heading", { name: "Servers", exact: true })).toBeVisible();
    expect(screen.getByRole("button", { name: /^fixture-server, .*Open details$/ })).toBeVisible();
  });
});
