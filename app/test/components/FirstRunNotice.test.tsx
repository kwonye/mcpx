import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { FirstRunNotice } from "../../src/renderer/shell/FirstRunNotice";
import { installApi, telemetryStatus } from "./helpers";

it("locks both first-run switches until acknowledgement settles and allows edits after failure", async () => {
  const preferences = Promise.withResolvers<object>();
  const acknowledgement = Promise.withResolvers<object>();
  const api = installApi((mock) => {
    mock.telemetry.status.mockResolvedValue(telemetryStatus(false));
    mock.telemetry.updatePreferences.mockReturnValueOnce(preferences.promise);
    mock.telemetry.acknowledge.mockReturnValueOnce(acknowledgement.promise);
  });

  render(<FirstRunNotice />);
  fireEvent.click(await screen.findByRole("button", { name: "Choose…" }));
  const usage = screen.getByRole("switch", { name: "Anonymous usage analytics" });
  const errors = screen.getByRole("switch", { name: "Crash reports" });
  expect(usage).toBeChecked();
  expect(errors).toBeChecked();
  fireEvent.click(usage);
  expect(api.telemetry.updatePreferences).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Save choices" }));
  expect(api.telemetry.updatePreferences).toHaveBeenNthCalledWith(1, {
    usageAnalyticsEnabled: false,
    errorReportingEnabled: true
  });
  expect(api.telemetry.acknowledge).not.toHaveBeenCalled();
  expect([usage, errors].map((control) => control.hasAttribute("disabled"))).toEqual([true, true]);
  fireEvent.click(usage);
  expect(usage).not.toBeChecked();

  preferences.resolve({});
  await waitFor(() => expect(api.telemetry.acknowledge).toHaveBeenCalledTimes(1));
  expect(usage).toBeDisabled();
  expect(errors).toBeDisabled();
  fireEvent.click(errors);
  expect(errors).toBeChecked();

  acknowledgement.reject(new Error("Could not acknowledge privacy notice"));
  expect(await screen.findByText("Could not acknowledge privacy notice")).toBeInTheDocument();
  expect(usage).toBeEnabled();
  expect(errors).toBeEnabled();
  expect(usage).not.toBeChecked();
  expect(errors).toBeChecked();

  fireEvent.click(errors);
  api.telemetry.status.mockResolvedValue(telemetryStatus(true));
  fireEvent.click(screen.getByRole("button", { name: "Save choices" }));
  expect(api.telemetry.updatePreferences).toHaveBeenNthCalledWith(2, {
    usageAnalyticsEnabled: false,
    errorReportingEnabled: false
  });
  await waitFor(() => expect(screen.queryByText("Help improve mcpx")).not.toBeInTheDocument());
  expect(api.telemetry.acknowledge).toHaveBeenCalledTimes(2);
});
