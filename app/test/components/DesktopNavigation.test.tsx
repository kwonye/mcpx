import { beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "../../src/renderer/App";
import { installApi, server, statusReport, type TestApi } from "./helpers";

describe("Desktop navigation", () => {
  let api: TestApi;
  beforeEach(() => {
    api = installApi((mock) => {
      mock.status.get.mockResolvedValue(statusReport({
        servers: [server("example"), server("example-2")],
        projects: { "/studio": { name: "studio", path: "/studio", disabledServers: [] } }
      }));
    });
  });

  it("opens a matching server with the keyboard and leaves dialog keys alone", async () => {
    render(<App />);
    await screen.findByRole("list", { name: "Servers" });
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const search = screen.getByRole("combobox");
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: "EXAMPLE" } });
    fireEvent.keyDown(search, { key: "ArrowUp" });
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("example-2");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.getByRole("heading", { name: "example-2" })).toBeVisible();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "f", metaKey: true });
    expect(screen.getByRole("searchbox")).toHaveFocus();
    fireEvent.keyDown(window, { key: "n", metaKey: true });
    fireEvent.keyDown(window, { key: "2", metaKey: true });
    expect(screen.getByRole("dialog", { name: "Add a server" })).toBeVisible();
    expect(api.management.snapshot).not.toHaveBeenCalled();
    expect(api.status.get).toHaveBeenCalledTimes(1);
    expect(api.telemetry.status).toHaveBeenCalledTimes(1);
  });

  it("can jump from another section to a specific project on Windows", async () => {
    api.platform = "win32";
    render(<App />);
    await screen.findByRole("list", { name: "Servers" });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.click(screen.getByRole("option", { name: /studio/ }));
    expect(screen.getByRole("heading", { name: "studio" })).toBeVisible();
    expect(api.settings.update).toHaveBeenCalledWith({ activeTab: "projects" });
  });

  it("guards an unsaved skill across shortcuts and sidebar clicks", async () => {
    api.skills.list.mockResolvedValue([{ id: "notes", content: "original", source: "authored" }]);
    render(<App />);
    fireEvent.keyDown(window, { key: "3", metaKey: true });
    fireEvent.click(await screen.findByRole("tab", { name: /Skills/ }));
    const editor = await screen.findByRole("textbox", { name: "Contents of notes" });
    fireEvent.change(editor, { target: { value: "draft" } });
    fireEvent.keyDown(window, { key: "n", metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(editor).toHaveValue("draft");
    fireEvent.click(within(screen.getByRole("navigation")).getByRole("button", { name: "Servers" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(await screen.findByRole("list", { name: "Servers" })).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a tray selection even when tab restoration arrives later", async () => {
    let navigate!: Parameters<typeof window.mcpx.app.onNavigate>[0];
    let restore!: (settings: Awaited<ReturnType<typeof api.settings.get>>) => void;
    api.app.onNavigate.mockImplementation((listener: typeof navigate) => {
      navigate = listener;
      return () => {};
    });
    api.settings.get.mockReturnValue(new Promise((resolve) => { restore = resolve; }));
    render(<App />);
    await waitFor(() => expect(navigate).toBeDefined());
    act(() => navigate({ route: "servers", serverName: "example" }));
    await act(async () => restore({ startOnLoginEnabled: true, autoUpdateEnabled: false, errorNotificationsEnabled: false, activeTab: "settings" }));
    expect(await screen.findByRole("heading", { name: "example" })).toBeVisible();
  });
});
