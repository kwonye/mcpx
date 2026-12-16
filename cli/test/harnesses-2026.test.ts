import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { afterEach, describe, expect, it } from "bun:test";
import { detectInstalledClients, getAdapter, type HostContext } from "../src/adapters/index.js";
import { defaultConfig, saveConfig } from "../src/core/config.js";
import { SecretsManager } from "../src/core/secrets.js";
import { syncAllClients } from "../src/core/sync.js";
import { isolatedHost, setupTempEnv } from "./helpers.js";

function fakeHost(platform: HostContext["platform"], home: string, files: string[] = [], env: Record<string, string | undefined> = {}): HostContext {
  const normalized = new Set(files);
  return {
    platform,
    home,
    env: { HOME: home, ...env },
    exists: (target) => normalized.has(target)
  };
}

describe("2026 harnesses", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  function setup(prefix: string) {
    const env = setupTempEnv(prefix);
    cleanups.push(env.restore);
    const config = defaultConfig();
    config.servers.linear = { transport: "http", url: "https://mcp.linear.app/mcp" };
    config.servers.disabled_srv = { transport: "http", url: "https://disabled.example/mcp", enabled: false };
    saveConfig(config);
    return { env, config, host: { platform: "darwin" as const, ...isolatedHost(env.root) } };
  }

  it("avoids false positive detection between antigravity/gemini and vscode/copilot", () => {
    // Antigravity uses ~/.gemini/config; bare ~/.gemini must NOT trigger gemini.
    const antiHost = fakeHost("darwin", "/Users/me", ["/Users/me/.gemini/config"]);
    expect(detectInstalledClients(antiHost)).toEqual(["antigravity"]);

    // VS Code uses ~/.copilot/skills; bare ~/.copilot must NOT trigger copilot.
    const vscodeHost = fakeHost("darwin", "/Users/me", ["/Users/me/.copilot/skills"]);
    expect(detectInstalledClients(vscodeHost)).toEqual([]);

    // Explicit Gemini & Copilot markers trigger their own adapters.
    const bothHost = fakeHost("darwin", "/Users/me", [
      "/Users/me/.gemini/google_accounts.json",
      "/Users/me/.copilot/settings.json"
    ]);
    expect(detectInstalledClients(bothHost).sort()).toEqual(["copilot", "gemini"]);
  });

  it("syncs all 9 new harnesses with expected native schemas and skill directories", () => {
    const { env, config, host } = setup("mcpx-harnesses-2026-");
    // Create markers so all 9 new harnesses are detected
    fs.mkdirSync(path.join(env.root, ".gemini", "config"), { recursive: true });
    fs.writeFileSync(path.join(env.root, ".gemini", "google_accounts.json"), "{}");
    fs.mkdirSync(path.join(env.root, ".codeium", "windsurf"), { recursive: true });
    fs.mkdirSync(path.join(env.root, ".config", "zed"), { recursive: true });
    // Pre-seed Zed with JSONC comments + trailing comma + legacy command object
    fs.writeFileSync(
      path.join(env.root, ".config", "zed", "settings.json"),
      `{\n  // user comment\n  "context_servers": {\n    "legacy_zed": { "command": { "path": "node", "args": ["srv.js"], "env": { "FOO": "bar" } } },\n  },\n}\n`
    );
    fs.mkdirSync(path.join(env.root, ".roo"), { recursive: true });
    fs.mkdirSync(path.join(env.root, ".amp"), { recursive: true });
    fs.mkdirSync(path.join(env.root, ".copilot"), { recursive: true });
    fs.writeFileSync(path.join(env.root, ".copilot", "settings.json"), "{}");
    fs.mkdirSync(path.join(env.root, ".config", "goose"), { recursive: true });
    // Pre-seed Goose with a builtin extension that should be skipped on import
    fs.writeFileSync(
      path.join(env.root, ".config", "goose", "config.yaml"),
      YAML.stringify({ extensions: { developer: { type: "builtin", enabled: true } } })
    );
    fs.mkdirSync(path.join(env.root, ".factory"), { recursive: true });

    const targets = ["antigravity", "gemini", "windsurf", "zed", "roo", "amp", "copilot", "goose", "droid"] as const;
    const summary = syncAllClients(config, new SecretsManager(), { targetClients: [...targets], importScan: true, host });
    expect(summary.hasErrors).toBe(false);

    // Antigravity
    const antiDoc = JSON.parse(fs.readFileSync(path.join(env.root, ".gemini", "config", "mcp_config.json"), "utf8"));
    expect(antiDoc.mcpServers["linear (mcpx)"].url).toContain("upstream=linear");
    expect(path.normalize(getAdapter("antigravity", host)!.skillDirectory!()!)).toBe(path.join(env.root, ".gemini", "config", "skills"));

    // Gemini CLI uses httpUrl
    const geminiDoc = JSON.parse(fs.readFileSync(path.join(env.root, ".gemini", "settings.json"), "utf8"));
    expect(geminiDoc.mcpServers["linear (mcpx)"].httpUrl).toContain("upstream=linear");
    expect(path.normalize(getAdapter("gemini", host)!.skillDirectory!()!)).toBe(path.join(env.root, ".gemini", "skills"));

    // Windsurf uses serverUrl
    const windsurfDoc = JSON.parse(fs.readFileSync(path.join(env.root, ".codeium", "windsurf", "mcp_config.json"), "utf8"));
    expect(windsurfDoc.mcpServers["linear (mcpx)"].serverUrl).toContain("upstream=linear");

    // Zed JSONC parsed, imported legacy command object, wrote context_servers, and has no skillDirectory
    const zedDoc = JSON.parse(fs.readFileSync(path.join(env.root, ".config", "zed", "settings.json"), "utf8"));
    expect(zedDoc.context_servers["linear (mcpx)"].url).toContain("upstream=linear");
    expect(summary.imports.imported.some((item) => item.clientId === "zed" && item.serverName === "legacy_zed")).toBe(true);
    expect(config.servers.legacy_zed).toMatchObject({ transport: "stdio", command: "node", args: ["srv.js"], env: { FOO: "bar" } });
    expect(getAdapter("zed", host)?.skillDirectory?.()).toBeUndefined();

    // Roo uses streamable-http
    const rooDoc = JSON.parse(fs.readFileSync(
      path.join(env.root, "Library", "Application Support", "Code", "User", "globalStorage", "rooveterinaryinc.roo-cline", "settings", "mcp_settings.json"),
      "utf8"
    ));
    expect(rooDoc.mcpServers["linear (mcpx)"].type).toBe("streamable-http");

    // Amp uses amp.mcpServers
    const ampDoc = JSON.parse(fs.readFileSync(path.join(env.root, ".config", "amp", "settings.json"), "utf8"));
    expect(ampDoc["amp.mcpServers"]["linear (mcpx)"].url).toContain("upstream=linear");
    expect(path.normalize(getAdapter("amp", host)!.skillDirectory!()!)).toBe(path.join(env.root, ".config", "agents", "skills"));

    // Copilot includes tools: ["*"]
    const copilotDoc = JSON.parse(fs.readFileSync(path.join(env.root, ".copilot", "mcp-config.json"), "utf8"));
    expect(copilotDoc.mcpServers["linear (mcpx)"]).toMatchObject({ type: "http", tools: ["*"] });

    // Goose keeps disabled entry as enabled: false in YAML and skips builtin extension on import
    const gooseDoc = YAML.parse(fs.readFileSync(path.join(env.root, ".config", "goose", "config.yaml"), "utf8"));
    expect(gooseDoc.extensions["linear (mcpx)"]).toMatchObject({ type: "streamable_http", enabled: true });
    expect(gooseDoc.extensions["disabled_srv (mcpx)"]).toMatchObject({ type: "streamable_http", enabled: false });
    expect(config.servers.developer).toBeUndefined();

    // Factory Droid
    const droidDoc = JSON.parse(fs.readFileSync(path.join(env.root, ".factory", "mcp.json"), "utf8"));
    expect(droidDoc.mcpServers["linear (mcpx)"].type).toBe("http");
    expect(path.normalize(getAdapter("droid", host)!.skillDirectory!()!)).toBe(path.join(env.root, ".factory", "skills"));
  });

  it("imports and cleans legacy OpenClaw root mcpServers entries during sync", () => {
    const { env, config, host } = setup("mcpx-openclaw-legacy-");
    const openclawPath = path.join(env.root, ".openclaw", "openclaw.json");
    fs.mkdirSync(path.dirname(openclawPath), { recursive: true });
    fs.writeFileSync(openclawPath, JSON.stringify({
      mcpServers: {
        "legacy-gh": { command: "npx", args: ["-y", "gh"] }
      }
    }));

    const summary = syncAllClients(config, new SecretsManager(), { targetClients: ["openclaw"], importScan: true, host });
    expect(summary.hasErrors).toBe(false);

    const doc = JSON.parse(fs.readFileSync(openclawPath, "utf8"));
    expect(doc.mcp.servers["linear (mcpx)"]).toBeDefined();
    expect(doc.mcp.servers["legacy-gh (mcpx)"]).toBeDefined();
    expect(doc.mcpServers["legacy-gh"]).toBeUndefined();
    expect(config.servers["legacy-gh"]).toMatchObject({ transport: "stdio", command: "npx", args: ["-y", "gh"] });
  });
});
