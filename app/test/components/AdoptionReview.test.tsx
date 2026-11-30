import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { AdoptionPlan } from "../../src/shared/ipc-contract";
import { useNavigation } from "../../src/renderer/shell/navigation";
import { ClientsView } from "../../src/renderer/views/clients/ClientsView";
import { installApi, renderWithProviders } from "./helpers";

const makePlan = (id: string, items: AdoptionPlan["items"] = [], errors: string[] = []): AdoptionPlan => ({
  id, createdAt: "", configHash: "", items, errors
});

const makeItem = (id: string, harness: string): AdoptionPlan["items"][number] => ({
  id, harness, kind: "mcp", name: id, path: `/fixtures/${id}.json`,
  nativeKey: id, fingerprint: "", action: "import", canonicalId: id, reload: ""
});

function NavigationEntry() {
  const { request } = useNavigation();
  return <button onClick={() => request({ type: "find-existing" })}>Request adoption review</button>;
}

function requestRowReview(name: string) {
  fireEvent.click(screen.getByRole("button", { name: `More actions for ${name}` }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Find existing setup" }));
}

it("keeps one adoption review across row, header and navigation requests", async () => {
  const scan = Promise.withResolvers<AdoptionPlan>();
  const late = Promise.withResolvers<AdoptionPlan>();
  const current = makePlan("current", [makeItem("current-only", "cursor"), makeItem("shared", "cursor")]);
  const next = makePlan("next", [makeItem("shared", "vscode"), makeItem("next-only", "vscode")]);
  const planAdoption = vi.fn<(harnesses?: string[]) => Promise<AdoptionPlan>>()
    .mockReturnValueOnce(scan.promise)
    .mockReturnValue(late.promise);
  const api = installApi((mock) => {
    Object.assign(mock.management, { planAdoption });
    mock.management.snapshot.mockResolvedValue({
      revision: 1, capturedAt: "", operations: [], servers: [], skills: [], packages: [], plugins: [],
      harnesses: [
        { id: "cursor:global", harness: "cursor", label: "Cursor", detected: true },
        { id: "vscode:global", harness: "vscode", label: "VS Code", detected: true }
      ]
    });
  });
  const apply = Promise.withResolvers<object>();
  api.management.applyAdoption.mockReturnValue(apply.promise);
  renderWithProviders(<><ClientsView /><NavigationEntry /></>);

  const header = screen.getByRole("button", { name: "Find existing setups" });
  const navigation = screen.getByRole("button", { name: "Request adoption review" });
  await screen.findByRole("button", { name: "More actions for Cursor" });
  requestRowReview("Cursor");
  expect(header).toBeDisabled();
  fireEvent.click(header);
  requestRowReview("VS Code");
  fireEvent.click(navigation);
  expect.soft(planAdoption.mock.calls).toEqual([[["cursor:global"]]]);

  await act(async () => scan.resolve(current));
  const review = within(screen.getByRole("dialog"));
  fireEvent.click(review.getByRole("checkbox", { name: "Move shared from Cursor" }));
  expect(review.getByText("1 selected")).toBeVisible();
  fireEvent.click(header);
  fireEvent.click(navigation);
  await act(async () => late.resolve(makePlan("stale", [makeItem("stale-only", "vscode")])));
  expect(review.getByRole("checkbox", { name: "Move current-only from Cursor" })).toBeChecked();
  expect(review.queryByRole("checkbox", { name: /stale-only/ })).not.toBeInTheDocument();
  expect(planAdoption).toHaveBeenCalledTimes(1);
  expect(api.management.applyAdoption).not.toHaveBeenCalled();
  fireEvent.click(review.getByRole("button", { name: "Cancel" }));

  planAdoption.mockResolvedValueOnce(next);
  requestRowReview("VS Code");
  const nextReview = within(await screen.findByRole("dialog"));
  expect(planAdoption.mock.calls).toEqual([[["cursor:global"]], [["vscode:global"]]]);
  expect(nextReview.queryByRole("checkbox", { name: /current-only/ })).not.toBeInTheDocument();
  expect(nextReview.getByRole("checkbox", { name: "Move shared from VS Code" })).toBeChecked();
  fireEvent.click(nextReview.getByRole("button", { name: "Move selected" }));
  expect(api.management.applyAdoption.mock.calls).toEqual([[next, ["shared", "next-only"]]]);
  await act(async () => apply.resolve({}));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("allows another adoption request after a rejected scan", async () => {
  const api = installApi((mock) => {
    mock.management.planAdoption.mockRejectedValueOnce(new Error("Fixture scan failed"));
  });
  renderWithProviders(<ClientsView />);
  const header = screen.getByRole("button", { name: "Find existing setups" });
  fireEvent.click(header);
  expect(await screen.findByText("Fixture scan failed")).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(header);
  expect(await screen.findByRole("dialog")).toBeVisible();
  expect(api.management.planAdoption).toHaveBeenCalledTimes(2);
});

it("shows the diagnostic and no adopt action when a scan has errors and zero rows", async () => {
  const diagnostic = "Fixture app: config could not be read";
  const api = installApi((mock) => {
    mock.management.planAdoption.mockResolvedValueOnce({ ...makePlan("incomplete"), items: [], errors: [diagnostic] });
  });
  renderWithProviders(<ClientsView />);
  fireEvent.click(screen.getByRole("button", { name: "Find existing setups" }));
  const review = within(await screen.findByRole("dialog"));
  expect(review.getByText(diagnostic)).toBeVisible();
  expect(review.getByText("Couldn't finish looking for existing setups")).toBeVisible();
  expect(review.queryByText("You're all caught up")).not.toBeInTheDocument();
  expect(review.queryByRole("button", { name: "Move selected" })).not.toBeInTheDocument();
  fireEvent.click(review.getByRole("button", { name: "Done" }));
  expect(api.management.applyAdoption).not.toHaveBeenCalled();
});

it("shows all caught up when a scan has no errors or rows", async () => {
  installApi();
  renderWithProviders(<ClientsView />);
  fireEvent.click(screen.getByRole("button", { name: "Find existing setups" }));
  const review = within(await screen.findByRole("dialog"));
  expect(review.getByText("You're all caught up")).toBeVisible();
  expect(review.queryByRole("button", { name: "Move selected" })).not.toBeInTheDocument();
});
