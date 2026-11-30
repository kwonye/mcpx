import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AddProjectDialog } from "../../src/renderer/views/projects/AddProjectDialog";
import { installApi, type TestApi } from "./helpers";

let api: TestApi;

function openDialog() {
  const onAdded = vi.fn();
  render(<AddProjectDialog open onClose={vi.fn()} existingPaths={[]} onAdded={onAdded} />);
  return {
    choose: screen.getByRole("button", { name: "Choose…" }),
    name: screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement,
    onAdded
  };
}

describe("AddProjectDialog", () => {
  beforeEach(() => {
    api = installApi();
  });

  it("keeps the suggested name aligned with the selected folder", async () => {
    api.app.selectDirectory.mockResolvedValueOnce("/fixtures/alpha").mockResolvedValueOnce("/fixtures/beta");
    const { choose, name } = openDialog();

    fireEvent.click(choose);
    await waitFor(() => expect(name).toHaveValue("alpha"));
    await act(async () => { fireEvent.click(choose); });

    expect(screen.getByRole("textbox", { name: "Folder" })).toHaveValue("/fixtures/beta");
    expect(name).toHaveValue("beta");
    expect(api.projects.add).not.toHaveBeenCalled();
  });

  it("preserves a manual name entered while the folder picker is pending", async () => {
    const picker = Promise.withResolvers<string>();
    api.app.selectDirectory.mockResolvedValueOnce("/fixtures/alpha").mockReturnValueOnce(picker.promise);
    const { choose, name } = openDialog();

    fireEvent.click(choose);
    await waitFor(() => expect(name).toHaveValue("alpha"));
    fireEvent.click(choose);
    fireEvent.change(name, { target: { value: "My project" } });
    await act(async () => { picker.resolve("/fixtures/beta"); });

    expect(screen.getByRole("textbox", { name: "Folder" })).toHaveValue("/fixtures/beta");
    expect(name).toHaveValue("My project");
    expect(api.projects.add).not.toHaveBeenCalled();
  });

  it("accepts only one save across the footer button and repeated form submissions", async () => {
    const save = Promise.withResolvers<Awaited<ReturnType<TestApi["projects"]["add"]>>>();
    const addProject = api.projects.add.getMockImplementation()!;
    api.projects.add.mockReturnValue(save.promise);
    const { choose, name, onAdded } = openDialog();
    const form = name.form!;
    const add = screen.getByRole("button", { name: "Add project" });
    fireEvent.click(choose);
    await waitFor(() => expect(name).toHaveValue("api"));

    // Enter in the name field triggers the form's implicit submit.
    act(() => {
      fireEvent.click(add);
      fireEvent.submit(form);
    });
    fireEvent.submit(form);

    const callsWhileSaving = api.projects.add.mock.calls.length;
    expect(onAdded).not.toHaveBeenCalled();
    await act(async () => { save.resolve(await addProject()); });
    expect(callsWhileSaving).toBe(1);
    expect(api.projects.add).toHaveBeenCalledWith("/Users/ana/src/api", "api");
    expect(onAdded).toHaveBeenCalledExactlyOnceWith("/Users/ana/src/api", "api");
  });

  it("locks the draft while saving and restores it for retry after rejection", async () => {
    const save = Promise.withResolvers<Awaited<ReturnType<TestApi["projects"]["add"]>>>();
    api.projects.add.mockReturnValueOnce(save.promise);
    api.app.selectDirectory.mockResolvedValueOnce("/fixtures/alpha").mockResolvedValueOnce("/fixtures/beta");
    const { choose, name, onAdded } = openDialog();
    const folder = screen.getByRole("textbox", { name: "Folder" });
    fireEvent.click(choose);
    await waitFor(() => expect(name).toHaveValue("alpha"));
    fireEvent.change(name, { target: { value: "Alpha draft" } });

    fireEvent.submit(name.form!);
    expect(choose).toBeDisabled();
    expect(name).toBeDisabled();
    fireEvent.click(choose);
    expect(api.app.selectDirectory).toHaveBeenCalledTimes(1);
    expect(api.projects.add).toHaveBeenCalledExactlyOnceWith("/fixtures/alpha", "Alpha draft");

    await act(async () => { save.reject(new Error("Save failed")); });
    expect(screen.getByRole("alert")).toHaveTextContent("Save failed");
    expect(onAdded).not.toHaveBeenCalled();
    expect(choose).toBeEnabled();
    expect(name).toBeEnabled();
    expect(folder).toHaveValue("/fixtures/alpha");
    expect(name).toHaveValue("Alpha draft");

    fireEvent.submit(name.form!);
    await waitFor(() => expect(onAdded).toHaveBeenCalledExactlyOnceWith("/fixtures/alpha", "Alpha draft"));
    expect(api.projects.add).toHaveBeenCalledTimes(2);
    expect(api.projects.add).toHaveBeenLastCalledWith("/fixtures/alpha", "Alpha draft");
  });

  it("keeps the captured draft when an open picker returns during the save", async () => {
    const picker = Promise.withResolvers<string>();
    const save = Promise.withResolvers<Awaited<ReturnType<TestApi["projects"]["add"]>>>();
    api.projects.add.mockReturnValueOnce(save.promise);
    api.app.selectDirectory.mockResolvedValueOnce("/fixtures/alpha").mockReturnValueOnce(picker.promise);
    const { choose, name } = openDialog();
    fireEvent.click(choose);
    await waitFor(() => expect(name).toHaveValue("alpha"));
    fireEvent.click(choose);
    fireEvent.submit(name.form!);
    await act(async () => { picker.resolve("/fixtures/beta"); });
    await act(async () => { save.reject(new Error("Save failed")); });

    expect(screen.getByRole("textbox", { name: "Folder" })).toHaveValue("/fixtures/alpha");
    expect(name).toHaveValue("alpha");
  });

  it.each(["resolves", "rejects"])("ignores an invalidated picker that %s after a save fails", async (outcome) => {
    const picker = Promise.withResolvers<string>();
    const save = Promise.withResolvers<Awaited<ReturnType<TestApi["projects"]["add"]>>>();
    api.projects.add.mockReturnValueOnce(save.promise);
    api.app.selectDirectory
      .mockResolvedValueOnce("/fixtures/alpha")
      .mockReturnValueOnce(picker.promise)
      .mockResolvedValueOnce("/fixtures/gamma");
    const { choose, name } = openDialog();
    const folder = screen.getByRole("textbox", { name: "Folder" });
    fireEvent.click(choose);
    await waitFor(() => expect(name).toHaveValue("alpha"));
    fireEvent.click(choose);
    fireEvent.submit(name.form!);
    expect(api.projects.add).toHaveBeenCalledExactlyOnceWith("/fixtures/alpha", "alpha");
    await act(async () => { save.reject(new Error("Save failed")); });
    expect(screen.getByRole("alert")).toHaveTextContent("Save failed");

    await act(async () => {
      if (outcome === "resolves") picker.resolve("/fixtures/beta");
      else picker.reject(new Error("Picker failed"));
    });

    expect(folder).toHaveValue("/fixtures/alpha");
    expect(name).toHaveValue("alpha");
    expect(screen.getByRole("alert")).toHaveTextContent("Save failed");

    fireEvent.click(choose);
    await waitFor(() => expect(folder).toHaveValue("/fixtures/gamma"));
    expect(name).toHaveValue("gamma");
  });

  it("keeps the newer folder when an earlier picker returns later", async () => {
    const picker = Promise.withResolvers<string>();
    api.app.selectDirectory.mockReturnValueOnce(picker.promise).mockResolvedValueOnce("/fixtures/beta");
    const { choose, name } = openDialog();
    fireEvent.click(choose);
    fireEvent.click(choose);
    await waitFor(() => expect(name).toHaveValue("beta"));
    await act(async () => { picker.resolve("/fixtures/alpha"); });

    expect(screen.getByRole("textbox", { name: "Folder" })).toHaveValue("/fixtures/beta");
    expect(name).toHaveValue("beta");
  });
});
