import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { InstalledTab } from "../../src/renderer/views/addons/InstalledTab";
import { SourcesTab } from "../../src/renderer/views/addons/SourcesTab";
import { installApi, renderWithProviders, type TestApi } from "./helpers";

let api: TestApi;

beforeEach(() => {
  api = installApi();
});

describe("add-on drafts", () => {
  it.each(["unchanged", "edited"])("handles an %s plugin draft after install", async (draft) => {
    const pending = Promise.withResolvers<{ name: string; version: string }>();
    api.plugins.install.mockReturnValueOnce(pending.promise);
    renderWithProviders(<InstalledTab onDiscover={() => {}} />);

    const input = screen.getByRole("textbox", { name: "Install from a source" });
    const submit = screen.getByRole("button", { name: "Install" });
    fireEvent.change(input, { target: { value: " fixture/first " } });
    fireEvent.click(submit);
    expect(submit).toBeDisabled();
    if (draft === "edited") fireEvent.change(input, { target: { value: "fixture/next" } });

    await act(async () => pending.resolve({ name: "Fixture Plugin", version: "1.0.0" }));
    expect(screen.getByText("Installed Fixture Plugin")).toBeInTheDocument();
    expect(api.plugins.install.mock.calls).toEqual([["fixture/first"]]);
    expect(input).toHaveValue(draft === "edited" ? "fixture/next" : "");
  });

  it.each([
    { edit: "neither field edited", nextSource: "", nextCatalog: "" },
    { edit: "only the source edited", nextSource: "fixture/next", nextCatalog: " first.json " },
    { edit: "only the catalog path edited", nextSource: " fixture/first ", nextCatalog: "next.json" }
  ])("handles a source draft with $edit after adding", async ({ nextSource, nextCatalog }) => {
    const pending = Promise.withResolvers<{ displayName: string }>();
    api.marketplaces.add.mockReturnValueOnce(pending.promise);
    renderWithProviders(<SourcesTab />);

    const input = screen.getByRole("textbox", { name: "Add a source" });
    const catalog = screen.getByRole("textbox", { name: "Catalog file" });
    const submit = screen.getByRole("button", { name: "Add source" });
    fireEvent.change(input, { target: { value: " fixture/first " } });
    fireEvent.change(catalog, { target: { value: " first.json " } });
    fireEvent.click(submit);
    expect(submit).toBeDisabled();
    if (nextSource === "fixture/next") fireEvent.change(input, { target: { value: nextSource } });
    if (nextCatalog === "next.json") fireEvent.change(catalog, { target: { value: nextCatalog } });

    await act(async () => pending.resolve({ displayName: "Fixture Catalog" }));
    expect(screen.getByText("Added Fixture Catalog")).toBeInTheDocument();
    expect(api.marketplaces.add.mock.calls).toEqual([["fixture/first", "first.json"]]);
    expect(input).toHaveValue(nextSource);
    expect(catalog).toHaveValue(nextCatalog);
  });
});

describe("add-on inventory retry", () => {
  it.each([
    { label: "plugins", list: "Installed plugins", renderTab: () => <InstalledTab onDiscover={() => {}} />, inventory: "plugins", sourceField: "Install from a source",
      row: { id: "fixture", name: "Fixture", source: "fixture/plugin", version: "1.0.0", enabled: true, status: "healthy", components: {} } },
    { label: "sources", list: "Sources", renderTab: () => <SourcesTab />, inventory: "marketplaces", sourceField: "Add a source",
      row: { name: "fixture", displayName: "Fixture", source: "fixture/catalog", status: "ready", autoUpdate: false } }
  ] as const)("recovers a failed $label list with only a list read", async ({ label, list, renderTab, inventory, sourceField, row }) => {
    const retry = Promise.withResolvers<(typeof row)[]>();
    api[inventory].list.mockRejectedValueOnce(new Error("Fixture inventory unavailable")).mockReturnValueOnce(retry.promise);
    renderWithProviders(renderTab());

    const input = screen.getByRole("textbox", { name: sourceField });
    fireEvent.change(input, { target: { value: "fixture/draft" } });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(`Couldn't load ${label}`);
    expect(alert).toHaveTextContent("Fixture inventory unavailable");
    const button = within(alert).getByRole("button", { name: "Try again" });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    await act(async () => retry.resolve([row]));

    expect(within(screen.getByRole("list", { name: list })).getByText("Fixture")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(input).toHaveValue("fixture/draft");
    for (const group of ["plugins", "marketplaces", "skills"] as const) {
      for (const [method, mock] of Object.entries(api[group])) {
        expect(mock).toHaveBeenCalledTimes(group === inventory && method === "list" ? 2 : 0);
      }
    }
  });
});
