import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Operation } from "../../src/shared/ipc-contract";
import { ActivitySection } from "../../src/renderer/views/clients/ActivitySection";
import { ToastProvider } from "../../src/renderer/components/ui";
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

  it.each(["rolled back", "no longer undoable", "removed"] as const)("A1 closes a pending Undo when the selected operation is %s", (change) => {
    const original = operations(2);
    const [selected, other] = original;
    const refreshed: Operation[] = change === "removed" ? [other] : [
      { ...selected, phase: change === "rolled back" ? "rolled-back" : selected.phase, undoable: change !== "no longer undoable" },
      other
    ];
    const activity = (entries: Operation[]) => <ToastProvider><ActivitySection operations={entries} /></ToastProvider>;
    const { rerender } = render(activity(original));
    fireEvent.click(screen.getAllByRole("button", { name: "Undo", exact: true })[0]);
    expect(screen.getByRole("alertdialog", { name: "Undo this change?" })).toBeVisible();

    rerender(activity(refreshed));
    expect(api.management.rollback).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Undo", exact: true })).toHaveLength(1);

    rerender(activity(original));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(api.management.rollback).not.toHaveBeenCalled();
  });

  it("A2 shows older eligible Recover actions once in either view", () => {
    const entries = operations(12).map((operation, index): Operation => ({
      ...operation,
      phase: [2, 9, 10].includes(index) ? "recovery-required" : "complete",
      undoable: [2, 9, 11].includes(index)
    }));
    renderWithProviders(<ActivitySection operations={entries.reverse()} />);
    const list = screen.getByRole("list", { name: "Recent activity" });
    const recover = within(list).getAllByRole("button", { name: "Recover" });
    expect(recover).toHaveLength(2);
    expect(recover[0]).toHaveAccessibleDescription(/^Operation 3 /);
    expect(recover[1]).toHaveAccessibleDescription(/^Operation 10 /);
    expect(within(list).getAllByRole("listitem")).toHaveLength(9);
    expect(within(list).queryByText("Operation 11")).not.toBeInTheDocument();
    expect(within(list).queryByText("Operation 12")).not.toBeInTheDocument();

    fireEvent.click(recover[1]);
    const dialog = screen.getByRole("alertdialog", { name: "Recover this change?" });
    expect(within(dialog).getByText("Operation 10")).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.management.rollback).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Show all 12" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(12);
    expect(within(list).getAllByText("Operation 10")).toHaveLength(1);
    expect(within(list).getAllByRole("button", { name: "Recover" })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(within(list).getAllByText("Operation 10")).toHaveLength(1);
  });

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

  it("keeps an older applying operation in order until it completes", async () => {
    const entries = operations(9).map((operation, index): Operation => ({
      ...operation,
      label: `Operation ${index + 1}`,
      phase: index === 8 ? "applying" : "complete",
      progress: index === 8 ? 0.5 : 1,
      undoable: index === 8
    }));
    const activity = (operations: Operation[]) => <ToastProvider><ActivitySection operations={operations} /></ToastProvider>;
    const { rerender } = render(activity([...entries].reverse()));
    const list = screen.getByRole("list", { name: "Recent activity" });
    expect(within(list).getAllByRole("listitem").map((row) => row.querySelector(".ui-row__title")?.textContent))
      .toEqual(entries.map(({ label }) => label));
    expect(within(list).getByRole("progressbar", { name: "Operation 9 progress" })).toHaveAttribute("value", "0.5");
    expect(screen.queryByRole("button", { name: /show all/i })).not.toBeInTheDocument();

    rerender(activity([...entries.slice(0, 8), { ...entries[8], phase: "complete", progress: 1 }]));
    expect(within(list).getAllByRole("listitem")).toHaveLength(8);
    expect(within(list).queryByText("Operation 9")).not.toBeInTheDocument();
    expect(within(list).queryByRole("progressbar")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show all 9" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo", exact: true }));
    const dialog = screen.getByRole("alertdialog", { name: "Undo this change?" });
    expect(within(dialog).getByText("Operation 9")).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Undo", exact: true }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(api.management.rollback).toHaveBeenCalledExactlyOnceWith("op-8");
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
