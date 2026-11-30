import { useState } from "react";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncSummary } from "@mcpx/core";
import type { AddServerRequest, AddServerResult, ParsedServerInput } from "../../src/shared/ipc-contract";
import { AddServerDialog } from "../../src/renderer/views/servers/AddServerDialog";
import { installApi, renderWithProviders } from "./helpers";

const url = "https://fixture.invalid/mcp";
const parsed: ParsedServerInput = { kind: "url", name: "fixture", spec: { transport: "http", url } };
const parseInput = vi.fn<(input: string) => Promise<ParsedServerInput>>();
const add = vi.fn<(request: AddServerRequest) => Promise<AddServerResult>>();

function added(results: SyncSummary["results"] = []): AddServerResult {
  return {
    added: "fixture",
    sync: {
      gatewayUrl: "",
      imports: { imported: [], duplicates: [], skipped: [], conflicts: [], errors: [] },
      results,
      hasErrors: results.some(({ status }) => status === "ERROR")
    }
  };
}

function renderWizard(existingNames: string[] = []) {
  const onAdded = vi.fn();
  function Wizard() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open wizard</button>
        <AddServerDialog open={open} onClose={() => setOpen(false)} existingNames={existingNames} onAdded={onAdded} />
      </>
    );
  }
  renderWithProviders(<Wizard />, { navigation: false });
  return onAdded;
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function enter(name: string, value: string) {
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
}

function beginParse(value = url) {
  enter("URL or command", value);
  click("Continue");
}

function deferredParse() {
  let resolve!: (value: ParsedServerInput) => void;
  let reject!: (error: Error) => void;
  parseInput.mockReturnValueOnce(new Promise((res, rej) => { resolve = res; reject = rej; }));
  return { resolve, reject };
}

function beginManualRemote(name = "fixture") {
  click("Remote URL");
  enter("Name", name);
  enter("Server URL", url);
}

