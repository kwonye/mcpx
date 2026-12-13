import "@testing-library/jest-dom/vitest";
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FOCUS_REFETCH_THROTTLE_MS, invalidate, resetQueryCache, useQuery } from "../../src/renderer/lib/query";

function Harness({ queryKey, fetcher, enabled = true }: { queryKey: string; fetcher: () => Promise<string>; enabled?: boolean }) {
  const state = useQuery(queryKey, fetcher, { enabled });
  return <span data-testid="value">{state.data ?? "none"}</span>;
}

describe("query cache", () => {
  afterEach(() => {
    resetQueryCache();
    vi.restoreAllMocks();
  });

  it("deduplicates invalidate calls onto an in-flight fetch", async () => {
    let resolveFirst!: (value: string) => void;
    const fetcher = vi.fn(() => new Promise<string>((resolve) => {
      resolveFirst = resolve;
    }));

    const { getByTestId } = render(<Harness queryKey="k1" fetcher={fetcher} />);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    const inv = invalidate("k1");
    expect(fetcher).toHaveBeenCalledTimes(1);

    resolveFirst("settled");
    await act(async () => {
      await inv;
    });

    await waitFor(() => expect(getByTestId("value")).toHaveTextContent("settled"));
  });

  it("does not refetch disabled queries on window focus", async () => {
    const fetcher = vi.fn(async () => "ok");
    const dateNow = vi.spyOn(Date, "now");
    dateNow.mockReturnValue(1_000);

    const { rerender } = render(<Harness queryKey="k2" fetcher={fetcher} enabled />);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    rerender(<Harness queryKey="k2" fetcher={fetcher} enabled={false} />);
    dateNow.mockReturnValue(1_000 + FOCUS_REFETCH_THROTTLE_MS + 5_000);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
