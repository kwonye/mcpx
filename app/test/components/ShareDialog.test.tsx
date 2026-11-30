import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ShareImportResult } from "../../src/shared/ipc-contract";
import { ShareDialog } from "../../src/renderer/views/addons/ShareDialog";
import { installApi, type TestApi } from "./helpers";

const folderA = "/fixture/share-a";
const folderB = "/fixture/share-b";
const exportFolder = "/fixture/share-export";
const lockedPreview = { locked: true, dryRun: true };

function preview(overrides: Partial<ShareImportResult> = {}): ShareImportResult {
  return { importedSkills: [], importedPlugins: [], importedServers: [], missingInputs: [], ...overrides };
}

function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name }));
}

describe("ShareDialog", () => {
  let api: TestApi;

  beforeEach(() => {
    api = installApi();
  });

  describe("WS-31 import focus", () => {
    beforeEach(() => {
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      api.app.selectDirectory.mockResolvedValueOnce(folderA);
    });

    afterEach(() => vi.restoreAllMocks());

    function activate(name: string | RegExp) {
      const button = screen.getByRole("button", { name });
      button.focus();
      fireEvent.click(button, { detail: 0 });
    }

    it("focuses the empty review heading and keeps Tab wrapping in the dialog", async () => {
      api.share.import.mockResolvedValueOnce(preview());
      render(<><button>Dashboard control</button><ShareDialog open onClose={() => {}} /></>);

      activate(/^Import from a folder/);
      const review = within(await screen.findByRole("dialog", { name: "Review import" }));
      expect.soft(review.getByRole("heading", { name: "Review import" })).toHaveFocus();
      const close = review.getByRole("button", { name: "Close" });
      const confirm = review.getByRole("button", { name: "Import" });
      confirm.focus();
      expect(fireEvent.keyDown(confirm, { key: "Tab" })).toBe(false);
      expect(close).toHaveFocus();
      expect(fireEvent.keyDown(close, { key: "Tab", shiftKey: true })).toBe(false);
      expect(confirm).toHaveFocus();
      expect(api.share.import).toHaveBeenCalledExactlyOnceWith(folderA, lockedPreview);
      expect(api.share.export).not.toHaveBeenCalled();
    });

    it("returns from Back to the import choice without confirming", async () => {
      api.share.import.mockResolvedValueOnce(preview());
      render(<ShareDialog open onClose={() => {}} />);

      activate(/^Import from a folder/);
      await screen.findByRole("dialog", { name: "Review import" });
      activate("Back");
      expect.soft(screen.getByRole("button", { name: /^Import from a folder/ })).toHaveFocus();
      expect(api.share.import).toHaveBeenCalledExactlyOnceWith(folderA, lockedPreview);
    });

    it("focuses Done only after explicit confirmation succeeds in the mock", async () => {
      const confirmation = Promise.withResolvers<ShareImportResult>();
      api.share.import.mockResolvedValueOnce(preview()).mockImplementationOnce(() => confirmation.promise);
      render(<ShareDialog open onClose={() => {}} />);

      activate(/^Import from a folder/);
      await screen.findByRole("dialog", { name: "Review import" });
      expect(api.share.import).toHaveBeenCalledExactlyOnceWith(folderA, lockedPreview);
      activate("Import");
      expect(screen.queryByRole("button", { name: "Done" })).not.toBeInTheDocument();
      await act(async () => confirmation.resolve(preview({ importedSkills: ["fixture-skill"] })));
      expect.soft(screen.getByRole("button", { name: "Done" })).toHaveFocus();
      expect(api.share.import.mock.calls).toEqual([
        [folderA, lockedPreview], [folderA, { locked: true, inputs: {} }]
      ]);
    });

    it.each(["inactive", "focus moved", "focus moved then blurred", "unmounted"] as const)(
      "leaves focus alone when the pending preview completes with the dialog %s",
      async (condition) => {
        const result = Promise.withResolvers<ShareImportResult>();
        api.share.import.mockImplementationOnce(() => result.promise);
        const onClose = () => {};
        const renderFixture = (open: boolean) => <><button>Outside</button><ShareDialog open={open} onClose={onClose} /></>;
        const { rerender } = render(renderFixture(true));
        activate(/^Import from a folder/);
        await waitFor(() => expect(api.share.import).toHaveBeenCalledExactlyOnceWith(folderA, lockedPreview));

        const outside = screen.getByRole("button", { name: "Outside" });
        if (condition === "inactive") vi.mocked(document.hasFocus).mockReturnValue(false);
        if (condition === "unmounted") rerender(renderFixture(false));
        if (condition !== "inactive") outside.focus();
        if (condition === "focus moved then blurred") outside.blur();
        await act(async () => result.resolve(preview()));

        if (condition === "unmounted") expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        else expect(screen.getByRole("heading", { name: "Review import" })).not.toHaveFocus();
        if (condition === "focus moved" || condition === "unmounted") expect(outside).toHaveFocus();
        else expect(document.body).toHaveFocus();
        expect(api.share.import).toHaveBeenCalledExactlyOnceWith(folderA, lockedPreview);
      }
    );

    it.each(["cancelled", "failed"] as const)("stays on the choice after a %s preview attempt", async (outcome) => {
      if (outcome === "cancelled") api.app.selectDirectory.mockReset().mockResolvedValueOnce(null);
      else api.share.import.mockRejectedValueOnce(new Error("Fixture preview failed"));
      render(<ShareDialog open onClose={() => {}} />);

      activate(/^Import from a folder/);
      await waitFor(() => expect(screen.getByRole("button", { name: /^Import from a folder/ })).toBeEnabled());
      expect(screen.getByRole("dialog", { name: "Import or export your environment" })).toBeInTheDocument();
      expect(api.share.import.mock.calls).toEqual(outcome === "cancelled" ? [] : [[folderA, lockedPreview]]);
    });
  });

  it("#28 scopes values and validation to the current locked folder review", async () => {
    api.app.selectDirectory.mockResolvedValueOnce(folderA).mockResolvedValueOnce(folderB);
    api.share.import
      .mockResolvedValueOnce(preview({ missingInputs: ["FIELD_A", "COMMON"] }))
      .mockResolvedValueOnce(preview({ missingInputs: ["COMMON"] }))
      .mockResolvedValueOnce(preview({ importedSkills: ["fixture-skill-b"] }));
    render(<ShareDialog open onClose={() => {}} />);

    click(/^Import from a folder/);
    const commonA = await screen.findByLabelText("COMMON");
    expect(commonA).toHaveAttribute("type", "password");
    click("Import");
    expect(commonA).toHaveAccessibleDescription("Required");
    expect(api.share.import).toHaveBeenCalledTimes(1);
    fireEvent.change(commonA, { target: { value: "invented-a-common" } });
    fireEvent.change(screen.getByLabelText("FIELD_A"), { target: { value: "invented-a-only" } });

    await waitFor(() => expect(screen.getByRole("button", { name: "Back" })).toBeEnabled());
    click("Back");
    click(/^Import from a folder/);
    const commonB = await screen.findByLabelText("COMMON");
    expect.soft(commonB).toHaveValue("");
    expect.soft(commonB).not.toHaveAccessibleDescription();
    expect(screen.queryByLabelText("FIELD_A")).not.toBeInTheDocument();
    fireEvent.change(commonB, { target: { value: "   " } });
    click("Import");
    expect(commonB).toHaveAccessibleDescription("Required");
    expect(api.share.import.mock.calls).toEqual([[folderA, lockedPreview], [folderB, lockedPreview]]);

    fireEvent.change(commonB, { target: { value: " invented-b-common " } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Import" })).toBeEnabled());
    click("Import");
    expect(await screen.findByText("Imported 1 skill.")).toBeInTheDocument();
    expect(api.share.import).toHaveBeenNthCalledWith(3, folderB, { locked: true, inputs: { COMMON: " invented-b-common " } });
    expect(api.share.import).toHaveBeenCalledTimes(3);
  });

  it("#29 lists the locked preview identities by kind before confirmation", async () => {
    api.app.selectDirectory.mockResolvedValueOnce(folderA);
    api.share.import.mockResolvedValueOnce(preview({
      importedSkills: ["fixture-skill-one", "fixture-skill-two"],
      importedPlugins: ["fixture-plugin"],
      importedServers: ["fixture-server"]
    }));
    render(<ShareDialog open onClose={() => {}} />);

    click(/^Import from a folder/);
    const review = within(await screen.findByRole("dialog", { name: "Review import" }));
    expect(review.getByText(/This will add 1 server, 1 plugin, 2 skills from/)).toHaveTextContent(folderA);
    expect(review.getByRole("button", { name: "Import" })).toBeEnabled();
    expect(api.share.import.mock.calls).toEqual([[folderA, lockedPreview]]);
    for (const [kind, ids] of [
      ["Servers", ["fixture-server"]],
      ["Plugins", ["fixture-plugin"]],
      ["Skills", ["fixture-skill-one", "fixture-skill-two"]]
    ] as const) {
      const items = within(review.getByRole("list", { name: kind })).getAllByRole("listitem");
      expect(items.map((item) => item.textContent)).toEqual(ids);
    }
  });

  it("#30 replaces a preview failure with only the current export outcome", async () => {
    const selection = Promise.withResolvers<string>();
    api.app.selectDirectory.mockResolvedValueOnce(folderA).mockImplementationOnce(() => selection.promise);
    api.share.import.mockRejectedValueOnce(new Error("Fixture lock mismatch"));
    render(<ShareDialog open onClose={() => {}} />);

    click(/^Import from a folder/);
    expect(await screen.findByText("Fixture lock mismatch")).toBeInTheDocument();
    click(/^Export to a folder/);
    expect(screen.getByRole("button", { name: /^Exporting…/ })).toBeDisabled();
    expect.soft(screen.queryByText("Fixture lock mismatch")).not.toBeInTheDocument();
    await act(async () => selection.resolve(exportFolder));
    expect(await screen.findByText(`Exported nothing to ${exportFolder}.`)).toBeInTheDocument();
    expect(screen.queryByText("Fixture lock mismatch")).not.toBeInTheDocument();
    expect(api.share.import.mock.calls).toEqual([[folderA, lockedPreview]]);
    expect(api.share.export).toHaveBeenCalledExactlyOnceWith(exportFolder);
  });

  it("#30 clears a failed confirmation on retry and discards its feedback on Back", async () => {
    const retry = Promise.withResolvers<ShareImportResult>();
    api.app.selectDirectory.mockResolvedValueOnce(folderA).mockResolvedValueOnce(folderB);
    api.share.import
      .mockResolvedValueOnce(preview())
      .mockRejectedValueOnce(new Error("First fixture import failed"))
      .mockImplementationOnce(() => retry.promise)
      .mockResolvedValueOnce(preview());
    render(<ShareDialog open onClose={() => {}} />);

    click(/^Import from a folder/);
    await screen.findByRole("dialog", { name: "Review import" });
    click("Import");
    expect(await screen.findByText("First fixture import failed")).toBeInTheDocument();
    click("Import");
    expect(screen.queryByText("First fixture import failed")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    await act(async () => retry.reject(new Error("Second fixture import failed")));
    expect(await screen.findByText("Second fixture import failed")).toBeInTheDocument();

    click("Back");
    expect.soft(screen.queryByText("Second fixture import failed")).not.toBeInTheDocument();
    click(/^Import from a folder/);
    await screen.findByRole("dialog", { name: "Review import" });
    expect(screen.queryByText("Second fixture import failed")).not.toBeInTheDocument();
    expect(api.share.import.mock.calls).toEqual([
      [folderA, lockedPreview],
      [folderA, { locked: true, inputs: {} }],
      [folderA, { locked: true, inputs: {} }],
      [folderB, lockedPreview]
    ]);
  });

  it.each(["success", "failure"] as const)("#30 ignores a previous dialog's late preview %s after reopening", async (outcome) => {
    const previous = Promise.withResolvers<ShareImportResult>();
    api.app.selectDirectory.mockResolvedValueOnce(folderA).mockResolvedValueOnce(exportFolder);
    api.share.import.mockImplementationOnce(() => previous.promise);
    const onClose = () => {};
    const { rerender } = render(<ShareDialog open onClose={onClose} />);

    click(/^Import from a folder/);
    await waitFor(() => expect(api.share.import).toHaveBeenCalledExactlyOnceWith(folderA, lockedPreview));
    expect(screen.getByRole("button", { name: /^Reading…/ })).toBeDisabled();
    rerender(<ShareDialog open={false} onClose={onClose} />);
    rerender(<ShareDialog open onClose={onClose} />);

    await act(async () => {
      if (outcome === "success") previous.resolve(preview({ importedSkills: ["old-fixture-skill"] }));
      else previous.reject(new Error("Previous fixture preview failed"));
    });
    expect(screen.getByRole("dialog", { name: "Import or export your environment" })).toBeInTheDocument();
    expect(screen.queryByText("Previous fixture preview failed")).not.toBeInTheDocument();
    click(/^Export to a folder/);
    expect(await screen.findByText(`Exported nothing to ${exportFolder}.`)).toBeInTheDocument();
    expect(api.share.export).toHaveBeenCalledExactlyOnceWith(exportFolder);
  });
});
