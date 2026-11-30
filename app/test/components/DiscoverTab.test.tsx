import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ManagedMarketplace, MarketplaceListing } from "@mcpx/core";
import type { McpxApi } from "../../src/preload/index";
import { resetQueryCache } from "../../src/renderer/lib/query";
import { DiscoverTab } from "../../src/renderer/views/addons/DiscoverTab";
import { renderWithProviders } from "./helpers";

const marketplaces = {
  list: vi.fn<McpxApi["marketplaces"]["list"]>(),
  browse: vi.fn<McpxApi["marketplaces"]["browse"]>(),
  refresh: vi.fn<McpxApi["marketplaces"]["refresh"]>(),
  inspect: vi.fn<McpxApi["marketplaces"]["inspect"]>(),
  install: vi.fn<McpxApi["marketplaces"]["install"]>()
};

vi.mock("../../src/renderer/lib/api", () => ({ api: () => ({ marketplaces }) }));

const alpha: ManagedMarketplace = {
  name: "team-alpha", displayName: "Team", source: "fixture/alpha", sourceType: "github",
  builtIn: false, autoUpdate: false, addedAt: "", status: "ready"
};
const beta: ManagedMarketplace = { ...alpha, name: "team-beta", source: "fixture/beta" };
const partner: ManagedMarketplace = { ...alpha, name: "partner", displayName: "Partner", source: "fixture/partner" };

const listing: MarketplaceListing = {
  id: "team-alpha/notes", name: "notes", displayName: "Notes", marketplace: alpha.name,
  source: "fixture/notes", tags: [], supportedCapabilities: [], unsupportedCapabilities: ["agents"],
  compatible: false, installed: false
};

const refreshButton = () => screen.getByRole("button", { name: "Check sources for new plugins" });

