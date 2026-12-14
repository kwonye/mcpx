import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOCUS_REFETCH_THROTTLE_MS, invalidate, invalidateAfterChange, publishQueryData, resetQueryCache, useQuery } from "../../src/renderer/lib/query";

describe("dashboard refreshes", () => {
  beforeEach(resetQueryCache);
  afterEach(() => vi.restoreAllMocks());

  it("defers changes to inactive tabs and keeps the last result while refreshing", async () => {
    const read = vi.fn(async () => "first");
    const useList = () => useQuery("list", read);
    const tab = renderHook(useList);
    await waitFor(() => expect(tab.result.current.data).toBe("first"));
    tab.unmount();
    read.mockResolvedValue("latest");
    await invalidate("list");
    expect(read).toHaveBeenCalledTimes(1);
    const reopened = renderHook(useList);
    expect(reopened.result.current.data).toBe("first");
    await waitFor(() => expect(reopened.result.current.data).toBe("latest"));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("skips disabled queries even on focus and explicit invalidation", async () => {
    const read = vi.fn(async () => 42);
    const tab = renderHook((enabled) => useQuery("counts", read, { enabled }), { initialProps: false });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await invalidate("counts");
    });
    expect(read).not.toHaveBeenCalled();
    tab.rerender(true);
    await waitFor(() => expect(tab.result.current.data).toBe(42));
  });

  it("refreshes an older tab when revisited without a window focus event", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    const read = vi.fn(async () => "ready");
    const useList = () => useQuery("list", read);
    const tab = renderHook(useList);
    await waitFor(() => expect(tab.result.current.data).toBe("ready"));
    tab.unmount();
    renderHook(useList).unmount();
    expect(read).toHaveBeenCalledTimes(1);
    now.mockReturnValue(1001 + FOCUS_REFETCH_THROTTLE_MS);
    await act(async () => { renderHook(useList); });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps a newer preference event when an earlier read completes", async () => {
    let finish!: (value: boolean) => void;
    const tab = renderHook(() => useQuery("consent", () => new Promise<boolean>((resolve) => { finish = resolve; })));
    act(() => publishQueryData("consent", false));
    await act(async () => finish(true));
    expect(tab.result.current.data).toBe(false);
    expect(tab.result.current.fetching).toBe(false);
  });

  it("coalesces hidden window changes into one read on reveal", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const read = vi.fn(async () => "ready");
    const tab = renderHook(() => useQuery("status", read));
    await waitFor(() => expect(tab.result.current.data).toBe("ready"));
    hidden.mockReturnValue(true);
    await act(async () => {
      await invalidate("status");
      await invalidate("status");
    });
    expect(read).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reconciles changes that arrived during a shared read", async () => {
    let finish!: (value: string) => void;
    const read = vi.fn(async () => "latest").mockReturnValueOnce(new Promise<string>((resolve) => { finish = resolve; }));
    const tab = renderHook(() => useQuery("status", read));
    renderHook(() => useQuery("status", read));
    await act(async () => {
      const updated = Promise.all([invalidateAfterChange("status"), invalidateAfterChange("status")]);
      finish("outdated");
      await updated;
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(tab.result.current.data).toBe("latest");
  });
});
