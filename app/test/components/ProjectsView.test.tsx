import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { STATUS_KEY } from "../../src/renderer/hooks/useServers";
import { invalidate } from "../../src/renderer/lib/query";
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

  it("distinguishes loading, load failure and a successful empty retry", async () => {
    const empty = statusReport({ daemon: { running: false } });
    const initial = Promise.withResolvers<ReturnType<typeof statusReport>>();
    const retry = Promise.withResolvers<ReturnType<typeof statusReport>>();
    api.status.get.mockReturnValueOnce(initial.promise).mockReturnValueOnce(retry.promise);
    renderWithProviders(<ProjectsView />);

    expect(screen.getByRole("status", { name: "Loading projects" })).toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
    const privateDetails = "Unable to read /Users/test/private/config.json";
    await act(async () => { initial.reject(new Error(privateDetails)); });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load projects");
    expect(alert).not.toHaveTextContent(privateDetails);
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();

    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(within(alert).getByRole("button", { name: "Retrying…" })).toBeDisabled();
    expect(screen.queryByRole("status", { name: "Loading projects" })).not.toBeInTheDocument();
    expect(api.status.get).toHaveBeenCalledTimes(2);
    expect(api.status.tokenCounts).not.toHaveBeenCalled();

    await act(async () => { retry.resolve(empty); });
    expect(await screen.findByText("No projects yet")).toBeInTheDocument();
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
  });
});
