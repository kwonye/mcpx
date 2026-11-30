import { act, cleanup, fireEvent, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider, useToast } from "../../src/renderer/components/ui/Toast";

function setup() {
  const { result } = renderHook(useToast, {
    wrapper: ({ children }) => (
      <ToastProvider>
        <button>Outside</button>
        {children}
      </ToastProvider>
    )
  });
  return result.current;
}

function advance(ms: number) {
  act(() => vi.advanceTimersByTime(ms));
}

describe("Toast", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("WS-16 retains an error through a burst of later transient notices", () => {
    const toast = setup();
    act(() => {
      toast.error("Project failed");
      toast.success("Project added");
      toast.info("Catalog checked");
      toast.success("Skill saved");
      toast.success("Source refreshed");
    });

    expect(screen.getByRole("alert").textContent).toBe("Project failed");
    expect(screen.getAllByRole("status").map((item) => item.textContent))
      .toEqual(["Catalog checked", "Skill saved", "Source refreshed"]);
    advance(4000);
    expect(screen.queryAllByRole("status")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification: Project failed" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("WS-16 maintains the four-toast cap when every slot contains an error", () => {
    const toast = setup();
    act(() => {
      for (let i = 1; i <= 4; i++) toast.error(`Failure ${i}`);
      toast.success("Project added");
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getAllByRole("alert").map((item) => item.textContent))
      .toEqual(["Failure 1", "Failure 2", "Failure 3", "Failure 4"]);

    act(() => toast.error("Failure 5"));
    expect(screen.getAllByRole("alert").map((item) => item.textContent))
      .toEqual(["Failure 2", "Failure 3", "Failure 4", "Failure 5"]);
  });

  it("WS-16 keeps the four latest notices during transient-only bursts", () => {
    const toast = setup();
    act(() => {
      for (let i = 1; i <= 5; i++) toast.info(`Notice ${i}`);
    });
    expect(screen.getAllByRole("status").map((item) => item.textContent))
      .toEqual(["Notice 2", "Notice 3", "Notice 4", "Notice 5"]);
  });

  it("WS-20 preserves focus while reading and expires after focus leaves", () => {
    const toast = setup();
    const outside = screen.getByRole("button", { name: "Outside" });
    act(() => outside.focus());
    act(() => toast.success("Project added"));
    expect(document.activeElement).toBe(outside);

    advance(1000);
    const dismiss = screen.getByRole("status").querySelector("button")!;
    act(() => dismiss.focus());
    advance(5000);
    expect(document.activeElement).toBe(dismiss);
    expect(screen.getByRole("status").textContent).toBe("Project added");

    act(() => outside.focus());
    advance(2999);
    expect(screen.getByRole("status").textContent).toBe("Project added");
    advance(1);
    expect(screen.queryByRole("status")).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it("WS-20 waits for both pointer and focus to leave, in either order", () => {
    const toast = setup();
    const outside = screen.getByRole("button", { name: "Outside" });
    act(() => toast.info("Catalog checked"));
    const notice = screen.getByRole("status");
    const dismiss = notice.querySelector("button")!;
    fireEvent.pointerEnter(notice);
    advance(5000);
    expect(screen.getByRole("status")).toBe(notice);

    act(() => dismiss.focus());
    act(() => outside.focus());
    advance(5000);
    expect(screen.getByRole("status")).toBe(notice);

    act(() => dismiss.focus());
    fireEvent.pointerLeave(notice);
    advance(5000);
    expect(screen.getByRole("status")).toBe(notice);

    act(() => outside.focus());
    advance(4000);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("WS-20 keeps the original deadline when a later toast arrives", () => {
    const toast = setup();
    act(() => toast.success("Project added"));
    advance(3000);
    act(() => toast.info("Catalog checked"));
    advance(1000);
    expect(screen.getAllByRole("status").map((item) => item.textContent))
      .toEqual(["Catalog checked"]);
    advance(3000);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("WS-22 names each dismiss button for its notification", () => {
    const toast = setup();
    act(() => {
      toast.success("Project added");
      toast.success("Skill saved");
    });

    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification: Skill saved" }));
    expect(screen.queryByText("Skill saved")).toBeNull();
    expect(screen.getByRole("button", { name: "Dismiss notification: Project added" })).toBeTruthy();
  });
});
