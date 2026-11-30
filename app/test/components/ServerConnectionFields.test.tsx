import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildServerViews } from "../../src/renderer/hooks/useServers";
import { EditServerDialog } from "../../src/renderer/views/servers/EditServerDialog";
import { installApi, renderWithProviders, type TestApi } from "./helpers";

let api: TestApi;

function edit(transport: "http" | "stdio") {
  const key = transport === "http" ? "X-Example" : "MODE";
  const spec = transport === "http"
    ? { transport, url: "http://localhost:8080/mcp", headers: { [key]: "original" } }
    : { transport, command: "fixture-command", args: ["--fixture"], cwd: "/fixture", env: { [key]: "original" } };
  const [server] = buildServerViews([{
    name: "fixture",
    enabled: true,
    transport,
    target: transport === "http" ? "http://localhost:8080/mcp" : "fixture-command",
    spec,
    authBindings: [{ kind: transport === "http" ? "header" : "env", key, value: "original" }],
    clients: []
  }], undefined, [], false, false);
  const close = vi.fn();
  renderWithProviders(<EditServerDialog server={server} onClose={close} />, { navigation: false });
  return { dialog: within(screen.getByRole("dialog")), close };
}

beforeEach(() => {
  api = installApi();
});

describe("pending Edit save", () => {
  it.each([
    { transport: "http", targetLabel: "Server URL", target: "https://example.invalid/mcp", key: "X-Example", add: "Add header", keyLabel: "Header name" },
    { transport: "stdio", targetLabel: "Command", target: "revised-fixture", key: "MODE", add: "Add variable", keyLabel: "Variable name" }
  ] as const)("locks $transport connection controls until a failed save settles", async ({ transport, targetLabel, target, key, add, keyLabel }) => {
    let rejectSave!: (error: Error) => void;
    api.servers.update.mockReturnValueOnce(new Promise((_, reject) => { rejectSave = reject; }));
    const { dialog, close } = edit(transport);
    const field = dialog.getByLabelText(targetLabel);
    const value = dialog.getByLabelText(`Value for ${key}`);
    const toggle = dialog.getByRole("button", { name: `Store ${key} as a secret` });
    const addRow = dialog.getByRole("button", { name: add });
    const save = dialog.getByRole("button", { name: "Save changes" });
    const controls = [field, value, toggle, addRow, dialog.getByLabelText(`${keyLabel} 1`), dialog.getByRole("button", { name: `Remove ${key}` })];
    if (transport === "stdio") controls.push(dialog.getByLabelText("Arguments"), dialog.getByLabelText("Working folder"));

    fireEvent.change(field, { target: { value: target } });
    fireEvent.change(value, { target: { value: "submitted-plain-value" } });
    save.focus();
    fireEvent.click(save);
    expect(api.servers.update).toHaveBeenCalledExactlyOnceWith("fixture", transport === "http"
      ? { transport, url: target, headers: { [key]: "submitted-plain-value" } }
      : { transport, command: target, args: ["--fixture"], cwd: "/fixture", env: { [key]: "submitted-plain-value" } }, {});
    expect(save).toBeDisabled();
    for (const control of controls) expect(control).toBeDisabled();
    field.focus();
    expect(field).not.toHaveFocus();
    value.focus();
    expect(value).not.toHaveFocus();
    fireEvent.click(addRow);
    expect(dialog.queryByLabelText(`${keyLabel} 2`)).toBeNull();
    fireEvent.submit(field.closest("form")!);
    expect(api.servers.update).toHaveBeenCalledOnce();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
    expect(field).toHaveValue(target);
    expect(value).toHaveValue("submitted-plain-value");

    await act(async () => rejectSave(new Error("Synthetic update failure")));
    expect(dialog.getByText("Synthetic update failure")).toBeVisible();
    for (const control of controls) expect(control).toBeEnabled();
    expect(field).toHaveValue(target);
    expect(value).toHaveValue("submitted-plain-value");
    fireEvent.change(value, { target: { value: "retried-plain-value" } });
    expect(value).toHaveValue("retried-plain-value");
    fireEvent.click(save);
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(api.servers.update).toHaveBeenLastCalledWith("fixture", transport === "http"
      ? { transport, url: target, headers: { [key]: "retried-plain-value" } }
      : { transport, command: target, args: ["--fixture"], cwd: "/fixture", env: { [key]: "retried-plain-value" } }, {});
  });
});

describe("binding validation accessibility", () => {
  it.each([
    { name: "missing name", key: "", value: "fixture", invalid: "key", message: "Add a header name." },
    { name: "duplicate name", key: "x-example", value: "fixture", invalid: "key", message: '"x-example" is listed twice.' },
    { name: "missing secret value", key: "X-New", value: "", invalid: "value", message: "Enter a value." }
  ])("describes a $name on the responsible input", ({ key, value, invalid, message }) => {
    const { dialog } = edit("http");
    fireEvent.click(dialog.getByRole("button", { name: "Add header" }));
    const keyInput = dialog.getByLabelText("Header name 2");
    fireEvent.change(keyInput, { target: { value: key } });
    const valueInput = dialog.getByLabelText(`Value for ${key || "header name 2"}`);
    fireEvent.change(valueInput, { target: { value } });
    fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));

    expect(api.servers.update).not.toHaveBeenCalled();
    expect(dialog.getByRole("alert")).toHaveTextContent(message);
    const [responsible, other] = invalid === "key" ? [keyInput, valueInput] : [valueInput, keyInput];
    expect(responsible).toHaveAttribute("aria-invalid", "true");
    expect(responsible).toHaveAccessibleDescription(message);
    expect(other).not.toHaveAttribute("aria-invalid");
    expect(other).not.toHaveAttribute("aria-describedby");
  });
});

describe("new binding focus", () => {
  it.each([
    { transport: "http", add: "Add header", keyLabel: "Header name" },
    { transport: "stdio", add: "Add variable", keyLabel: "Variable name" }
  ] as const)("moves focus from keyboard Add to each new $transport key", ({ transport, add, keyLabel }) => {
    const { dialog } = edit(transport);
    const addRow = dialog.getByRole("button", { name: add });
    for (const index of [2, 3]) {
      addRow.focus();
      expect(addRow).toHaveFocus();
      fireEvent.keyDown(addRow, { key: "Enter" });
      // jsdom does not synthesize the keyboard-generated button click.
      fireEvent.click(addRow, { detail: 0 });
      fireEvent.keyUp(addRow, { key: "Enter" });
      const input = dialog.getByLabelText(`${keyLabel} ${index}`);
      expect(input).toHaveFocus();
      fireEvent.change(document.activeElement!, { target: { value: `FIXTURE_${index}` } });
      expect(input).toHaveValue(`FIXTURE_${index}`);
    }
    expect(dialog.getByLabelText(`${keyLabel} 2`)).toHaveValue("FIXTURE_2");
  });
});
