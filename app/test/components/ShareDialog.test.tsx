import { beforeEach, describe, expect, it } from "vitest";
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
