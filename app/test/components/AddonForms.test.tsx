import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { InstalledTab } from "../../src/renderer/views/addons/InstalledTab";
import { SkillsTab } from "../../src/renderer/views/addons/SkillsTab";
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

describe("Skills forms", () => {
  const skill = { id: "fixture-skill", content: "Fixture instructions", readOnly: false };

  it("retries a failed first load without making any changes", async () => {
    const failedRetry = Promise.withResolvers<never>();
    const retry = Promise.withResolvers<(typeof skill)[]>();
    api.skills.list.mockRejectedValueOnce(new Error("Fixture list unavailable"))
      .mockReturnValueOnce(failedRetry.promise).mockReturnValueOnce(retry.promise);
    renderWithProviders(<SkillsTab onDirtyChange={() => {}} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load skills");
    expect(alert).toHaveTextContent("Fixture list unavailable");
    expect(screen.queryByText("No skills yet")).not.toBeInTheDocument();
    const button = within(alert).getByRole("button", { name: "Retry" });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    await act(async () => { failedRetry.reject(new Error("Fixture list still unavailable")); });
    expect(alert).toHaveTextContent("Fixture list still unavailable");
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await act(async () => { retry.resolve([skill]); });

    expect(screen.getByRole("textbox", { name: `Contents of ${skill.id}` })).toHaveValue(skill.content);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(api.skills.list).toHaveBeenCalledTimes(3);
    const { list, ...writes } = api.skills;
    for (const write of Object.values(writes)) expect(write).not.toHaveBeenCalled();
  });

  it.each([
    { trigger: "New skill", title: "New skill", operation: "Create", field: "Name", value: "Fixture Skill" },
    { trigger: "Install…", title: "Install a skill", operation: "Install", field: "Source", value: " fixture/skills " }
  ])("keeps $operation attached while pending and lets a failed attempt retry", async ({ trigger, title, operation, field, value }) => {
    const pending = Promise.withResolvers<never>();
    const creating = operation === "Create";
    const mutate = creating ? api.skills.save : api.skills.install;
    renderWithProviders(<SkillsTab onDirtyChange={() => {}} />);

    const opener = (await screen.findAllByRole("button", { name: trigger }))[0];
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole("dialog", { name: title });
    const input = within(dialog).getByRole("textbox", { name: field });
    const fields = within(dialog).getAllByRole("textbox");
    const button = within(dialog).getByRole<HTMLButtonElement>("button", { name: operation });
    const form = input.closest("form")!;
    expect(button.type).toBe("submit");
    expect(button.form).toBe(form);
    if (!creating) {
      fireEvent.change(input, { target: { value: " " } });
      expect(button).toBeDisabled();
      fireEvent.submit(form);
      expect(mutate).not.toHaveBeenCalled();
      fireEvent.change(fields[1], { target: { value: " fixture-skill " } });
    }
    fireEvent.change(input, { target: { value } });
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    mutate.mockImplementationOnce(() => {
      // Re-enter before React can render the pending state.
      fireEvent.submit(form);
      fireEvent.click(cancel);
      return pending.promise;
    });
    fireEvent.click(button);
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(cancel).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    for (const textbox of fields) expect(textbox).toHaveAttribute("readonly");
    fireEvent.click(cancel);
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.mouseDown(dialog.parentElement!);
    expect(dialog).toBeInTheDocument();

    await act(async () => { pending.reject(new Error("Fixture operation failed")); });
    expect(within(dialog).getByText("Fixture operation failed")).toBeInTheDocument();
    expect(input).toHaveValue(value);
    for (const textbox of fields) expect(textbox).not.toHaveAttribute("readonly");
    expect(cancel).toBeEnabled();
    expect(button).toBeEnabled();
    api.skills.list.mockResolvedValueOnce([skill]);
    api.skills.install.mockResolvedValueOnce(skill);
    await act(async () => { fireEvent.click(button); });

    expect(await screen.findByRole("textbox", { name: `Contents of ${skill.id}` })).toHaveValue(skill.content);
    expect(dialog).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(screen.getAllByText(`${creating ? "Created" : "Installed"} ${skill.id}`)).toHaveLength(1);
    const args = creating ? [skill.id, expect.stringContaining(`name: ${skill.id}`)] : ["fixture/skills", skill.id];
    expect(mutate.mock.calls).toEqual([args, args]);
    expect(creating ? api.skills.install : api.skills.save).not.toHaveBeenCalled();
  });
});
