import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { STATUS_KEY } from "../../src/renderer/hooks/useServers";
import { invalidate } from "../../src/renderer/lib/query";
import { Dashboard } from "../../src/renderer/App";
import { NavigationProvider, useNavigation } from "../../src/renderer/shell/navigation";
import { ProjectsView } from "../../src/renderer/views/projects/ProjectsView";
import { installApi, renderWithProviders, server, statusReport, type TestApi } from "./helpers";

let api: TestApi;

describe("ProjectsView", () => {
  beforeEach(() => {
    api = installApi((mock) => {
      mock.status.get.mockResolvedValue(statusReport({
        servers: [server("github"), server("postgres"), server("slack", { enabled: false })],
        projects: { "/Users/ana/src/web": { name: "web", path: "/Users/ana/src/web", disabledServers: ["postgres"] } }
      }));
      mock.plugins.list.mockResolvedValue([
        { id: "ctx", name: "context7", version: "1", enabled: true, projectOverrides: { "/Users/ana/src/web": { enabled: false } }, components: {}, discovered: { skills: [], commands: [], agents: [], hooks: [], mcpServers: [] } }
      ]);
    });
  });

  it("waits for add-ons before claiming defaults and retries the add-on read only", async () => {
    const path = "/fixture/web";
    api.status.get.mockResolvedValue(statusReport({ projects: { [path]: { name: "web", path, disabledServers: [] } } }));
    const plugin = {
      id: "fixture", name: "Fixture Plugin", version: "1", enabled: true,
      projectOverrides: { [path]: { enabled: false } }, components: {},
      discovered: { skills: [], commands: [], agents: [], hooks: [], mcpServers: [] }
    };
    const initial = Promise.withResolvers<(typeof plugin)[]>();
    const retry = Promise.withResolvers<(typeof plugin)[]>();
    api.plugins.list.mockReturnValueOnce(initial.promise).mockReturnValueOnce(retry.promise);
    renderWithProviders(<ProjectsView />);

    await screen.findByRole("status", { name: "Loading add-ons" });
    const emptyClaims = /Using your defaults|No plugins installed\./;
    expect.soft(screen.queryAllByText(emptyClaims)).toEqual([]);
    expect.soft(screen.queryByText("Loading project overrides…")).toBeInTheDocument();

    await act(async () => { initial.reject(new Error("Synthetic add-on read failure")); });
    expect.soft(screen.queryAllByText(emptyClaims)).toEqual([]);
    expect(screen.getByText("Project overrides unavailable")).toBeInTheDocument();
    const notice = screen.getByText("Couldn't load add-ons").closest('[role="status"]') as HTMLElement;
    const button = within(notice).getByRole("button", { name: "Retry" });
    button.focus();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(within(notice).getByRole("button", { name: "Retrying…" })).toBeDisabled();
    expect(screen.queryByText(emptyClaims)).not.toBeInTheDocument();

    await act(async () => { retry.resolve([plugin]); });
    expect(screen.getByText("1 override")).toBeInTheDocument();
    const addOns = screen.getByRole("list", { name: "Add-ons in web" });
    expect(within(addOns).getByText("Custom here")).toBeInTheDocument();
    expect(within(addOns).getByRole("switch", { name: "Fixture Plugin in web" })).not.toBeChecked();
    expect(notice).not.toBeInTheDocument();
    expect(api.plugins.list).toHaveBeenCalledTimes(2);
    expect(api.status.get).toHaveBeenCalledTimes(1);
    expect(api.plugins.setProjectOverride).not.toHaveBeenCalled();
    expect(api.plugins.resetProjectOverride).not.toHaveBeenCalled();
    for (const write of Object.values(api.projects)) expect(write).not.toHaveBeenCalled();
    expect(api.status.syncAll).not.toHaveBeenCalled();
  });

  it("distinguishes loading, load failure and a successful empty retry", async () => {
    const empty = statusReport({ daemon: { running: false } });
    const initial = Promise.withResolvers<ReturnType<typeof statusReport>>();
    const retry = Promise.withResolvers<ReturnType<typeof statusReport>>();
    api.status.get.mockReturnValueOnce(initial.promise).mockReturnValueOnce(retry.promise);
    renderWithProviders(<ProjectsView />);

    expect(screen.getByRole("status", { name: "Loading projects" })).toBeInTheDocument();
    expect(screen.queryByRole("searchbox", { name: "Search projects" })).not.toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
    const privateDetails = "Unable to read /Users/test/private/config.json";
    await act(async () => { initial.reject(new Error(privateDetails)); });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load projects");
    expect(alert).not.toHaveTextContent(privateDetails);
    expect(screen.queryByRole("searchbox", { name: "Search projects" })).not.toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();

    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(within(alert).getByRole("button", { name: "Retrying…" })).toBeDisabled();
    expect(screen.queryByRole("status", { name: "Loading projects" })).not.toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(2);
    expect(api.status.tokenCounts).not.toHaveBeenCalled();

    await act(async () => { retry.resolve(empty); });
    expect(await screen.findByText("No projects yet")).toBeInTheDocument();
    expect(screen.queryByRole("searchbox", { name: "Search projects" })).not.toBeInTheDocument();
    expect(screen.queryByText("No matching projects")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(api.projects.add).not.toHaveBeenCalled();
    expect(api.projects.remove).not.toHaveBeenCalled();
  });

  it("keeps the last loaded project visible when refresh fails", async () => {
    renderWithProviders(<ProjectsView />);
    expect(await screen.findByRole("heading", { name: "web" })).toBeInTheDocument();

    api.status.get.mockRejectedValueOnce(new Error("Internal diagnostic"));
    await act(async () => { await invalidate(STATUS_KEY); });

    const warning = await screen.findByText("Couldn't refresh projects");
    expect(warning.closest('[role="status"]')).toHaveTextContent("Showing the last loaded projects.");
    expect(warning.closest('[role="status"]')).not.toHaveTextContent("Internal diagnostic");
    expect(screen.getByRole("list", { name: "Projects" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "web" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(warning).not.toBeInTheDocument());
    expect(api.status.get).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("heading", { name: "web" })).toBeInTheDocument();
  });

  it.each([false, true])("retires a vanished Remove target after a complete read (empty: %s)", async (empty) => {
    renderWithProviders(<ProjectsView />);
    const remove = await screen.findByRole("button", { name: "Remove" });
    remove.focus();
    fireEvent.click(remove);
    const dialog = screen.getByRole("alertdialog", { name: "Remove web?" });
    const confirm = within(dialog).getByRole("button", { name: "Remove" });
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();

    const refresh = Promise.withResolvers<ReturnType<typeof statusReport>>();
    api.status.get.mockReturnValueOnce(refresh.promise);
    let refreshing!: Promise<unknown>;
    act(() => { refreshing = invalidate(STATUS_KEY); });
    expect(dialog).toBeVisible();
    await act(async () => {
      refresh.reject(new Error("Fixture refresh failure"));
      await refreshing;
    });
    expect(dialog).toBeVisible();

    api.status.get.mockResolvedValueOnce(statusReport({ projects: undefined }));
    await act(async () => { await invalidate(STATUS_KEY); });
    expect(dialog).toBeVisible();
    confirm.focus();

    const other = { name: "api", path: "/fixture/api" };
    api.status.get.mockResolvedValueOnce(statusReport({
      projects: empty ? {} : { [other.path]: other },
      fetchError: "Fixture token count failure"
    }));
    await act(async () => { await invalidate(STATUS_KEY); });
    const fallback = empty
      ? screen.getAllByRole("button", { name: "Add project" })[0]
      : screen.getByRole("searchbox", { name: "Search projects" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    fireEvent.click(confirm, { detail: 0 });
    expect(dialog).not.toBeInTheDocument();
    expect(fallback).toHaveFocus();
    expect(api.projects.remove).not.toHaveBeenCalled();

    const restored = { name: "web", path: "/Users/ana/src/web" };
    api.status.get.mockResolvedValueOnce(statusReport({ projects: { [restored.path]: restored } }));
    await act(async () => { await invalidate(STATUS_KEY); });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(api.projects.remove).not.toHaveBeenCalled();
  });

  it("still removes an explicitly confirmed project after a failed refresh", async () => {
    renderWithProviders(<ProjectsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    const dialog = screen.getByRole("alertdialog", { name: "Remove web?" });
    api.status.get.mockRejectedValueOnce(new Error("Fixture refresh failure"));
    await act(async () => { await invalidate(STATUS_KEY); });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(api.projects.remove).toHaveBeenCalledExactlyOnceWith("/Users/ana/src/web");
  });

  it("focuses the detail heading only from explicit keyboard activation of a project row", async () => {
    const projects = Object.fromEntries(Array.from({ length: 30 }, (_, index) => {
      const name = `project-${String(index).padStart(2, "0")}`;
      const path = `/fixture/${name}`;
      return [path, { name, path }];
    }));
    api.status.get.mockResolvedValue(statusReport({ projects }));
    renderWithProviders(<ProjectsView />);

    const second = await screen.findByRole("button", { name: /^project-01,/ });
    second.focus();
    fireEvent.keyDown(second, { key: "Enter" });
    // jsdom does not synthesize the native button click from Enter.
    fireEvent.click(second, { detail: 0 });
    const heading = screen.getByRole("heading", { name: "project-01" });
    expect(heading).toHaveFocus();
    expect(heading).toHaveAttribute("tabindex", "-1");
    const remove = screen.getByRole("button", { name: "Remove" });
    expect(heading.parentElement?.nextElementSibling).toBe(remove);

    second.focus();
    fireEvent.click(second, { detail: 0 });
    expect(heading).toHaveFocus();

    const third = screen.getByRole("button", { name: /^project-02,/ });
    third.focus();
    fireEvent.click(third, { detail: 1 });
    expect(screen.getByRole("heading", { name: "project-02" })).toBeVisible();
    expect(third).toHaveFocus();

    const search = screen.getByRole("searchbox");
    search.focus();
    fireEvent.change(search, { target: { value: "project-0" } });
    expect(search).toHaveFocus();
    const remaining = { ...projects };
    delete remaining["/fixture/project-02"];
    api.status.get.mockResolvedValueOnce(statusReport({ projects: remaining }));
    await act(async () => { await invalidate(STATUS_KEY); });
    expect(screen.getByRole("heading", { name: "project-00" })).toBeVisible();
    expect(search).toHaveFocus();
    for (const write of Object.values(api.projects)) expect(write).not.toHaveBeenCalled();
  });

  it("can add another project even when one is already selected", async () => {
    renderWithProviders(<ProjectsView />);
    expect(await screen.findByRole("heading", { name: "web" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add project" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a project" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Choose…" }));
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveValue("api"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add project" }));
    await waitFor(() => expect(api.projects.add).toHaveBeenCalledWith("/Users/ana/src/api", "api"));
  });

  it("rejects a folder that is already a project", async () => {
    api.app.selectDirectory.mockResolvedValue("/Users/ana/src/web");
    renderWithProviders(<ProjectsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Add project" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a project" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Choose…" }));
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveValue("web"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add project" }));
    expect(await within(dialog).findByText("This folder is already a project.")).toBeInTheDocument();
    expect(api.projects.add).not.toHaveBeenCalled();
  });

  it("explains overrides in plain language and toggles servers per project", async () => {
    renderWithProviders(<ProjectsView />);
    const servers = await screen.findByRole("list", { name: "Servers in web" });
    expect(within(servers).getByText("Off in this project")).toBeInTheDocument();
    expect(within(servers).getByText(/Off everywhere/)).toBeInTheDocument();
    fireEvent.click(within(servers).getByRole("switch", { name: "postgres in web" }));
    await waitFor(() => expect(api.projects.setServerEnabled).toHaveBeenCalledWith("/Users/ana/src/web", "postgres", true));
  });

  it("marks only the saving server busy and serializes other switches through the status refresh", async () => {
    const save = Promise.withResolvers<object>();
    const refresh = Promise.withResolvers<ReturnType<typeof statusReport>>();
    api.projects.setServerEnabled.mockReturnValueOnce(save.promise);
    renderWithProviders(<ProjectsView />);
    const owner = await screen.findByRole("switch", { name: "github in web" });
    const other = screen.getByRole("switch", { name: "postgres in web" });
    api.status.get.mockReturnValueOnce(refresh.promise);
    owner.focus();
    fireEvent.click(owner);
    expect(owner).toHaveFocus();
    expect(owner).toHaveAttribute("aria-busy", "true");
    expect(other).not.toHaveAttribute("aria-busy");
    expect(other).toBeDisabled();
    fireEvent.click(other);
    fireEvent.click(owner);
    expect(api.projects.setServerEnabled).toHaveBeenCalledExactlyOnceWith("/Users/ana/src/web", "github", false);

    await act(async () => { save.resolve({}); });
    expect(api.status.get).toHaveBeenCalledTimes(2);
    expect(owner).toHaveAttribute("aria-busy", "true");
    expect(other).toBeDisabled();
    await act(async () => {
      refresh.resolve(statusReport({
        servers: [server("github"), server("postgres")],
        projects: { "/Users/ana/src/web": { name: "web", path: "/Users/ana/src/web", disabledServers: ["github", "postgres"] } }
      }));
    });
    expect(owner).not.toHaveAttribute("aria-busy");
    expect(owner).not.toBeChecked();
    expect(other).toBeEnabled();
    expect(api.projects.setServerEnabled).toHaveBeenCalledTimes(1);
  });

  it("shows a globally off server as status with a Servers hand-off instead of a project switch", async () => {
    api.status.get.mockResolvedValue(statusReport({
      servers: [server("github"), server("legacy-off", { enabled: false }), server("global-only", { enabled: false })],
      projects: { "/Users/ana/src/web": { name: "web", path: "/Users/ana/src/web", disabledServers: ["legacy-off"] } }
    }));
    function NavProbe() {
      const { route, serverName } = useNavigation();
      return <output aria-label="nav">{`${route}:${serverName ?? ""}`}</output>;
    }
    renderWithProviders(<><ProjectsView /><NavProbe /></>);
    const servers = await screen.findByRole("list", { name: "Servers in web" });

    const retained = within(servers).getByText("legacy-off").closest("li")!;
    const inherited = within(servers).getByText("global-only").closest("li")!;
    expect(within(retained).queryByRole("switch")).not.toBeInTheDocument();
    expect(within(inherited).queryByRole("switch")).not.toBeInTheDocument();
    expect(within(servers).queryByText(/turns it on for all folders/)).not.toBeInTheDocument();
    expect(within(retained).getByText("Off everywhere. Also set to off in this project.")).toBeInTheDocument();
    expect(within(inherited).getByText("Off everywhere. Turn it on in Servers.")).toBeInTheDocument();
    expect(within(inherited).getByRole("button", { name: "Manage in Servers: global-only" })).toBeInTheDocument();
    expect(within(servers).getByRole("switch", { name: "github in web" })).toBeChecked();

    const manage = within(retained).getByRole("button", { name: "Manage in Servers: legacy-off" });
    manage.focus();
    expect(manage).toHaveFocus();
    fireEvent.click(manage);

    expect(screen.getByLabelText("nav")).toHaveTextContent("servers:legacy-off");
    expect(api.projects.setServerEnabled).not.toHaveBeenCalled();
    expect(api.servers.setEnabled).not.toHaveBeenCalled();
    expect(api.servers.update).not.toHaveBeenCalled();
    expect(api.settings.update).not.toHaveBeenCalled();
    expect(api.status.syncAll).not.toHaveBeenCalled();
    expect(api.plugins.setProjectOverride).not.toHaveBeenCalled();
    expect(api.plugins.resetProjectOverride).not.toHaveBeenCalled();
  });

  it("opens Installed from a visible globally disabled add-on without writing settings or config", async () => {
    const restore = Promise.withResolvers<Awaited<ReturnType<TestApi["settings"]["get"]>>>();
    api.settings.get.mockReturnValueOnce(restore.promise);
    const components = {};
    const discovered = { skills: [], commands: [], agents: [], hooks: [], mcpServers: [] };
    api.plugins.list.mockResolvedValue([
      { id: "off", name: "Disabled fixture", version: "1", enabled: false, components, discovered },
      { id: "on", name: "Enabled fixture", version: "1", enabled: true, components, discovered }
    ]);
    renderWithProviders(<NavigationProvider initialRoute="projects"><Dashboard /></NavigationProvider>, { navigation: false });

    const addOns = await screen.findByRole("list", { name: "Add-ons in web" });
    const actionName = "Open Add-ons: Disabled fixture";
    expect(within(addOns).queryByRole("button", { name: "Open Add-ons: Enabled fixture" })).not.toBeInTheDocument();
    expect(within(addOns).getByRole("switch", { name: "Enabled fixture in web" })).toBeEnabled();
    expect(within(addOns).getByRole("switch", { name: "Disabled fixture in web" })).toBeDisabled();

    const search = screen.getByRole("searchbox", { name: "Search projects" });
    search.focus();
    fireEvent.change(search, { target: { value: "hidden" } });
    expect(within(addOns).queryByRole("button", { name: actionName })).not.toBeInTheDocument();
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: "web" } });
    expect(search).toHaveFocus();

    const open = within(addOns).getByRole("button", { name: actionName });
    open.focus();
    expect(open).toHaveFocus();
    // jsdom does not synthesize a button click from Enter.
    fireEvent.keyDown(open, { key: "Enter" });
    fireEvent.click(open, { detail: 0 });

    const installed = await screen.findByRole("tab", { name: /^Installed/, selected: true });
    expect(installed).toHaveFocus();
    const settings = { activeTab: "servers", autoUpdateEnabled: true, startOnLoginEnabled: true, errorNotificationsEnabled: true };
    await act(async () => { restore.resolve(settings); });
    expect(installed).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: /^Installed/ })).toHaveTextContent("Disabled fixture");
    for (const [name, mock] of Object.entries(api.plugins)) {
      if (name !== "list") expect(mock).not.toHaveBeenCalled();
    }
    for (const write of Object.values(api.projects)) expect(write).not.toHaveBeenCalled();
    expect(api.marketplaces.install).not.toHaveBeenCalled();
    expect(api.marketplaces.browse).not.toHaveBeenCalled();
    expect(api.settings.update).not.toHaveBeenCalled();
    expect(api.status.syncAll).not.toHaveBeenCalled();
    expect(api.telemetry.captureTabViewed).not.toHaveBeenCalled();
  });

  it("resets a plugin override to the default", async () => {
    renderWithProviders(<ProjectsView />);
    const addons = await screen.findByRole("list", { name: "Add-ons in web" });
    fireEvent.click(within(addons).getByRole("button", { name: "Use default" }));
    await waitFor(() => expect(api.plugins.resetProjectOverride).toHaveBeenCalledWith("ctx", "/Users/ana/src/web"));
  });

  it("removes a project after confirmation", async () => {
    renderWithProviders(<ProjectsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(api.projects.remove).toHaveBeenCalledWith("/Users/ana/src/web"));
  });

  it("has an empty state with the add action", async () => {
    api.status.get.mockResolvedValue(statusReport());
    renderWithProviders(<ProjectsView />);
    expect(await screen.findByText("No projects yet")).toBeInTheDocument();
    expect(screen.queryByRole("searchbox", { name: "Search projects" })).not.toBeInTheDocument();
    expect(screen.queryByText("No matching projects")).not.toBeInTheDocument();
  });

  describe("filtering projects", () => {
    const manyProjects = () => statusReport({
      servers: [server("github"), server("postgres"), server("slack", { enabled: false })],
      projects: {
        "/Users/ana/src/web": { name: "web", path: "/Users/ana/src/web", disabledServers: ["postgres"] },
        "/Users/ana/work/acme/portal": { name: "portal", path: "/Users/ana/work/acme/portal" },
        "/Users/ana/work/acme/billing": { name: "billing", path: "/Users/ana/work/acme/billing" },
        "/Users/ana/src/alpha": { name: "alpha", path: "/Users/ana/src/alpha" }
      }
    });

    beforeEach(() => {
      api.status.get.mockResolvedValue(manyProjects());
    });

    it.each([false, true])("honors the latest selection after Add (switch while refreshing: %s)", async (switchProject) => {
      renderWithProviders(<ProjectsView />);
      const list = await screen.findByRole("list", { name: "Projects" });
      fireEvent.click(within(list).getByRole("button", { name: /^web,/ }));
      const search = screen.getByRole("searchbox");
      fireEvent.change(search, { target: { value: "alpha" } });
      fireEvent.click(screen.getByRole("button", { name: "Add project" }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Choose…" }));
      await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveValue("api"));

      const refresh = Promise.withResolvers<ReturnType<typeof statusReport>>();
      api.status.get.mockReturnValueOnce(refresh.promise);
      fireEvent.click(within(dialog).getByRole("button", { name: "Add project" }));
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(search).toHaveValue("");
      expect(screen.getByRole("heading", { name: "api" })).toBeVisible();
      expect(screen.getByRole("status", { name: "Loading project details" })).toBeVisible();
      expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
      expect(screen.queryAllByRole("switch")).toEqual([]);
      if (switchProject) {
        fireEvent.click(within(list).getByRole("button", { name: /^portal,/ }));
        expect(screen.getByRole("heading", { name: "portal" })).toBeVisible();
        expect(screen.getByRole("button", { name: "Remove" })).toBeVisible();
      }

      const updated = manyProjects();
      updated.projects = { ...updated.projects, "/Users/ana/src/api": { path: "/Users/ana/src/api", name: "api" } };
      await act(async () => refresh.resolve(updated));
      expect(within(list).getByRole("button", { name: /^api,/ })).toBeVisible();
      expect(screen.getByRole("heading", { name: switchProject ? "portal" : "api" })).toBeVisible();
      expect(api.projects.remove).not.toHaveBeenCalled();
      expect(api.projects.setServerEnabled).not.toHaveBeenCalled();
    });

    it("keeps the added selection when leaving Projects during a stale refresh", async () => {
      api.settings.get.mockResolvedValue({
        activeTab: "projects", autoUpdateEnabled: true, startOnLoginEnabled: true, errorNotificationsEnabled: true
      });
      function Routes() {
        const { route, go } = useNavigation();
        return (
          <>
            <button onClick={() => go("servers")}>Leave Projects</button>
            <button onClick={() => go("projects")}>Return to Projects</button>
            {route === "projects" && <ProjectsView />}
          </>
        );
      }
      renderWithProviders(<NavigationProvider initialRoute="projects"><Routes /></NavigationProvider>, { navigation: false });
      fireEvent.click(await screen.findByRole("button", { name: "Add project" }));
      const dialog = screen.getByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Choose…" }));
      await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveValue("api"));
      const refresh = Promise.withResolvers<ReturnType<typeof statusReport>>();
      api.status.get.mockReturnValueOnce(refresh.promise);
      fireEvent.click(within(dialog).getByRole("button", { name: "Add project" }));
      await waitFor(() => expect(dialog).not.toBeInTheDocument());

      fireEvent.click(screen.getByRole("button", { name: "Leave Projects" }));
      const back = screen.getByRole("button", { name: "Return to Projects" });
      back.focus();
      fireEvent.click(back, { detail: 0 });
      expect(screen.getByRole("heading", { name: "api" })).toBeVisible();
      expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
      await act(async () => { refresh.resolve(manyProjects()); });
      expect(screen.getByText("Project details unavailable")).toBeVisible();
      expect(back).toHaveFocus();

      const updated = manyProjects();
      const path = "/Users/ana/src/api";
      updated.projects = { ...updated.projects, [path]: { path, name: "api" } };
      api.status.get.mockResolvedValueOnce(updated);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await screen.findByRole("list", { name: "Servers in api" });
      expect(screen.getByRole("button", { name: "Remove" })).toBeVisible();
      expect(api.projects.add).toHaveBeenCalledExactlyOnceWith(path, "api");
      expect(api.projects.remove).not.toHaveBeenCalled();
    });

    it("keeps the filter after a failed Add and cancellation", async () => {
      api.projects.add.mockRejectedValueOnce(new Error("Fixture failure"));
      renderWithProviders(<ProjectsView />);
      const search = await screen.findByRole("searchbox");
      fireEvent.change(search, { target: { value: "alpha" } });
      fireEvent.click(screen.getByRole("button", { name: "Add project" }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Choose…" }));
      await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveValue("api"));
      fireEvent.click(within(dialog).getByRole("button", { name: "Add project" }));
      expect(await within(dialog).findByText("Fixture failure")).toBeVisible();
      expect(search).toHaveValue("alpha");
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(search).toHaveValue("alpha");
    });

    it("filters projects by name and path without mutating state", async () => {
      renderWithProviders(<ProjectsView />);
      const search = await screen.findByRole("searchbox", { name: "Search projects" });
      const list = () => screen.getByRole("list", { name: "Projects" });
      const rowTexts = () => within(list()).getAllByRole("listitem").map((row) => row.textContent);

      expect(rowTexts()).toHaveLength(4);
      expect(screen.getByText("Showing all projects")).toHaveAttribute("role", "status");

      fireEvent.change(search, { target: { value: "  BILL " } });
      expect(rowTexts()).toHaveLength(1);
      expect(rowTexts()[0]).toContain("billing");
      expect(screen.getByText("1 matching project")).toHaveAttribute("role", "status");

      fireEvent.change(search, { target: { value: "/Users/ana/work" } });
      expect(rowTexts()).toHaveLength(2);
      expect(rowTexts()[0]).toContain("billing");
      expect(rowTexts()[1]).toContain("portal");
      expect(screen.getByText("2 matching projects")).toHaveAttribute("role", "status");

      fireEvent.change(search, { target: { value: "~/src/" } });
      expect(rowTexts()).toHaveLength(2);
      expect(rowTexts()[0]).toContain("alpha");
      expect(rowTexts()[1]).toContain("web");
      expect(screen.getByText("2 matching projects")).toHaveAttribute("role", "status");

      fireEvent.change(search, { target: { value: "   " } });
      const allRows = rowTexts();
      expect(allRows).toHaveLength(4);
      expect(allRows[0]).toContain("alpha");
      expect(allRows[1]).toContain("billing");
      expect(allRows[2]).toContain("portal");
      expect(allRows[3]).toContain("web");
      expect(screen.getByText("Showing all projects")).toHaveAttribute("role", "status");
      expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
      expect(api.projects.add).not.toHaveBeenCalled();
      expect(api.projects.remove).not.toHaveBeenCalled();
      expect(api.projects.setServerEnabled).not.toHaveBeenCalled();
      expect(api.plugins.setProjectOverride).not.toHaveBeenCalled();
      expect(api.plugins.resetProjectOverride).not.toHaveBeenCalled();
    });

    it("preserves the current project while filtering and lets users switch from filtered results", async () => {
      renderWithProviders(<ProjectsView />);
      const list = await screen.findByRole("list", { name: "Projects" });
      fireEvent.click(within(list).getByRole("button", { name: "web, ~/src/web" }));
      expect(await screen.findByRole("heading", { name: "web" })).toBeInTheDocument();

      const search = screen.getByRole("searchbox", { name: "Search projects" });
      fireEvent.change(search, { target: { value: "acme" } });
      expect(within(list).getAllByRole("listitem")).toHaveLength(2);
      expect(screen.getByRole("heading", { name: "web" })).toBeInTheDocument();

      fireEvent.click(within(list).getByRole("button", { name: "portal, ~/work/acme/portal" }));
      expect(await screen.findByRole("heading", { name: "portal" })).toBeInTheDocument();
      expect(search).toHaveValue("acme");
      expect(within(list).getByRole("button", { name: "portal, ~/work/acme/portal" })).toHaveAttribute("aria-current", "true");
    });

    it("hides actions for a project excluded by search and restores them on the same selection", async () => {
      renderWithProviders(<ProjectsView />);
      const list = await screen.findByRole("list", { name: "Projects" });
      fireEvent.click(within(list).getByRole("button", { name: "web, ~/src/web" }));
      const search = screen.getByRole("searchbox", { name: "Search projects" });
      const expectActions = (visible: boolean) => {
        expect(screen.queryAllByRole("switch")).toHaveLength(visible ? 3 : 0);
        expect(screen.queryAllByRole("button", { name: /^(Remove|Use default|Manage in Servers: slack)$/ })).toHaveLength(visible ? 3 : 0);
      };
      await screen.findByRole("switch", { name: "context7 in web" });
      expectActions(true);

      fireEvent.change(search, { target: { value: "  WEB " } });
      expectActions(true);
      fireEvent.change(search, { target: { value: "portal" } });
      expect(within(list).getByRole("button", { name: /^portal,/ })).toBeVisible();
      expectActions(false);
      fireEvent.change(search, { target: { value: "nope" } });
      expect(screen.getByText("No matching projects")).toBeVisible();
      expectActions(false);

      fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
      expect(search).toHaveFocus();
      expect(screen.getByRole("button", { name: "web, ~/src/web" })).toHaveAttribute("aria-current", "true");
      expectActions(true);
      for (const write of Object.values(api.projects)) expect(write).not.toHaveBeenCalled();
      expect(api.plugins.setProjectOverride).not.toHaveBeenCalled();
      expect(api.plugins.resetProjectOverride).not.toHaveBeenCalled();
    });

    it("shows a distinct no-results state that clears the search and keeps selection", async () => {
      renderWithProviders(<ProjectsView />);
      const list = await screen.findByRole("list", { name: "Projects" });
      fireEvent.click(within(list).getByRole("button", { name: "web, ~/src/web" }));
      expect(await screen.findByRole("heading", { name: "web" })).toBeInTheDocument();

      fireEvent.change(screen.getByRole("searchbox", { name: "Search projects" }), { target: { value: "nope" } });
      expect(screen.getByText("No matching projects")).toBeInTheDocument();
      expect(screen.queryByRole("list", { name: "Projects" })).not.toBeInTheDocument();
      expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
      expect(screen.getByText("0 matching projects")).toHaveAttribute("role", "status");
      expect(screen.getByRole("heading", { name: "web" })).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
      const search = screen.getByRole("searchbox", { name: "Search projects" });
      expect(search).toHaveValue("");
      expect(search).toHaveFocus();
      expect(screen.getByText("Showing all projects")).toHaveAttribute("role", "status");
      const restoredList = screen.getByRole("list", { name: "Projects" });
      expect(within(restoredList).getAllByRole("listitem")).toHaveLength(4);
      expect(within(restoredList).getByRole("button", { name: "web, ~/src/web" })).toHaveAttribute("aria-current", "true");
    });

    it("keeps active filter and selection across refresh failure and retry", async () => {
      renderWithProviders(<ProjectsView />);
      const list = await screen.findByRole("list", { name: "Projects" });
      fireEvent.click(within(list).getByRole("button", { name: "web, ~/src/web" }));
      expect(await screen.findByRole("heading", { name: "web" })).toBeInTheDocument();

      const search = screen.getByRole("searchbox", { name: "Search projects" });
      fireEvent.change(search, { target: { value: "acme" } });
      expect(within(list).getAllByRole("listitem")).toHaveLength(2);

      api.status.get.mockRejectedValueOnce(new Error("Internal diagnostic"));
      await act(async () => { await invalidate(STATUS_KEY); });

      const warning = await screen.findByText("Couldn't refresh projects");
      expect(warning.closest('[role="status"]')).toHaveTextContent("Showing the last loaded projects.");
      expect(warning.closest('[role="status"]')).not.toHaveTextContent("Internal diagnostic");
      expect(search).toHaveValue("acme");
      const filteredRows = within(screen.getByRole("list", { name: "Projects" })).getAllByRole("listitem").map((row) => row.textContent);
      expect(filteredRows).toHaveLength(2);
      expect(filteredRows[0]).toContain("billing");
      expect(filteredRows[1]).toContain("portal");
      expect(screen.getByRole("heading", { name: "web" })).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(warning).not.toBeInTheDocument());
      expect(api.status.get).toHaveBeenCalledTimes(3);
      expect(search).toHaveValue("acme");
      expect(within(screen.getByRole("list", { name: "Projects" })).getAllByRole("listitem")).toHaveLength(2);
      expect(screen.getByRole("heading", { name: "web" })).toBeInTheDocument();
      expect(api.projects.add).not.toHaveBeenCalled();
      expect(api.projects.remove).not.toHaveBeenCalled();
    });
  });
});
