import { describe, expect, it, spyOn } from "bun:test";
import { Command } from "commander";
import { registerManage } from "../src/commands/manage.js";
import * as control from "../src/core/control.js";
import type { Operation } from "../src/core/operations.js";

type ActivityRow = Pick<Operation, "id" | "phase" | "label">;

async function runActivity(operations: ActivityRow[], ...args: string[]): Promise<string> {
  const cliPath = "synthetic-mcpx";
  const program = new Command().exitOverride();
  registerManage(program, { cliPath });

  const ensureControlService = spyOn(control, "ensureControlService").mockResolvedValue(undefined);
  const controlRequest = spyOn(control, "controlRequest").mockResolvedValue({ operations });
  let output = "";
  const stdout = spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  try {
    await program.parseAsync(["activity", ...args], { from: "user" });
    expect(ensureControlService.mock.calls).toEqual([[cliPath]]);
    expect(controlRequest.mock.calls).toEqual([["snapshot"]]);
  } finally {
    stdout.mockRestore();
    controlRequest.mockRestore();
    ensureControlService.mockRestore();
  }
  return output;
}

describe("mcpx activity", () => {
  const operation: ActivityRow = { id: "op-1", phase: "complete", label: "CLI sync" };

  it("reports an empty history in text mode", async () => {
    expect(await runActivity([])).toBe("No activity recorded.\n");
  });

  it("prints an empty array in JSON mode", async () => {
    expect(await runActivity([], "--json")).toBe("[]\n");
  });

  it("retains the text row format for recorded activity", async () => {
    expect(await runActivity([operation])).toBe("op-1  complete  CLI sync\n");
  });

  it("retains pretty-printed JSON for recorded activity", async () => {
    expect(await runActivity([operation], "--json")).toBe(JSON.stringify([operation], null, 2) + "\n");
  });
});
