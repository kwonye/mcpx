import { expect, it, spyOn } from "bun:test";
import { Command } from "commander";
import type { StatusReport, StatusServerEntry } from "../src/core/status.js";
import * as tui from "../src/core/tui.js";
import * as statusFormat from "../src/commands/status-format.js";
import { registerStatus } from "../src/commands/status.js";

const server: StatusServerEntry = {
  name: "fixture",
  enabled: true,
  transport: "http",
  target: "https://upstream.example.invalid",
  authBindings: [],
  clients: []
};

function makeReport(overrides: Partial<StatusReport> = {}): StatusReport {
  return {
    gatewayUrl: "https://gateway.example.invalid",
    daemon: { running: true, pid: 123, pidFile: "/fixture/pid", logFile: "/fixture/log" },
    upstreamCount: 1,
    servers: [server],
    clients: {},
    projects: { demo: { name: "Demo", path: "/fixture/demo" } },
    totalGlobalTokens: 0,
    totalProjectTokens: {},
    ...overrides
  };
}

function captureStdout() {
  let output = "";
  const write = spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  return { write, output: () => output };
}

function renderText(report: StatusReport): string {
  const { write, output } = captureStdout();
  try {
    statusFormat.printStatusReportText(report);
    return output();
  } finally {
    write.mockRestore();
  }
}

it("#45 hides fabricated aggregate token totals on fetch failure and keeps measured zero", () => {
  const failed = renderText(makeReport({ fetchError: "HTTP 503" }));
  expect(failed).not.toContain("Global active tokens:");
  expect(failed).not.toContain("Project active tokens:");
  expect(failed).not.toContain("Demo: 0 tokens");
  expect(failed.match(/Token counts unavailable/g) ?? []).toHaveLength(1);
  expect(failed).toContain("HTTP 503");

  const measured = renderText(makeReport({
    servers: [{ ...server, tokenCount: { tools: 0, prompts: 0, resources: 0, total: 0 } }],
    totalProjectTokens: { "/fixture/demo": 0 }
  }));
  expect(measured).toContain("Global active tokens: 0");
  expect(measured).toContain("[tokens: 0 (tools: 0, resources: 0, prompts: 0)]");
  expect(measured).toContain("Demo: 0 tokens (/fixture/demo)");
});

it("#46 surfaces upstream failure with successful client sync and preserves paused servers", () => {
  const failing: StatusServerEntry = {
    ...server,
    health: "error",
    clients: [{ clientId: "codex", managed: true, status: "SYNCED" }]
  };
  const output = renderText(makeReport({ servers: [failing] }));
  expect(output).toContain("- ❌ fixture (http)");
  expect(output).toContain("upstream health: error");
  expect(output).toContain("- ✅ codex");

  const disabled = renderText(makeReport({ servers: [{ ...failing, enabled: false }] }));
  expect(disabled).toContain("- ⏸️ fixture (http)");
});

it("#48 distinguishes absent sync history from a recorded skip", () => {
  const output = renderText(makeReport({
    clients: { codex: { status: "SKIPPED", message: "Fixture skip" } }
  }));
  expect(output).toContain("claude: No recorded sync state");
  expect(output).toContain("- ⏭️ codex: SKIPPED - Fixture skip");
  expect(output.match(/: SKIPPED/g)).toHaveLength(1);
});

it("#49 labels managed configs with their actual sync results", () => {
  const output = renderText(makeReport({
    projects: undefined,
    servers: [{
      ...server,
      clients: [
        { clientId: "codex", managed: true, status: "ERROR", configPath: "/fixture/codex.toml" },
        { clientId: "claude", managed: false, status: "SKIPPED" }
      ]
    }]
  }));
  expect(output).toContain("  managed configs:\n  - ❌ codex (/fixture/codex.toml) [ERROR]\nClient sync states:");
  expect(output).not.toContain("synced configs:");
});

const modeCases = [
  { name: "TTY", stdin: true, stdout: true, args: [], mode: "interactive" },
  { name: "TTY with --json", stdin: true, stdout: true, args: ["--json"], mode: "json" },
  { name: "TTY with --no-interactive", stdin: true, stdout: true, args: ["--no-interactive"], mode: "text" },
  { name: "piped stdout", stdin: true, stdout: false, args: [], mode: "text" },
  { name: "piped stdin", stdin: false, stdout: true, args: [], mode: "text" }
];

for (const { name, stdin, stdout, args, mode } of modeCases) {
  it(`#47 dispatches status for ${name}`, async () => {
    const report = makeReport();
    const load = spyOn(statusFormat, "loadStatusReport").mockResolvedValue(report);
    const runInteractive = spyOn(tui, "runManagementTui").mockResolvedValue(undefined);
    const print = spyOn(statusFormat, "printStatusReportText").mockImplementation(() => {});
    const { write, output } = captureStdout();
    const terminalFlags = [
      { stream: process.stdin, isTTY: stdin },
      { stream: process.stdout, isTTY: stdout }
    ].map(({ stream, isTTY }) => {
      const descriptor = Object.getOwnPropertyDescriptor(stream, "isTTY");
      Object.defineProperty(stream, "isTTY", { value: isTTY, configurable: true });
      return { stream, descriptor };
    });
    const exitCode = process.exitCode;
    try {
      const program = new Command().exitOverride();
      registerStatus(program, { cliPath: "/fixture/cli.js" });
      await program.parseAsync(["status", ...args], { from: "user" });

      expect(runInteractive.mock.calls).toEqual(mode === "interactive" ? [["/fixture/cli.js"]] : []);
      expect(load).toHaveBeenCalledTimes(mode === "interactive" ? 0 : 1);
      expect(print.mock.calls).toEqual(mode === "text" ? [[report]] : []);
      expect(output()).toBe(mode === "json" ? `${JSON.stringify(report, null, 2)}\n` : "");
      expect(process.exitCode).toBe(exitCode);
    } finally {
      for (const { stream, descriptor } of terminalFlags) {
        if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
        else Reflect.deleteProperty(stream, "isTTY");
      }
      process.exitCode = exitCode;
      write.mockRestore();
      print.mockRestore();
      runInteractive.mockRestore();
      load.mockRestore();
    }
  });
}
