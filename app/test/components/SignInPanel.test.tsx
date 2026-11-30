import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SignInPanel } from "../../src/renderer/views/servers/SignInPanel";
import { installApi, type TestApi } from "./helpers";
import type { OAuthProgressPayload } from "../../src/shared/ipc-contract";

let api: TestApi;
let emit: (event: OAuthProgressPayload) => void = () => {};

describe("SignInPanel", () => {
  beforeEach(() => {
    api = installApi((mock) => {
      mock.auth.onOAuthProgress.mockImplementation((callback: (event: OAuthProgressPayload) => void) => {
        emit = callback;
        return () => {};
      });
    });
  });

  it("always offers browser sign-in for URL servers, refining the hint after discovery", async () => {
    render(<SignInPanel serverName="linear" transport="http" onSignedIn={() => {}} />);
    expect(screen.getByRole("button", { name: "Sign in with browser" })).toBeInTheDocument();
    expect(await screen.findByText(/Recommended/)).toBeInTheDocument();
  });

  it("shows browser progress with reopen and cancel, and reports cancel when unmounted mid-flow", async () => {
    api.auth.startOAuth.mockReturnValue(new Promise(() => {}));
    const onRunningChange = vi.fn();
    render(<SignInPanel serverName="linear" transport="http" oauthSupport="supported" onSignedIn={() => {}} onRunningChange={onRunningChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in with browser" }));
    act(() => emit({ serverName: "linear", phase: "awaiting-browser", expiresAt: Date.now() + 90_000 }));
    expect(screen.getByText(/Waiting for you to finish/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open the page again" }));
    expect(api.auth.reopenOAuth).toHaveBeenCalledWith("linear");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(api.auth.cancelOAuth).toHaveBeenCalledWith("linear");
    const cancel = onRunningChange.mock.calls.at(-1)?.[0];
    expect(typeof cancel).toBe("function");
    await waitFor(() => expect(screen.getByRole("button", { name: "Open the page again" })).not.toHaveAttribute("aria-busy"));
  });

  it("keeps focus on Reopen after a failed open and on Cancel when a retry settles", async () => {
    const failed = Promise.withResolvers<{ reopened: boolean }>();
    const retry = Promise.withResolvers<{ reopened: boolean }>();
    api.auth.reopenOAuth.mockReturnValueOnce(failed.promise).mockReturnValueOnce(retry.promise);
    const onSignedIn = vi.fn();
    render(<SignInPanel serverName="linear" transport="http" oauthSupport="supported" onSignedIn={onSignedIn} />);
    api.auth.startOAuth.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Sign in with browser" }));
    act(() => emit({ serverName: "linear", phase: "awaiting-browser" }));

    const reopen = screen.getByRole("button", { name: "Open the page again" });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    reopen.focus();
    expect(reopen).toHaveFocus();
    act(() => {
      fireEvent.click(reopen);
      fireEvent.click(reopen);
    });
    fireEvent.click(reopen);
    expect(api.auth.reopenOAuth).toHaveBeenCalledTimes(1);
    expect(reopen).toBeEnabled();
    expect(reopen).toHaveAttribute("aria-disabled", "true");
    expect(reopen).toHaveAttribute("aria-busy", "true");
    expect(reopen).toHaveFocus();
    expect(cancel).toBeEnabled();

    await act(async () => failed.reject(new Error("Mock failure: https://auth.example/authorize")));
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't open the sign-in page. Try again.");
    expect(screen.queryByText(/auth\.example|Mock failure/)).not.toBeInTheDocument();
    expect(reopen).not.toHaveAttribute("aria-disabled");
    expect(reopen).not.toHaveAttribute("aria-busy");
    expect(reopen).toHaveFocus();
    fireEvent.click(reopen);
    expect(reopen).toHaveAttribute("aria-busy", "true");
    cancel.focus();
    await act(async () => retry.resolve({ reopened: true }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(cancel).toHaveFocus();
    expect(api.auth.reopenOAuth).toHaveBeenCalledTimes(2);
    expect(api.auth.startOAuth).toHaveBeenCalledTimes(1);
    expect(api.auth.cancelOAuth).not.toHaveBeenCalled();
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it("gives manual recovery guidance when the session link is missing", async () => {
    api.auth.reopenOAuth.mockResolvedValueOnce({ reopened: false });
    render(<SignInPanel serverName="linear" transport="http" oauthSupport="supported" onSignedIn={() => {}} />);
    act(() => emit({ serverName: "linear", phase: "awaiting-browser" }));
    fireEvent.click(screen.getByRole("button", { name: "Open the page again" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("This sign-in link has expired. Cancel and sign in again.");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(api.auth.reopenOAuth).toHaveBeenCalledTimes(1);
    expect(api.auth.startOAuth).not.toHaveBeenCalled();
    expect(api.auth.cancelOAuth).not.toHaveBeenCalled();
  });

  it("clears reopen state when the attempt ends and ignores a late result during the next attempt", async () => {
    const obsolete = Promise.withResolvers<{ reopened: boolean }>();
    const current = Promise.withResolvers<{ reopened: boolean }>();
    api.auth.reopenOAuth.mockResolvedValueOnce({ reopened: false })
      .mockReturnValueOnce(obsolete.promise)
      .mockReturnValueOnce(current.promise);
    render(<SignInPanel serverName="linear" transport="http" oauthSupport="supported" onSignedIn={() => {}} />);
    const awaitingBrowser = () => act(() => emit({ serverName: "linear", phase: "awaiting-browser" }));
    const reopen = () => screen.getByRole("button", { name: "Open the page again" });
    awaitingBrowser();
    fireEvent.click(reopen());
    await screen.findByRole("alert");
    fireEvent.click(reopen());

    act(() => emit({ serverName: "linear", phase: "cancelled" }));
    awaitingBrowser();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(reopen()).not.toHaveAttribute("aria-busy");
    fireEvent.click(reopen());
    await act(async () => obsolete.reject(new Error("obsolete failure")));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(reopen()).toHaveAttribute("aria-busy", "true");

    await act(async () => current.resolve({ reopened: true }));
    expect(reopen()).not.toHaveAttribute("aria-busy");
  });

  it("ignores a late reopen failure after the panel unmounts", async () => {
    const obsolete = Promise.withResolvers<{ reopened: boolean }>();
    const current = Promise.withResolvers<{ reopened: boolean }>();
    api.auth.reopenOAuth.mockReturnValueOnce(obsolete.promise).mockReturnValueOnce(current.promise);
    const onSignedIn = vi.fn();
    const panel = <SignInPanel serverName="linear" transport="http" oauthSupport="supported" onSignedIn={onSignedIn} />;
    const awaitingBrowser = () => act(() => emit({ serverName: "linear", phase: "awaiting-browser" }));
    const reopen = () => screen.getByRole("button", { name: "Open the page again" });
    const { unmount } = render(panel);
    awaitingBrowser();
    fireEvent.click(reopen());
    unmount();

    render(panel);
    awaitingBrowser();
    reopen().focus();
    fireEvent.click(reopen());
    await act(async () => obsolete.reject(new Error("Obsolete mock opener diagnostic")));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(reopen()).toHaveAttribute("aria-busy", "true");
    expect(reopen()).toHaveFocus();
    expect(onSignedIn).not.toHaveBeenCalled();
    await act(async () => current.resolve({ reopened: true }));
    expect(reopen()).not.toHaveAttribute("aria-busy");
  });

  it("shows OAuth failures but stays quiet on user cancel", async () => {
    api.auth.startOAuth.mockRejectedValueOnce(new Error("invalid_client"));
    render(<SignInPanel serverName="linear" transport="http" oauthSupport="supported" onSignedIn={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in with browser" }));
    expect(await screen.findByText("invalid_client")).toBeInTheDocument();
    const cancelled = Object.assign(new Error("Login cancelled"), { name: "OAuthCancelledError" });
    api.auth.startOAuth.mockRejectedValueOnce(cancelled);
    fireEvent.click(screen.getByRole("button", { name: "Sign in with browser" }));
    await waitFor(() => expect(screen.queryByText("Login cancelled")).not.toBeInTheDocument());
  });

  it("stores a token for a local command as an environment variable", async () => {
    const onSignedIn = vi.fn();
    render(<SignInPanel serverName="github" transport="stdio" onSignedIn={onSignedIn} />);
    expect(screen.queryByRole("button", { name: "Sign in with browser" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Token or API key"), { target: { value: "ghp_1" } });
    fireEvent.click(screen.getByRole("button", { name: "Save token" }));
    expect(await screen.findByText(/Enter the environment variable/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Environment variable" }), { target: { value: "GITHUB_TOKEN" } });
    fireEvent.click(screen.getByRole("button", { name: "Save token" }));
    await waitFor(() => expect(api.auth.configure).toHaveBeenCalledWith({ serverName: "github", envName: "GITHUB_TOKEN", authValue: "ghp_1" }));
    expect(onSignedIn).toHaveBeenCalled();
  });
});
