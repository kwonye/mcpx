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

    const row = await screen.findByRole("button", { name: "Notes details" });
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

    const row = await screen.findByRole("button", { name: "Notes details" });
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
});
