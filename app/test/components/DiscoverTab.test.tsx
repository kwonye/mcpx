import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ManagedMarketplace, MarketplaceCatalog, MarketplaceListing } from "@mcpx/core";
import type { McpxApi } from "../../src/preload/index";
import { LISTINGS_KEY } from "../../src/renderer/hooks/useAddons";
import { invalidate, resetQueryCache } from "../../src/renderer/lib/query";
import { DiscoverTab } from "../../src/renderer/views/addons/DiscoverTab";
import { renderWithProviders } from "./helpers";

const marketplaces = {
  list: vi.fn<McpxApi["marketplaces"]["list"]>(),
  browse: vi.fn<McpxApi["marketplaces"]["browse"]>(),
  refresh: vi.fn<McpxApi["marketplaces"]["refresh"]>(),
  inspect: vi.fn<McpxApi["marketplaces"]["inspect"]>(),
  install: vi.fn<McpxApi["marketplaces"]["install"]>()
};
const fetch = vi.fn(() => { throw new Error("Unexpected network call"); });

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

const inventory = (listings: MarketplaceListing[], incompleteSources: string[] = []): MarketplaceCatalog => ({ listings, incompleteSources });

const refreshButton = () => screen.getByRole("button", { name: "Check sources for new plugins" });

describe("Discover recovery", () => {
  beforeEach(() => {
    resetQueryCache();
    vi.resetAllMocks();
    vi.stubGlobal("fetch", fetch);
    marketplaces.list.mockResolvedValue([alpha, beta, partner]);
    marketplaces.browse.mockResolvedValue(inventory([listing]));
    marketplaces.refresh.mockImplementation(async (name) => ({
      marketplace: [alpha, beta, partner].find((source) => source.name === name)!,
      errors: [],
      updated: []
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps a detail sheet open and replaces stale Install with Close after removal", async () => {
    const compatible: MarketplaceListing = { ...listing, compatible: true, supportedCapabilities: ["skills"] };
    marketplaces.browse.mockResolvedValueOnce(inventory([compatible]));
    marketplaces.inspect.mockResolvedValue({
      ...compatible, description: "Inspected notes", manifest: null,
      discovered: { skills: [], commands: [], agents: [], hooks: [], mcpServers: [] }
    });
    const manageSources = vi.fn();
    renderWithProviders(<DiscoverTab onManageSources={manageSources} />, { navigation: false });
    const row = await screen.findByRole("button", { name: /^Notes details/ });
    const search = screen.getByRole("searchbox", { name: "Search plugins" });
    row.focus();
    fireEvent.click(row);
    const panel = screen.getByRole("dialog", { name: "Notes" });
    await within(panel).findByText("Inspected notes");
    const install = within(panel).getByRole("button", { name: "Install" });
    install.focus();

    const pending = Promise.withResolvers<MarketplaceCatalog>();
    marketplaces.browse.mockImplementationOnce(() => pending.promise);
    fireEvent.click(refreshButton());
    await waitFor(() => expect(marketplaces.browse).toHaveBeenCalledTimes(2));
    expect(install).toHaveFocus();
    expect(install).toBeEnabled();
    await act(async () => pending.reject(new Error("Catalog unavailable")));
    expect(install).toBeEnabled();
    expect(within(panel).queryByText("No longer in this catalog")).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "unmatched" } });
    expect(row).not.toBeInTheDocument();
    expect(install).toBeEnabled();
    fireEvent.change(search, { target: { value: "" } });

    marketplaces.browse.mockResolvedValueOnce(inventory([]));
    fireEvent.click(refreshButton());
    expect(await within(panel).findByText("No longer in this catalog")).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Install" })).not.toBeInTheDocument();
    expect(install).toHaveAccessibleName("Close");
    expect(install).toHaveFocus();
    fireEvent.keyDown(install, { key: "Escape" });
    expect(panel).not.toBeInTheDocument();
    expect(search).toHaveFocus();
    expect(marketplaces.inspect.mock.calls).toEqual([[listing.id]]);
    expect(marketplaces.install).not.toHaveBeenCalled();
    expect(manageSources).not.toHaveBeenCalled();
  });

  it("clears search, source, and category from the no-match state without fetching", async () => {
    const notes = { ...listing, category: "Writing" };
    const docs = { ...listing, id: "partner/docs", name: "docs", displayName: "Docs", marketplace: partner.name, category: "Reference" };
    marketplaces.browse.mockResolvedValueOnce(inventory([notes, docs]));
    const manageSources = vi.fn();
    renderWithProviders(<DiscoverTab onManageSources={manageSources} />, { navigation: false });
    await screen.findByRole("option", { name: "Partner" });
    const search = screen.getByRole("searchbox", { name: "Search plugins" });
    const source = screen.getByRole("combobox", { name: "Source" });
    const category = screen.getByRole("combobox", { name: "Category" });
    fireEvent.change(search, { target: { value: "notes" } });
    fireEvent.change(source, { target: { value: alpha.name } });
    fireEvent.change(category, { target: { value: "Reference" } });
    expect(screen.getByText("No matching plugins")).toBeInTheDocument();

    const clear = screen.getByRole("button", { name: "Clear search and filters" });
    clear.focus();
    expect(clear).toHaveFocus();
    fireEvent.click(clear, { detail: 0 });
    expect(search).toHaveValue("");
    expect(search).toHaveFocus();
    expect(within(source).getByRole("option", { name: "All sources", selected: true })).toBeInTheDocument();
    expect(within(category).getByRole("option", { name: "All categories", selected: true })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Notes details/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Docs details" })).toBeInTheDocument();
    expect(marketplaces.list).toHaveBeenCalledTimes(1);
    expect(marketplaces.browse).toHaveBeenCalledTimes(1);
    expect(marketplaces.refresh).not.toHaveBeenCalled();
    expect(marketplaces.inspect).not.toHaveBeenCalled();
    expect(marketplaces.install).not.toHaveBeenCalled();
    expect(manageSources).not.toHaveBeenCalled();
  });

  it("requires a complete catalog read and drops stale inspection retry", async () => {
    const compatible = { ...listing, compatible: true };
    const other = { ...compatible, id: "team-beta/notes", marketplace: beta.name };
    marketplaces.browse.mockResolvedValueOnce(inventory([compatible, other]));
    marketplaces.inspect.mockRejectedValueOnce(new Error("Fixture-only detail failure"));
    renderWithProviders(<DiscoverTab onManageSources={vi.fn()} />, { navigation: false });
    const row = await screen.findByRole("button", { name: "Notes details from Team (team-alpha)" });
    row.focus();
    fireEvent.click(row);
    const panel = screen.getByRole("dialog", { name: "Notes" });
    const retry = await within(panel).findByRole("button", { name: "Retry" });
    retry.focus();

    marketplaces.browse.mockResolvedValueOnce(inventory([other], [alpha.name]));
    await act(async () => { await invalidate(LISTINGS_KEY); });
    expect(within(panel).getByRole("button", { name: "Install" })).toBeEnabled();
    expect(retry).toHaveFocus();

    marketplaces.browse.mockResolvedValueOnce(inventory([], [beta.name]));
    await act(async () => { await invalidate(LISTINGS_KEY); });
    expect(within(panel).getByRole("button", { name: "Install" })).toBeEnabled();
    expect(within(panel).queryByText("No longer in this catalog")).not.toBeInTheDocument();
    expect(retry).toHaveFocus();

    marketplaces.browse.mockRejectedValueOnce(new Error("Catalog unavailable"));
    await act(async () => { await invalidate(LISTINGS_KEY); });
    expect(within(panel).getByRole("button", { name: "Install" })).toBeEnabled();
    expect(retry).toHaveFocus();

    // The bulk action's partial failure cannot confirm this absence either.
    marketplaces.refresh.mockResolvedValueOnce({ marketplace: alpha, updated: [], errors: ["Fixture-only refresh failure"] });
    marketplaces.browse.mockResolvedValueOnce(inventory([other]));
    fireEvent.click(refreshButton());
    await screen.findByText("Some sources couldn't be refreshed");
    expect(within(panel).getByRole("button", { name: "Install" })).toBeEnabled();
    expect(retry).toHaveFocus();

    marketplaces.browse.mockResolvedValueOnce(inventory([]));
    await act(async () => { await invalidate(LISTINGS_KEY); });
    expect(within(panel).getByText("No longer in this catalog")).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Install" })).not.toBeInTheDocument();
    expect(retry).not.toBeInTheDocument();
    const close = within(panel).getAllByRole("button", { name: "Close" })[1];
    expect(close).toHaveFocus();

    const pending = Promise.withResolvers<MarketplaceCatalog>();
    marketplaces.browse.mockReturnValueOnce(pending.promise);
    act(() => { void invalidate(LISTINGS_KEY); });
    expect(within(panel).queryByRole("button", { name: "Install" })).not.toBeInTheDocument();
    await act(async () => pending.reject(new Error("Catalog unavailable")));
    expect(close).toHaveFocus();
    fireEvent.click(close, { detail: 0 });
    expect(panel).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Search plugins" })).toHaveFocus();
    expect(marketplaces.inspect.mock.calls).toEqual([[listing.id]]);
    expect(marketplaces.install).not.toHaveBeenCalled();
    expect(marketplaces.refresh.mock.calls).toEqual([[alpha.name], [beta.name], [partner.name]]);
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

  it("announces the source count only after an unchanged catalog refresh completes", async () => {
    marketplaces.list.mockResolvedValue([alpha, beta]);
    type RefreshResult = Awaited<ReturnType<McpxApi["marketplaces"]["refresh"]>>;
    const first = Promise.withResolvers<RefreshResult>();
    const second = Promise.withResolvers<RefreshResult>();
    const catalog = Promise.withResolvers<MarketplaceCatalog>();
    marketplaces.refresh.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    marketplaces.browse.mockResolvedValueOnce(inventory([listing])).mockReturnValueOnce(catalog.promise);
    renderWithProviders(<DiscoverTab onManageSources={vi.fn()} />, { navigation: false });

    const row = await screen.findByRole("button", { name: /^Notes details/ });
    await waitFor(() => expect(refreshButton()).toBeEnabled());
    expect(screen.queryByText(/Checked \d+ sources?/)).not.toBeInTheDocument();
    fireEvent.click(refreshButton());

    expect(refreshButton()).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText(/Checked \d+ sources?/)).not.toBeInTheDocument();
    await act(async () => first.resolve({ marketplace: alpha, errors: [], updated: [] }));
    expect(screen.queryByText(/Checked \d+ sources?/)).not.toBeInTheDocument();
    await act(async () => second.resolve({ marketplace: beta, errors: [], updated: [] }));
    expect(screen.queryByText(/Checked \d+ sources?/)).not.toBeInTheDocument();
    await act(async () => catalog.resolve(inventory([listing])));

    expect(screen.getByRole("status")).toHaveTextContent(/^Checked 2 sources$/);
    expect(refreshButton()).toBeEnabled();
    expect(refreshButton()).not.toHaveAttribute("aria-busy");
    expect(row).toBeInTheDocument();
    expect(marketplaces.refresh.mock.calls).toEqual([[alpha.name], [beta.name]]);
  });

  it("clears the previous source count at refresh start and gives a rejection precedence", async () => {
    marketplaces.list.mockResolvedValue([alpha, beta]);
    renderWithProviders(<DiscoverTab onManageSources={vi.fn()} />, { navigation: false });

    await screen.findByRole("button", { name: /^Notes details/ });
    await waitFor(() => expect(refreshButton()).toBeEnabled());
    fireEvent.click(refreshButton());
    expect(await screen.findByText("Checked 2 sources")).toBeInTheDocument();

    const rejected = Promise.withResolvers<never>();
    marketplaces.refresh.mockReturnValueOnce(rejected.promise);
    fireEvent.click(refreshButton());
    expect(screen.queryByText(/Checked \d+ sources?/)).not.toBeInTheDocument();
    await act(async () => rejected.reject(new Error("Refresh failed")));

    expect(await screen.findByText("Some sources couldn't be refreshed")).toBeInTheDocument();
    expect(screen.queryByText(/Checked \d+ sources?/)).not.toBeInTheDocument();
    expect(refreshButton()).toBeEnabled();
    expect(refreshButton()).not.toHaveAttribute("aria-busy");
    expect(marketplaces.refresh.mock.calls).toEqual([[alpha.name], [beta.name], [alpha.name], [beta.name]]);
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
    marketplaces.browse.mockResolvedValue(inventory([listing, other]));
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
    marketplaces.browse.mockResolvedValueOnce(inventory([other]));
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
    marketplaces.browse.mockResolvedValue(inventory([listing, other, unique]));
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
    marketplaces.browse.mockResolvedValue(inventory([]));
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
    marketplaces.browse.mockResolvedValue(inventory([]));
    const manageSources = vi.fn();
    renderWithProviders(<DiscoverTab onManageSources={manageSources} />, { navigation: false });

    expect(await screen.findByText("Your sources have no plugins to show.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Manage sources" })).not.toBeInTheDocument();
    marketplaces.browse.mockResolvedValueOnce(inventory([listing]));
    fireEvent.click(screen.getByRole("button", { name: "Refresh sources" }));

    expect(await screen.findByRole("button", { name: "Notes details" })).toBeInTheDocument();
    expect(await screen.findByText("Checked 1 source")).toBeInTheDocument();
    expect(marketplaces.refresh.mock.calls).toEqual([[alpha.name]]);
    expect(manageSources).not.toHaveBeenCalled();
  });
});
