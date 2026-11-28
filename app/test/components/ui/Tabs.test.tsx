import "@testing-library/jest-dom/vitest";
import { describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { Tabs } from "../../../src/renderer/components/ui";

function Harness() {
  const [value, setValue] = useState<"a" | "b" | "c">("a");
  return (
    <Tabs label="Add-ons" value={value} onChange={setValue} items={[{ id: "a", label: "Installed", count: 3 }, { id: "b", label: "Discover" }, { id: "c", label: "Skills" }]}>
      <p>Panel {value}</p>
    </Tabs>
  );
}

describe("Tabs", () => {
  it("associates each tab with a distinct panel and only exposes the selected panel", () => {
    render(<Harness />);
    expect(screen.getByRole("tablist", { name: "Add-ons" })).toBeInTheDocument();
    const tabs = screen.getAllByRole("tab");
    const panelIds = tabs.map((tab) => tab.getAttribute("aria-controls"));
    expect(new Set(panelIds).size).toBe(tabs.length);
    tabs.forEach((tab, index) => {
      const panel = document.getElementById(panelIds[index]!);
      expect(panel).toHaveAttribute("aria-labelledby", tab.id);
      if (index > 0) expect(panel).toHaveAttribute("hidden");
    });
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    const panel = screen.getByRole("tabpanel", { name: /Installed/ });
    expect(panel).toHaveTextContent("Panel a");
    expect(panel).toHaveAttribute("tabindex", "0");
  });

  it("switches on click", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("tab", { name: "Discover" }));
    expect(screen.getByRole("tabpanel", { name: "Discover" })).toHaveTextContent("Panel b");
    expect(screen.queryByText("Panel a")).not.toBeInTheDocument();
  });

  it("moves focus without changing selection and restores the selected tab as the entry point", () => {
    render(<Harness />);
    const first = screen.getByRole("tab", { name: /Installed/ });
    const middle = screen.getByRole("tab", { name: "Discover" });
    const last = screen.getByRole("tab", { name: "Skills" });
    act(() => first.focus());

    fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(last).toHaveFocus();
    expect(last).toHaveAttribute("tabindex", "0");
    expect(first).toHaveAttribute("tabindex", "-1");
    expect(first).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(last, { key: "ArrowLeft" });
    expect(middle).toHaveFocus();
    fireEvent.keyDown(middle, { key: "Home" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "End" });
    expect(last).toHaveFocus();

    const panel = screen.getByRole("tabpanel", { name: /Installed/ });
    act(() => panel.focus());
    expect(panel).toHaveFocus();
    expect(first).toHaveAttribute("tabindex", "0");
    expect(last).toHaveAttribute("tabindex", "-1");
  });
});
