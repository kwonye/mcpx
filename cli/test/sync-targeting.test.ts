import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { runCli } from "../src/cli.js";
import { defaultConfig, saveConfig } from "../src/core/config.js";
import * as control from "../src/core/control.js";
import { listHarnesses } from "../src/core/harnesses.js";
import { setupTempEnv } from "./helpers.js";

function run(...args: string[]): Promise<void> {
  return runCli(["node", "mcpx", ...args]);
}

async function capture(...args: string[]): Promise<string> {
  let output = "";
  const stdout = spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  try {
    await run(...args);
    return output;
  } finally {
    stdout.mockRestore();
  }
}

describe("targeting harness installations from the CLI", () => {
  let env: ReturnType<typeof setupTempEnv>;
  let projectId: string;
  let projectConfigPath: string;
  let otherConfigs: string[];
  let config: ReturnType<typeof defaultConfig>;
  const original = '{"mcpServers":{}}\n';

  beforeEach(() => {
    env = setupTempEnv("mcpx-sync-targets-");
    const projectPath = path.join(env.root, "Design, North");
    projectId = `claude@${projectPath}`;
    projectConfigPath = path.join(projectPath, ".mcp.json");
    otherConfigs = [path.join(env.root, ".claude.json"), path.join(env.root, ".cursor", "mcp.json")];
    for (const nativePath of [projectConfigPath, ...otherConfigs]) {
      fs.mkdirSync(path.dirname(nativePath), { recursive: true });
      fs.writeFileSync(nativePath, original);
    }
    config = defaultConfig();
    config.harnesses = { claude: { mode: "selected" }, cursor: { mode: "selected" }, [projectId]: { mode: "selected" } };
    config.projects = { [projectPath]: { name: "Design, North", path: projectPath } };
    config.servers.fixture = { transport: "http", url: "http://127.0.0.1:1/mcp" };
    saveConfig(config);
  });

  afterEach(() => env.restore());

  it("rejects explicitly empty selections instead of writing to all enrolled clients", async () => {
    for (const args of [["--client", ""], ["--client", ","], [" "], ["claude", "--client", ","]]) {
      await expect(run("sync", ...args)).rejects.toThrow("Empty sync target");
    }
    await expect(run("sync", "--client=,", "--dry-run")).rejects.toThrow("Empty sync target");
    for (const nativePath of [projectConfigPath, ...otherConfigs]) {
      expect(fs.readFileSync(nativePath, "utf8")).toBe(original);
    }
  });

  it("previews and applies an exact project ID with a comma without touching other clients", async () => {
    const preview = await capture("sync", "--client", projectId, "--dry-run");
    expect(preview).toContain("+ create fixture (mcpx)");
    expect(preview).toContain("Summary: 1 client(s)");
    expect(preview).toContain("Rerun the same sync without `--dry-run`");
    expect(fs.readFileSync(projectConfigPath, "utf8")).toBe(original);

    const result = JSON.parse(await capture("sync", projectId, "--json"));
    expect(result.results.map(({ clientId }: { clientId: string }) => clientId)).toEqual([projectId]);
    expect(result.results[0].status).toBe("SYNCED");
    const nativeDoc = JSON.parse(fs.readFileSync(projectConfigPath, "utf8"));
    expect(nativeDoc.mcpServers["fixture (mcpx)"].url).toContain("upstream=fixture");
    for (const nativePath of otherConfigs) expect(fs.readFileSync(nativePath, "utf8")).toBe(original);
  });

  it("still supports comma-separated global names, repeatable flags, and zero-target defaults", async () => {
    const ids = (stdout: string) => JSON.parse(stdout).harnesses.map(({ id }: { id: string }) => id).sort();
    const expected = ["claude", "cursor", projectId].sort();
    expect(ids(await capture("sync", "claude, cursor", "--client", projectId, "--client", "cursor", "--dry-run", "--json"))).toEqual(expected);
    expect(ids(await capture("sync", "--dry-run", "--json"))).toEqual(expected);
  });

  it("prints the same reusable installation ID in text and JSON harness listings", async () => {
    const harnesses = listHarnesses(config).filter(({ id }) => id === projectId);
    const ensureService = spyOn(control, "ensureControlService").mockResolvedValue(undefined);
    const snapshot = spyOn(control, "controlRequest").mockResolvedValue({ harnesses });
    try {
      expect(await capture("harnesses")).toContain(`Claude Code · Design, North [${projectId}]`);
      expect(JSON.parse(await capture("harnesses", "--json"))).toEqual(harnesses);
    } finally {
      snapshot.mockRestore();
      ensureService.mockRestore();
    }
  });
});