describe("Add server wizard refinements", () => {
  let api: ReturnType<typeof installApi>;

  beforeEach(() => {
    parseInput.mockReset().mockResolvedValue(parsed);
    add.mockReset().mockResolvedValue(added());
    api = installApi((mock) => Object.assign(mock.servers, { parseInput, add }));
  });

  it("#16 rejects a duplicate manual name after backing out of an explicit force parse", async () => {
    parseInput.mockResolvedValueOnce({ ...parsed, kind: "client-command", force: true });
    renderWizard(["fixture"]);
    beginParse("mcpx add --force fixture " + url);
    await screen.findByRole("dialog", { name: "Check the details" });
    expect(add).not.toHaveBeenCalled();
    click("Back");
    beginManualRemote();
    await act(async () => { click("Add server"); });
    expect(add).not.toHaveBeenCalled();
    expect(screen.getByText('A server named "fixture" already exists.')).toBeInTheDocument();
  });

  it("keeps explicit force and the callback behind details confirmation", async () => {
    parseInput.mockResolvedValueOnce({ ...parsed, kind: "client-command", force: true });
    const onAdded = renderWizard(["fixture"]);
    beginParse("mcpx add --force fixture " + url);
    await screen.findByRole("dialog", { name: "Check the details" });
    expect(add).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
    enter("Name", "fixture");
    click("Add server");
    await screen.findByRole("button", { name: "Done" });
    expect(add).toHaveBeenCalledExactlyOnceWith({ name: "fixture", spec: parsed.spec, secrets: {}, force: true });
    expect(onAdded).toHaveBeenCalledExactlyOnceWith("fixture");
  });

  it("#17 keeps a manual command when a pending HTTP parse succeeds", async () => {
    const first = deferredParse();
    renderWizard();
    beginParse();
    click("Local command");
    enter("Command", "fixture-command");
    await act(async () => { first.resolve(parsed); });
    expect(screen.getByRole("textbox", { name: "Command" })).toHaveValue("fixture-command");
    expect(screen.queryByRole("textbox", { name: "Server URL" })).not.toBeInTheDocument();
    expect(add).not.toHaveBeenCalled();
  });

  it("#17 ignores an obsolete rejection after closing and reopening", async () => {
    const first = deferredParse();
    renderWizard();
    beginParse();
    click("Cancel");
    click("Open wizard");
    await act(async () => { first.reject(new Error("Obsolete parse failure")); });
    expect(screen.getByRole("dialog", { name: "Add a server" })).toBeInTheDocument();
    expect(screen.queryByText("Obsolete parse failure")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
  });

  it("#17 leaves changed input on the source step when its old parse succeeds", async () => {
    const first = deferredParse();
    renderWizard();
    beginParse();
    const nextUrl = "https://next.fixture.invalid/mcp";
    enter("URL or command", nextUrl);
    await act(async () => { first.resolve(parsed); });
    expect(screen.getByRole("textbox", { name: "URL or command" })).toHaveValue(nextUrl);
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
  });

  it("#17 ignores old input and keeps the newer parse pending until it completes", async () => {
    const first = deferredParse();
    const latest = deferredParse();
    renderWizard();
    beginParse();
    const nextUrl = "https://next.fixture.invalid/mcp";
    enter("URL or command", nextUrl);
    fireEvent.submit(screen.getByRole("textbox", { name: "URL or command" }).closest("form")!);
    await act(async () => { first.reject(new Error("Old input failed")); });
    expect(screen.queryByText("Old input failed")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    await act(async () => { latest.resolve({ ...parsed, name: "next", spec: { transport: "http", url: nextUrl } }); });
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("next");
    expect(screen.getByRole("textbox", { name: "Server URL" })).toHaveValue(nextUrl);
  });

  it("#18 clears name validation on a fresh manual attempt", () => {
    renderWizard(["fixture"]);
    beginManualRemote();
    click("Add server");
    expect(screen.getByText('A server named "fixture" already exists.')).toBeInTheDocument();
    click("Back");
    click("Local command");
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("");
    expect(screen.queryByText('A server named "fixture" already exists.')).not.toBeInTheDocument();
    expect(add).not.toHaveBeenCalled();
  });

  it("#18 clears add failure on a fresh manual attempt", async () => {
    add.mockRejectedValueOnce(new Error("Fixture save failed"));
    renderWizard();
    beginManualRemote();
    click("Add server");
    expect(await screen.findByText("Fixture save failed")).toBeInTheDocument();
    click("Back");
    click("Local command");
    expect(screen.queryByText("Fixture save failed")).not.toBeInTheDocument();
    expect(add).toHaveBeenCalledTimes(1);
  });

  it.each([
    { mode: "Remote URL", fields: { "Server URL": url, "Header name 1": "X-Fixture" }, binding: "header", key: "X-Fixture" },
    { mode: "Local command", fields: { Command: "fixture-command", Arguments: "fixture-arg", "Working folder": "/fixture", "Variable name 1": "FIXTURE" }, binding: "variable", key: "FIXTURE" }
  ])("M14 SRV-01 locks $mode and its bindings until a failed save settles", async ({ mode, fields, binding, key }) => {
    let rejectAdd!: (error: Error) => void;
    add.mockReturnValueOnce(new Promise((_, reject) => { rejectAdd = reject; }));
    const onAdded = renderWizard();
    click(mode);
    enter("Name", "fixture");
    click(`Add ${binding}`);
    for (const [label, value] of Object.entries(fields)) enter(label, value);
    const valueField = screen.getByLabelText(`Value for ${key}`);
    fireEvent.change(valueField, { target: { value: "fixture-value" } });
    click("Add server");

    for (const label of Object.keys(fields)) expect(screen.getByRole("textbox", { name: label })).toBeDisabled();
    expect(valueField).toBeDisabled();
    expect(screen.getByRole("button", { name: `Store ${key} as a secret` })).toBeDisabled();
    expect(screen.getByRole("button", { name: `Remove ${key}` })).toBeDisabled();
    expect(screen.getByRole("button", { name: `Add ${binding}` })).toBeDisabled();
    await act(async () => { rejectAdd(new Error("Fixture save failed")); });

    expect(screen.getByText("Fixture save failed")).toBeInTheDocument();
    for (const [label, value] of Object.entries(fields)) {
      const field = screen.getByRole("textbox", { name: label });
      expect(field).toBeEnabled();
      expect(field).toHaveValue(value);
      enter(label, "new value");
      expect(field).toHaveValue("new value");
    }
    expect(valueField).toBeEnabled();
    expect(valueField).toHaveValue("fixture-value");
    expect(add).toHaveBeenCalledTimes(1);
    expect(onAdded).not.toHaveBeenCalled();
  });

  it("M15 SRV-02 keeps edited details for identical source and reparses changed source", async () => {
    const nextUrl = "https://next.fixture.invalid/mcp";
    const editedUrl = "https://edited.fixture.invalid/mcp";
    parseInput.mockResolvedValueOnce({
      ...parsed,
      spec: { transport: "http", url, headers: { "X-Fixture": "original" } }
    }).mockResolvedValueOnce({
      ...parsed, name: "next", spec: { transport: "http", url: nextUrl, headers: { "X-Next": "next" } }
    });
    renderWizard();
    beginParse();
    await screen.findByRole("dialog", { name: "Check the details" });
    enter("Name", "edited");
    enter("Server URL", editedUrl);
    fireEvent.change(screen.getByLabelText("Value for X-Fixture"), { target: { value: "edited binding" } });
    click("Back");
    click("Continue");

    expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("edited");
    expect(screen.getByRole("textbox", { name: "Server URL" })).toHaveValue(editedUrl);
    expect(screen.getByLabelText("Value for X-Fixture")).toHaveValue("edited binding");
    expect(parseInput.mock.calls).toEqual([[url]]);

    click("Back");
    beginParse(nextUrl);
    expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("next");
    expect(screen.getByRole("textbox", { name: "Server URL" })).toHaveValue(nextUrl);
    expect(screen.getByLabelText("Value for X-Next")).toHaveValue("next");
    expect(screen.queryByLabelText("Value for X-Fixture")).not.toBeInTheDocument();
    expect(parseInput.mock.calls).toEqual([[url], [nextUrl]]);
    expect(add).not.toHaveBeenCalled();
  });

  it.each(["manual setup", "Add another", "reopen"])("M15 SRV-02 reparses the same text after %s", async (restart) => {
    renderWizard();
    beginParse();
    await screen.findByRole("dialog", { name: "Check the details" });
    enter("Name", "edited");
    if (restart === "Add another") {
      click("Add server");
      await screen.findByRole("dialog", { name: "edited was saved" });
      click("Add another");
    } else {
      click("Back");
      if (restart === "manual setup") {
        click("Local command");
        click("Back");
      } else {
        click("Cancel");
        click("Open wizard");
      }
    }
    beginParse();
    expect(await screen.findByRole("textbox", { name: "Name" })).toHaveValue("fixture");
    expect(parseInput.mock.calls).toEqual([[url], [url]]);
  });

  const synced = { clientId: "codex", status: "SYNCED" } as const;
  const failed = { clientId: "cursor", status: "ERROR", message: "Fixture app update failed" } as const;
  const skipped = { clientId: "kiro", status: "SKIPPED", reason: "not-installed" } as const;

  it("M16 SRV-04 pairs each app with fixed feedback and hides raw failure data", async () => {
    const firstSecret = "INERT_FIRST_SECRET";
    const firstUrl = "https://first-error.invalid/private";
    const secondSecret = "INERT_SECOND_SECRET";
    const secondUrl = "https://second-error.invalid/private";
    add.mockResolvedValueOnce(added([
      synced,
      { ...failed, message: `${firstSecret} ${firstUrl}` },
      { clientId: `cline@${secondUrl}`, status: "ERROR", message: `${secondSecret} ${secondUrl}` },
      { clientId: "vscode", status: "UNSUPPORTED_HTTP" },
      { clientId: "constructor", status: "ERROR" },
      skipped
    ]));
    renderWizard();
    beginManualRemote();
    click("Add server");
    const dialog = await screen.findByRole("dialog", { name: "fixture was partially synced" });
    const done = within(dialog);
    for (const marker of [firstSecret, firstUrl, secondSecret, secondUrl]) {
      expect.soft(dialog).not.toHaveTextContent(marker);
    }
    expect(done.getByText("Available in Codex.")).toBeInTheDocument();
    expect(done.getAllByRole("status").map((warning) => warning.textContent)).toEqual([
      "Couldn't update CursorThe server configuration update failed.",
      "Couldn't update ClineThe server configuration update failed.",
      "Couldn't update VS CodeThis app doesn't support MCP over HTTP.",
      "Couldn't update an appThe server configuration update failed."
    ]);
    expect(done.queryByText(/Kiro/)).not.toBeInTheDocument();
    expect(add).toHaveBeenCalledTimes(1);
    expect(api.status.syncAll).not.toHaveBeenCalled();
    for (const action of Object.values(api.auth)) expect(action).not.toHaveBeenCalled();
  });

  it.each([
    { scenario: "direct completion", authRequired: false },
    { scenario: "post-add sign-in", authRequired: true }
  ])("#19 keeps the submitted name through $scenario after a pending edit", async ({ authRequired }) => {
    let resolveAdd!: (result: AddServerResult) => void;
    add.mockReturnValueOnce(new Promise((resolve) => { resolveAdd = resolve; }));
    const onAdded = renderWizard();
    beginManualRemote("  alpha  ");
    click("Add server");
    expect(add).toHaveBeenCalledExactlyOnceWith({ name: "alpha", spec: parsed.spec, secrets: {}, force: false });
    expect(onAdded).not.toHaveBeenCalled();

    enter("Name", "beta");
    await act(async () => { resolveAdd({ ...added(), added: "alpha", authRequired, oauthSupport: "supported" }); });
    expect(onAdded).toHaveBeenCalledExactlyOnceWith("alpha");

    if (authRequired) {
      const signIn = screen.getByRole("dialog", { name: "Sign in to alpha" });
      fireEvent.click(within(signIn).getByRole("button", { name: "Sign in with browser" }));
      expect(await screen.findByText("No apps were updated. You're signed in.")).toBeInTheDocument();
      expect(api.auth.startOAuth).toHaveBeenCalledExactlyOnceWith("alpha");
    }
    expect(screen.getByRole("dialog", { name: "alpha was saved" })).toBeInTheDocument();
  });

  it.each([
    { scenario: "all errors", results: [failed], title: "fixture was saved", available: false, warning: true },
    { scenario: "no results", results: [], title: "fixture was saved", available: false, warning: false },
    { scenario: "mixed results", results: [synced, failed, skipped], title: "fixture was partially synced", available: true, warning: true },
    { scenario: "successful sync", results: [synced], title: "fixture is ready", available: true, warning: false }
  ])("#19 reports $scenario using the returned app outcomes", async ({ results, title, available, warning }) => {
    add.mockResolvedValueOnce(added(results));
    renderWizard();
    beginManualRemote();
    click("Add server");
    const done = within(await screen.findByRole("dialog", { name: title }));
    if (available) {
      expect(done.getByText("Available in Codex.")).toBeInTheDocument();
      expect(done.getByText(/Restart an app/)).toBeInTheDocument();
    } else {
      expect(done.getByText("No apps were updated.")).toBeInTheDocument();
      expect(done.queryByText(/Available in|Restart an app/)).not.toBeInTheDocument();
    }
    if (warning) {
      expect(done.getByText("Couldn't update Cursor")).toBeInTheDocument();
      expect(done.getByText("The server configuration update failed.")).toBeInTheDocument();
    } else {
      expect(done.queryByText(/Couldn't update/)).not.toBeInTheDocument();
    }
    expect(done.queryByText(/Kiro|Available in.*Cursor/)).not.toBeInTheDocument();
  });
});