describe("Discover recovery", () => {
  beforeEach(() => {
    resetQueryCache();
    vi.resetAllMocks();
    marketplaces.list.mockResolvedValue([alpha, beta, partner]);
    marketplaces.browse.mockResolvedValue([listing]);
    marketplaces.refresh.mockImplementation(async (name) => ({
      marketplace: [alpha, beta, partner].find((source) => source.name === name)!,
      errors: [],
      updated: []
    }));
  });

  it("waits for known sources and retries a failed source read without refreshing", async () => {
    const initial = Promise.withResolvers<ManagedMarketplace[]>();
    marketplaces.list.mockImplementationOnce(() => initial.promise);
    marketplaces.list.mockResolvedValue([alpha, beta]);
    renderWithProviders(<DiscoverTab onManageSources={vi.fn()} />, { navigation: false });

    const row = await screen.findByRole("button", { name: /^Notes details/ });
    expect.soft(refreshButton()).toBeDisabled();
    fireEvent.click(refreshButton());
    await act(async () => initial.reject(new Error("Source list unavailable")));

    const failure = await screen.findByRole("alert");
    expect(failure).toHaveTextContent("Source list unavailable");
    expect(row).toBeInTheDocument();
    expect(refreshButton()).toBeDisabled();
    fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(refreshButton()).toBeEnabled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(marketplaces.list).toHaveBeenCalledTimes(2);
    expect(marketplaces.browse).toHaveBeenCalledTimes(1);
    expect(marketplaces.refresh).not.toHaveBeenCalled();

    fireEvent.click(refreshButton());
    await waitFor(() => expect(refreshButton()).toBeEnabled());
    expect(marketplaces.refresh.mock.calls).toEqual([[alpha.name], [beta.name]]);
  });

  it("keeps source refresh disabled after a successful empty source read", async () => {
    marketplaces.list.mockResolvedValue([]);
    renderWithProviders(<DiscoverTab onManageSources={vi.fn()} />, { navigation: false });

    await screen.findByRole("button", { name: "Notes details" });
    expect(refreshButton()).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(refreshButton());
    expect(marketplaces.refresh).not.toHaveBeenCalled();
  });

  it("retries the same listing in the open panel without installing", async () => {
    marketplaces.inspect.mockRejectedValueOnce(new Error("Details unavailable")).mockResolvedValueOnce({
      ...listing, description: "Fresh description", supportedCapabilities: ["skills"],
      manifest: null, discovered: { skills: [], commands: [], agents: [], hooks: [], mcpServers: [] }
    });
    renderWithProviders(<DiscoverTab onManageSources={vi.fn()} />, { navigation: false });

    const row = await screen.findByRole("button", { name: /^Notes details/ });
    row.focus();
    fireEvent.click(row);
    const panel = screen.getByRole("dialog", { name: "Notes" });
    expect(await within(panel).findByText(/Details unavailable/)).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: "Retry" }));

    expect(await within(panel).findByText("Skills")).toBeInTheDocument();
    expect(within(panel).getByText("Fresh description")).toBeInTheDocument();
    expect(within(panel).queryByText(/Details unavailable/)).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Notes" })).toBe(panel);
    expect(marketplaces.inspect.mock.calls).toEqual([[listing.id], [listing.id]]);
    expect(within(panel).getByRole("button", { name: "Not supported" })).toBeDisabled();
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(row).toHaveFocus();
    expect(marketplaces.install).not.toHaveBeenCalled();
    expect(marketplaces.refresh).not.toHaveBeenCalled();
  });

  it("identifies each failing source and leaves successful sources out of the bulk warning", async () => {
    marketplaces.refresh
      .mockRejectedValueOnce(new Error("Refresh failed"))
      .mockResolvedValueOnce({ marketplace: beta, updated: [], errors: ["Refresh failed"] });
    renderWithProviders(<DiscoverTab onManageSources={vi.fn()} />, { navigation: false });

    await screen.findByRole("option", { name: "Partner" });
    await waitFor(() => expect(refreshButton()).toBeEnabled());
    fireEvent.click(refreshButton());

    const warning = await screen.findByText("Some sources couldn't be refreshed");
    const alert = warning.closest('[role="status"]');
    expect(alert).toHaveTextContent("Team (team-alpha): Refresh failed");
    expect(alert).toHaveTextContent("Team (team-beta): Refresh failed");
    expect(alert).not.toHaveTextContent("Partner");
    expect(marketplaces.refresh.mock.calls).toEqual([[alpha.name], [beta.name], [partner.name]]);
  });

  it("clears the selected source only when a successful refresh removes it", async () => {
    const other = { ...listing, id: "team-beta/docs", displayName: "Docs", marketplace: beta.name };
    marketplaces.list.mockResolvedValue([alpha, beta]);
    marketplaces.browse.mockResolvedValue([listing, other]);
    renderWithProviders(<DiscoverTab onManageSources={vi.fn()} />, { navigation: false });

    const source = screen.getByRole("combobox", { name: "Source" });
    await waitFor(() => expect(within(source).getAllByRole("option")).toHaveLength(3));
    await waitFor(() => expect(refreshButton()).toBeEnabled());
    fireEvent.change(source, { target: { value: alpha.name } });
    expect(source).toHaveValue(alpha.name);
    expect(screen.queryByRole("button", { name: /^Docs details/ })).not.toBeInTheDocument();

    const pending = Promise.withResolvers<ManagedMarketplace[]>();
    marketplaces.list.mockImplementationOnce(() => pending.promise);
    fireEvent.click(refreshButton());
    await waitFor(() => expect(marketplaces.list).toHaveBeenCalledTimes(2));
    expect(source).toHaveValue(alpha.name);
    expect(screen.getByRole("button", { name: /^Notes details/ })).toBeInTheDocument();
    await act(async () => pending.reject(new Error("Source list unavailable")));
    expect(await screen.findByText("Couldn't load sources")).toBeInTheDocument();
    expect(source).toHaveValue(alpha.name);
    expect(screen.getByRole("button", { name: /^Notes details/ })).toBeInTheDocument();

    marketplaces.list.mockResolvedValueOnce([beta]);
    marketplaces.browse.mockResolvedValueOnce([other]);
    await waitFor(() => expect(refreshButton()).toBeEnabled());
    fireEvent.click(refreshButton());
    expect(await screen.findByRole("button", { name: "Docs details" })).toBeInTheDocument();
    expect(source).toHaveValue("");
    expect(within(source).getByRole("option", { name: "All sources", selected: true })).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load sources")).not.toBeInTheDocument();

    await waitFor(() => expect(refreshButton()).toBeEnabled());
    fireEvent.click(refreshButton());
    await waitFor(() => expect(marketplaces.list).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(refreshButton()).toBeEnabled());
    expect(source).toHaveValue("");
    expect(screen.getByRole("button", { name: /^Notes details/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Docs details/ })).toBeInTheDocument();
  });

  it("identifies duplicate source names in the filter, listing rows and details", async () => {
    const other = { ...listing, id: "team-beta/notes", marketplace: beta.name };
    const unique = { ...listing, id: "partner/docs", displayName: "Docs", marketplace: partner.name };
    marketplaces.browse.mockResolvedValue([listing, other, unique]);
    marketplaces.inspect.mockResolvedValue({
      ...other, description: "Beta details", manifest: null,
      discovered: { skills: [], commands: [], agents: [], hooks: [], mcpServers: [] }
    });
    renderWithProviders(<DiscoverTab onManageSources={vi.fn()} />, { navigation: false });

    const source = screen.getByRole("combobox", { name: "Source" });
    expect(await within(source).findByRole("option", { name: "Team (team-alpha)" })).toHaveValue(alpha.name);
    expect(within(source).getByRole("option", { name: "Team (team-beta)" })).toHaveValue(beta.name);
    expect(within(source).getByRole("option", { name: "Partner" })).toHaveValue(partner.name);

    const alphaRow = screen.getByRole("button", { name: "Notes details from Team (team-alpha)" });
    expect(alphaRow).toHaveTextContent("Team (team-alpha)");
    const betaRow = screen.getByRole("button", { name: "Notes details from Team (team-beta)" });
    expect(betaRow).toHaveTextContent("Team (team-beta)");
    expect(screen.getByRole("button", { name: "Docs details" })).toHaveTextContent(/Partner$/);
    fireEvent.change(source, { target: { value: beta.name } });
    expect(alphaRow).not.toBeInTheDocument();
    fireEvent.click(betaRow);

    const panel = screen.getByRole("dialog", { name: "Notes" });
    expect(panel).toHaveAccessibleDescription("Team (team-beta)");
    expect(await within(panel).findByText("Beta details")).toBeInTheDocument();
    expect(marketplaces.inspect.mock.calls).toEqual([[other.id]]);
  });

  it("waits for source status before offering to manage an empty catalog", async () => {
    const initial = Promise.withResolvers<ManagedMarketplace[]>();
    marketplaces.list.mockImplementationOnce(() => initial.promise).mockResolvedValue([]);
    marketplaces.browse.mockResolvedValue([]);
    const manageSources = vi.fn();
    renderWithProviders(<DiscoverTab onManageSources={manageSources} />, { navigation: false });

    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Manage sources" })).not.toBeInTheDocument();
    await act(async () => initial.reject(new Error("Source list unavailable")));
    const alert = await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Manage sources" })).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));

    fireEvent.click(await screen.findByRole("button", { name: "Manage sources" }));
    expect(manageSources).toHaveBeenCalledOnce();
    expect(marketplaces.refresh).not.toHaveBeenCalled();
  });

  it("offers to refresh a configured source when the catalog is empty", async () => {
    marketplaces.list.mockResolvedValue([alpha]);
    marketplaces.browse.mockResolvedValue([]);
    const manageSources = vi.fn();
    renderWithProviders(<DiscoverTab onManageSources={manageSources} />, { navigation: false });

    expect(await screen.findByText("Your sources have no plugins to show.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Manage sources" })).not.toBeInTheDocument();
    marketplaces.browse.mockResolvedValueOnce([listing]);
    fireEvent.click(screen.getByRole("button", { name: "Refresh sources" }));

    expect(await screen.findByRole("button", { name: "Notes details" })).toBeInTheDocument();
    expect(marketplaces.refresh.mock.calls).toEqual([[alpha.name]]);
    expect(manageSources).not.toHaveBeenCalled();
  });
});
