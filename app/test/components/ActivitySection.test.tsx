import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Operation } from "../../src/shared/ipc-contract";
import { ActivitySection } from "../../src/renderer/views/clients/ActivitySection";
import { installApi, renderWithProviders, type TestApi } from "./helpers";

let api: TestApi;

function operations(count: number): Operation[] {
  const now = Date.now();
  return Array.from({ length: count }, (_, index) => ({
    id: `op-${index}`,
    label: index < 2 ? "Moved one item from Cursor" : `Operation ${index + 1}`,
    phase: index === 2 ? "recovery-required" : "complete",
    startedAt: new Date(now - index * 86_400_000).toISOString(),
    updatedAt: "",
    progress: 1,
    undoable: index < 3
  }));
}

describe("Recent activity", () => {
  beforeEach(() => { api = installApi(); });

  it("exposes whether the full activity list is shown", () => {
    renderWithProviders(<ActivitySection operations={operations(10).reverse()} />);
    const list = screen.getByRole("list", { name: "Recent activity" });
    const disclosure = screen.getByRole("button", { name: "Show all 10" });
    const controls = disclosure.getAttribute("aria-controls");

    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById(controls!)).toContainElement(list);
    expect(within(list).getAllByRole("listitem")).toHaveLength(8);
    expect(screen.queryByText("Operation 10")).not.toBeInTheDocument();

    fireEvent.click(disclosure);
    expect(disclosure).toHaveAccessibleName("Show less");
    expect(disclosure).toHaveAttribute("aria-expanded", "true");
    expect(disclosure).toHaveAttribute("aria-controls", controls);
    expect(within(list).getAllByRole("listitem")).toHaveLength(10);
    expect(screen.getByText("Operation 10")).toBeInTheDocument();

    fireEvent.click(disclosure);
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    expect(within(list).getAllByRole("listitem")).toHaveLength(8);
  });

  it("identifies each same-named Undo in its confirmation and cancels without rolling back", () => {
    renderWithProviders(<ActivitySection operations={operations(3).reverse()} />);
    const [newer, older] = screen.getAllByRole("button", { name: "Undo", exact: true });
    expect(newer).toHaveAccessibleDescription("Moved one item from Cursor just now");
    expect(older).toHaveAccessibleDescription("Moved one item from Cursor yesterday");

    for (const [button, time] of [[older, "yesterday"], [newer, "just now"]] as const) {
      fireEvent.click(button);
      const dialog = screen.getByRole("alertdialog", { name: "Undo this change?" });
      expect(within(dialog).getByText("Moved one item from Cursor")).toBeVisible();
      expect(within(dialog).getByText(time)).toBeVisible();
      expect(dialog).toHaveAccessibleDescription(/The app settings it changed are restored\. Anything you edited since then is kept and reported as a conflict\./);
      expect(api.management.rollback).not.toHaveBeenCalled();

      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(dialog).not.toBeInTheDocument();
      expect(api.management.rollback).not.toHaveBeenCalled();
    }
  });

  it("identifies the selected recovery and rolls it back only after confirmation", async () => {
    renderWithProviders(<ActivitySection operations={operations(3)} />);
    const recover = screen.getByRole("button", { name: "Recover", exact: true });
    expect(recover).toHaveAccessibleDescription("Operation 3 2 days ago");
    fireEvent.click(recover);
    const dialog = screen.getByRole("alertdialog", { name: "Recover this change?" });
    expect(within(dialog).getByText("Operation 3")).toBeVisible();
    expect(within(dialog).getByText("2 days ago")).toBeVisible();
    expect(api.management.rollback).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Recover" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(api.management.rollback).toHaveBeenCalledExactlyOnceWith("op-2");
  });

  it("omits the time when the operation has no timestamp", () => {
    const [operation] = operations(1);
    renderWithProviders(<ActivitySection operations={[{ ...operation, startedAt: "" }]} />);
    fireEvent.click(screen.getByRole("button", { name: "Undo", exact: true }));
    const dialog = screen.getByRole("alertdialog", { name: "Undo this change?" });
    expect(within(dialog).getByText(operation.label)).toBeVisible();
    expect(dialog.querySelector("time")).toBeNull();
    expect(dialog).toHaveAccessibleDescription(/^Moved one item from Cursor The app settings/);
  });
});
