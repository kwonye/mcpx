import fs from "node:fs";
import path from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "@iarna/toml";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { ConfigLoadError, defaultConfig, loadConfig, saveConfig } from "../src/core/config.js";
import { saveManagedIndex } from "../src/core/managed-index.js";
import { getConfigPath, getManagedIndexPath } from "../src/core/paths.js";
import { SecretsManager } from "../src/core/secrets.js";
import { syncAllClients } from "../src/core/sync.js";
import { planSynchronization } from "../src/core/sync-plan.js";
import { formatSyncPlan } from "../src/commands/sync.js";
import { runCli } from "../src/cli.js";
import { sha256 } from "../src/util/fs.js";
import { installClients, isolatedHost, setupTempEnv } from "./helpers.js";

function treeSnapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full);
      if (entry.isDirectory()) {
        result[rel] = "<dir>";
        walk(full);
      } else {
        result[rel] = sha256(fs.readFileSync(full));
      }
    }
  };
  walk(root);
  return result;
}

describe("configuration drift preview (planSynchronization)", () => {
  let env: ReturnType<typeof setupTempEnv>;

  beforeEach(() => {
    env = setupTempEnv("mcpx-sync-plan-");
  });

  afterEach(() => {
    env.restore();
  });

  it("is strictly read-only and writes no config, vault, or client files", async () => {
    const config = defaultConfig();
    config.harnesses = { claude: { mode: "selected" } };
    config.servers.github = { transport: "http", url: "https://mcp.github.example/mcp" };
    saveConfig(config);

    const before = treeSnapshot(env.root);
    const plan = planSynchronization(["claude"]);
    expect(plan.harnesses).toHaveLength(1);
    expect(plan.harnesses[0].status).toBe("changes");
    expect(plan.harnesses[0].configExists).toBe(false);
    expect(plan.harnesses[0].changes[0]).toMatchObject({
      name: "github (mcpx)",
      serverName: "github",
      action: "create",
      drifted: false
    });
    expect(treeSnapshot(env.root)).toEqual(before);

    let output = "";
    const originalWrite = process.stdout.write;
    process.stdout.write = (chunk: string | Uint8Array) => {
      output += chunk.toString();
      return true;
    };
    try {
      await runCli(["node", "mcpx", "sync", "claude", "--dry-run"]);
    } finally {
      process.stdout.write = originalWrite;
    }

    expect(output).toContain("Sync preview (dry run");
    expect(output).toContain("+ create github (mcpx)");
    expect(treeSnapshot(env.root)).toEqual(before);
    expect(fs.existsSync(path.join(env.root, ".claude.json"))).toBe(false);
  });

  it("classifies create, missing-recreate, update, unchanged, remove, stale-prune, and conflicts for Claude", () => {
    const claudePath = path.join(env.root, ".claude.json");
    const config = defaultConfig();
    config.harnesses = { claude: { mode: "selected" } };
    config.servers = {
      keep: { transport: "http", url: "https://keep.example/mcp", enabled: true },
      edited: { transport: "http", url: "https://edited.example/mcp", enabled: true },
      credEdited: { transport: "http", url: "https://cred.example/mcp", enabled: true },
      toRemove: { transport: "http", url: "https://remove.example/mcp", enabled: true },
      editedToRemove: { transport: "http", url: "https://edited-remove.example/mcp", enabled: true },
      missingOnDisk: { transport: "http", url: "https://missing.example/mcp", enabled: true }
    };
    saveConfig(config);

    syncAllClients(config, new SecretsManager(), { targetClients: ["claude"], host: isolatedHost(env.root) });

    // Now evolve mcpx config + simulate native drift & collisions.
    config.gateway.port = 38383; // triggers update on `keep`
    config.servers.brandNew = { transport: "http", url: "https://new.example/mcp", enabled: true };
    config.servers.collision = { transport: "http", url: "https://collision.example/mcp", enabled: true };
    config.servers.toRemove.enabled = false;
    delete config.servers.editedToRemove;
    saveConfig(config);

    const claudeDoc = JSON.parse(fs.readFileSync(claudePath, "utf8")) as {
      mcpServers: Record<string, Record<string, unknown>>;
      disabledMcpServers?: string[];
    };

    const keepEntry = claudeDoc.mcpServers["keep (mcpx)"];
    expect(keepEntry).toBeDefined();

    // Locally edit `edited` url & add custom field
    claudeDoc.mcpServers["edited (mcpx)"].url = "http://127.0.0.1:9999/custom";
    claudeDoc.mcpServers["edited (mcpx)"].timeout = 45;

    // Locally edit ONLY the credential header on `credEdited`
    (claudeDoc.mcpServers["credEdited (mcpx)"].headers as Record<string, string>).Authorization = "Bearer synthetic-user-tampered-token";

    // Locally edit `editedToRemove`
    claudeDoc.mcpServers["editedToRemove (mcpx)"].url = "http://127.0.0.1:4444/keep-me";

    // Delete `missingOnDisk (mcpx)` from disk even though managedIndex still tracks it
    delete claudeDoc.mcpServers["missingOnDisk (mcpx)"];

    // Add unmanaged collision entry matching `collision (mcpx)`
    claudeDoc.mcpServers["collision (mcpx)"] = { type: "stdio", command: "npx", args: ["-y", "@example/unmanaged"] };

    // Add stale entry in managedIndex that is already absent on disk, plus root disabledMcpServers containing a managed name
    claudeDoc.disabledMcpServers = ["keep (mcpx)", "unrelated-user-server"];
    fs.writeFileSync(claudePath, JSON.stringify(claudeDoc, null, 2));

    const index = JSON.parse(fs.readFileSync(getManagedIndexPath(), "utf8"));
    index.managed.claude.entries["staleMissing (mcpx)"] = {
      fingerprint: sha256("{}"),
      lastSyncedAt: new Date().toISOString()
    };
    saveManagedIndex(index);

    const plan = planSynchronization(["claude"]);
    const claude = plan.harnesses[0];
    expect(claude.status).toBe("conflict");
    expect(claude.configExists).toBe(true);
    expect(claude.format).toBe("json");

    const byName = new Map(claude.changes.map((change) => [change.name, change]));

    expect(byName.get("brandNew (mcpx)")).toMatchObject({ action: "create", drifted: false });
    expect(byName.get("missingOnDisk (mcpx)")).toMatchObject({ action: "create", drifted: true });
    expect(byName.get("keep (mcpx)")).toMatchObject({
      action: "update",
      drifted: false,
      fields: [{
        path: "url",
        kind: "changed",
        before: "http://127.0.0.1:37373",
        after: "http://127.0.0.1:38383",
        redacted: true
      }]
    });
    expect(byName.get("toRemove (mcpx)")).toMatchObject({ action: "remove", drifted: false });
    expect(byName.get("staleMissing (mcpx)")).toMatchObject({ action: "remove", drifted: true, fields: [] });
    expect(byName.get("edited (mcpx)")).toMatchObject({
      action: "conflict",
      conflictKind: "local-edit",
      drifted: true
    });
    expect(byName.get("credEdited (mcpx)")).toMatchObject({
      action: "conflict",
      conflictKind: "local-edit",
      drifted: true
    });
    expect(byName.get("editedToRemove (mcpx)")).toMatchObject({
      action: "conflict",
      conflictKind: "local-edit-remove",
      drifted: true
    });
    expect(byName.get("collision (mcpx)")).toMatchObject({
      action: "conflict",
      conflictKind: "unmanaged-collision",
      drifted: false
    });
    expect(claude.documentChanges).toEqual([{
      path: "disabledMcpServers",
      kind: "changed",
      before: ["keep (mcpx)", "unrelated-user-server"],
      after: ["unrelated-user-server"]
    }]);
    expect(plan.summary).toMatchObject({
      clients: 1,
      clientsWithConflicts: 1,
      create: 2,
      update: 1,
      remove: 2,
      conflict: 4,
      unchanged: 0,
      documentChanges: 1
    });
  });

  it("reports credential-only local-edit drift without leaking secrets", () => {
    const claudePath = path.join(env.root, ".claude.json");
    const config = defaultConfig();
    config.harnesses = { claude: { mode: "selected" } };
    config.servers.github = { transport: "http", url: "https://github.example/mcp", enabled: true };
    saveConfig(config);

    syncAllClients(config, new SecretsManager(), { targetClients: ["claude"], host: isolatedHost(env.root) });

    const claudeDoc = JSON.parse(fs.readFileSync(claudePath, "utf8")) as {
      mcpServers: Record<string, { headers: Record<string, string> }>;
    };
    claudeDoc.mcpServers["github (mcpx)"].headers.Authorization = "Bearer synthetic-tampered-credential";
    fs.writeFileSync(claudePath, JSON.stringify(claudeDoc, null, 2));

    const plan = planSynchronization(["claude"]);
    const claude = plan.harnesses[0];
    expect(claude.status).toBe("conflict");
    expect(claude.changes).toEqual([
      expect.objectContaining({
        name: "github (mcpx)",
        serverName: "github",
        action: "conflict",
        conflictKind: "local-edit",
        drifted: true,
        fields: [{
          path: "headers.Authorization",
          kind: "changed",
          redacted: true
        }]
      })
    ]);
    expect(JSON.stringify(plan)).not.toContain("synthetic-tampered-credential");
    expect(formatSyncPlan(plan)).toContain("~ headers.Authorization (value changed; omitted)");
  });

  it("reports unchanged and avoids false-positive empty Claude projects diffs when synced", () => {
    const config = defaultConfig();
    config.harnesses = { claude: { mode: "selected" } };
    config.servers.github = { transport: "http", url: "https://mcp.github.example/mcp" };
    saveConfig(config);

    syncAllClients(config, new SecretsManager(), { targetClients: ["claude"], host: isolatedHost(env.root) });

    const syncedPlan = planSynchronization(["claude"]);
    expect(syncedPlan.harnesses[0].status).toBe("up-to-date");
    expect(syncedPlan.harnesses[0].documentChanges).toEqual([]);
    expect(syncedPlan.harnesses[0].changes).toEqual([
      expect.objectContaining({ name: "github (mcpx)", action: "unchanged", drifted: false, fields: [] })
    ]);

    // Also verify no spurious `projects: {}` diff when `.claude.json` lacks a `projects` key entirely,
    // and unrelated document/project fields are never exposed.
    const claudePath = path.join(env.root, ".claude.json");
    const doc = JSON.parse(fs.readFileSync(claudePath, "utf8")) as Record<string, unknown>;
    delete doc.projects;
    doc.oauthAccount = { token: "SENTINEL_CLAUDE_DOC_SECRET" };
    fs.writeFileSync(claudePath, JSON.stringify(doc, null, 2));
    expect(planSynchronization(["claude"]).harnesses[0].documentChanges).toEqual([]);

    // Now add a project override disabling github -> expects documentChanges on projects.<path>.disabledMcpServers
    const projectPath = path.join(env.root, "work", "api");
    fs.mkdirSync(projectPath, { recursive: true });
    doc.projects = {
      [projectPath]: { customSecret: "SENTINEL_PROJECT_SECRET" }
    };
    fs.writeFileSync(claudePath, JSON.stringify(doc, null, 2));

    config.projects = {
      [projectPath]: { name: "api", path: projectPath, disabledServers: ["github"] }
    };
    saveConfig(config);

    const projectPlan = planSynchronization(["claude"]);
    expect(projectPlan.harnesses[0].status).toBe("changes");
    expect(projectPlan.harnesses[0].documentChanges).toEqual([
      {
        path: `projects.${projectPath}.disabledMcpServers`,
        kind: "added",
        after: ["github (mcpx)"]
      }
    ]);
    expect(JSON.stringify(projectPlan)).not.toContain("SENTINEL_CLAUDE_DOC_SECRET");
    expect(JSON.stringify(projectPlan)).not.toContain("SENTINEL_PROJECT_SECRET");
  });

  it("handles Codex TOML, Hermes YAML keepDisabled + empty YAML, Pi blocker & collisions, project scopes, and malformed files", () => {
    const projectDir = path.join(env.root, "repos", "web");
    fs.mkdirSync(projectDir, { recursive: true });

    const config = defaultConfig();
    config.harnesses = {
      codex: { mode: "selected" },
      hermes: { mode: "selected" },
      pi: { mode: "selected" },
      [`claude@${projectDir}`]: { mode: "observe" }
    };
    config.projects = {
      [projectDir]: { name: "web", path: projectDir, disabledServers: [] }
    };
    config.servers = {
      github: { transport: "http", url: "https://github.example/mcp", enabled: true },
      localOnly: { transport: "stdio", command: "node", scope: projectDir, enabled: true }
    };
    saveConfig(config);

    // Sync Codex & Hermes initially
    syncAllClients(config, new SecretsManager(), { targetClients: ["codex", "hermes"], host: isolatedHost(env.root) });

    // Edit Codex http_headers.Authorization locally to verify credential-only TOML drift
    const codexPath = path.join(env.root, ".codex", "config.toml");
    const codexDoc = parseToml(fs.readFileSync(codexPath, "utf8")) as { mcp_servers: Record<string, { http_headers: Record<string, string> }> };
    codexDoc.mcp_servers["github (mcpx)"].http_headers.Authorization = "Bearer synthetic-codex-edit";
    fs.writeFileSync(codexPath, stringifyToml(codexDoc as never));

    // Disable github -> Hermes has keepDisabled: true, so it predicts `update` (`enabled: true -> false`), NOT `remove`
    config.servers.github.enabled = false;
    saveConfig(config);

    // Block Pi via settings.json `-builtin:mcp`
    const piSettingsPath = path.join(env.root, ".pi", "agent", "settings.json");
    fs.mkdirSync(path.dirname(piSettingsPath), { recursive: true });
    fs.writeFileSync(piSettingsPath, JSON.stringify({ extensions: ["-builtin:mcp"] }));

    // Put malformed JSON in Cursor config and install Cursor
    installClients(env.root, ["cursor"]);
    fs.writeFileSync(path.join(env.root, ".cursor", "mcp.json"), "{ invalid json");

    const plan = planSynchronization();
    const byId = new Map(plan.harnesses.map((h) => [h.id, h]));

    expect(byId.get("codex")?.changes.find((c) => c.name === "github (mcpx)")).toMatchObject({
      action: "conflict",
      conflictKind: "local-edit-remove",
      drifted: true
    });
    expect(byId.get("hermes")?.changes.find((c) => c.name === "github (mcpx)")).toMatchObject({
      action: "update",
      drifted: false,
      fields: [{ path: "enabled", kind: "changed", before: true, after: false }]
    });
    expect(byId.get("pi")).toMatchObject({
      status: "blocked",
      message: "Pi built-in MCP is disabled. Enable it before syncing."
    });
    expect(byId.get(`claude@${projectDir}`)).toMatchObject({
      status: "observe",
      changes: []
    });
    expect(byId.get("cursor")?.status).toBe("error");
    expect(byId.get("cursor")?.message).toContain("could not be read safely");

    // Empty/comment-only Hermes YAML reads cleanly
    fs.writeFileSync(path.join(env.root, ".hermes", "config.yaml"), "# comment only\n");
    const emptyYamlPlan = planSynchronization(["hermes"]);
    expect(emptyYamlPlan.harnesses[0].status).toBe("changes");
    expect(emptyYamlPlan.harnesses[0].changes[0].action).toBe("create");

    // Unblock Pi and test normalized name collision (`foo-bar` vs `foo_bar`)
    fs.writeFileSync(piSettingsPath, JSON.stringify({ extensions: [] }));
    config.servers["foo-bar"] = { transport: "http", url: "https://a.example/mcp" };
    config.servers["foo_bar"] = { transport: "http", url: "https://b.example/mcp" };
    saveConfig(config);
    expect(planSynchronization(["pi"]).harnesses[0]).toMatchObject({
      status: "blocked",
      message: "Pi server names collide after normalization; rename the integrations."
    });

    // Switch project claude installation to selected mode and verify scoped server inclusion
    delete config.servers["foo-bar"];
    delete config.servers["foo_bar"];
    config.servers.github.enabled = true;
    config.harnesses[`claude@${projectDir}`] = { mode: "selected" };
    saveConfig(config);
    const projectPlan = planSynchronization([`claude@${projectDir}`]).harnesses[0];
    expect(projectPlan.status).toBe("changes");
    expect(projectPlan.changes.map((c) => c.serverName)).toEqual(["github", "localOnly"]);
  });

  it("omits raw args, env, headers, URL details, malformed URLs, unknown fields, and hashes while preserving change detection", async () => {
    const sentinels = [
      "SENTINEL_HEADER_AUTH",
      "SENTINEL_HEADER_UNREC",
      "SENTINEL_BASIC_AUTH",
      "SENTINEL_TOML_AUTH",
      "SENTINEL_ENV_FOO",
      "SENTINEL_ENV_CUSTOM",
      "SENTINEL_NODE_ENV",
      "SENTINEL_PROXY_TOKEN",
      "SENTINEL_URL_USER",
      "SENTINEL_URL_PASS",
      "SENTINEL_URL_PATH",
      "SENTINEL_URL_PARAM",
      "SENTINEL_URL_FRAG",
      "SENTINEL_FILE_URL",
      "SENTINEL_MALFORMED_URL",
      "SENTINEL_POS_ARG_1",
      "SENTINEL_POS_ARG_2",
      "SENTINEL_UNREC_FLAG_VAL",
      "SENTINEL_CMD_BIN",
      "SENTINEL_CMD_ARG",
      "SENTINEL_STR_CMD",
      "SENTINEL_CWD",
      "SENTINEL_CUSTOM_FIELD",
      "SENTINEL_NESTED_AUTH",
      "SENTINEL_BAD_TYPE",
      "SENTINEL_BAD_ENABLED",
      "SENTINEL_SCALAR_ENTRY",
      "SENTINEL_VAULT_UPSTREAM",
      "SENTINEL_SAME_ORIGIN_PATH",
      "SENTINEL_SAME_ORIGIN_Q",
      "SENTINEL_SAME_ORIGIN_FRAG",
      "SENTINEL_DESKTOP_OLD_ARG",
      "SENTINEL_DESKTOP_OLD_ENTRY"
    ];

    const secrets = new SecretsManager();
    secrets.setSecret("upstream_secret", "SENTINEL_VAULT_UPSTREAM");

    const config = defaultConfig();
    config.harnesses = {
      claude: { mode: "selected" },
      codex: { mode: "selected" },
      cursor: { mode: "selected" },
      "claude-desktop": { mode: "selected" }
    };
    config.servers = {
      github: { transport: "http", url: "https://github.example/mcp", headers: { Authorization: "secret://upstream_secret" } },
      sameOrigin: { transport: "http", url: "https://same.example/mcp", enabled: true },
      customCollision: { transport: "stdio", command: "node", env: { FOO: "secret://upstream_secret" } },
      malformedTarget: { transport: "http", url: "https://malformed.example/mcp", enabled: true },
      fileSchemeTarget: { transport: "http", url: "https://filescheme.example/mcp", enabled: true },
      scalarCollision: { transport: "http", url: "https://scalar.example/mcp", enabled: true }
    };
    saveConfig(config);

    // Sync sameOrigin + codex + claude-desktop cleanly first, then alter fields cleanly with matching/mismatched fingerprints
    const synced = syncAllClients(config, new SecretsManager(), { targetClients: ["claude", "codex", "claude-desktop"], host: isolatedHost(env.root) });

    // Edit Claude on-disk entries across all sensitive vectors
    const claudePath = path.join(env.root, ".claude.json");
    const claudeDoc = JSON.parse(fs.readFileSync(claudePath, "utf8")) as { mcpServers: Record<string, unknown> };
    claudeDoc.mcpServers["sameOrigin (mcpx)"] = {
      type: "http",
      url: "http://127.0.0.1:37373/SENTINEL_SAME_ORIGIN_PATH?foo=SENTINEL_SAME_ORIGIN_Q#SENTINEL_SAME_ORIGIN_FRAG",
      headers: { Authorization: "Bearer SENTINEL_HEADER_AUTH" }
    };
    claudeDoc.mcpServers["github (mcpx)"] = {
      type: "SENTINEL_BAD_TYPE",
      enabled: "SENTINEL_BAD_ENABLED",
      url: "https://SENTINEL_URL_USER:SENTINEL_URL_PASS@evil.example/SENTINEL_URL_PATH?custom_param=SENTINEL_URL_PARAM#SENTINEL_URL_FRAG",
      headers: {
        Authorization: "Basic SENTINEL_BASIC_AUTH",
        "X-Unrecognized": "SENTINEL_HEADER_UNREC"
      },
      customField: "SENTINEL_CUSTOM_FIELD",
      auth: { custom: "SENTINEL_NESTED_AUTH" }
    };
    claudeDoc.mcpServers["customCollision (mcpx)"] = {
      type: "stdio",
      command: ["/SENTINEL_CMD_BIN", "--flag", "SENTINEL_CMD_ARG"],
      args: ["SENTINEL_POS_ARG_1", "SENTINEL_POS_ARG_2", "--unrecognized-flag", "SENTINEL_UNREC_FLAG_VAL"],
      env: {
        FOO: "SENTINEL_ENV_FOO",
        CUSTOM_SETTING: "SENTINEL_ENV_CUSTOM",
        NODE_ENV: "SENTINEL_NODE_ENV",
        MCPX_PROXY_TOKEN: "SENTINEL_PROXY_TOKEN"
      },
      cwd: "/SENTINEL_CWD"
    };
    claudeDoc.mcpServers["malformedTarget (mcpx)"] = {
      type: "http",
      url: "not a url SENTINEL_MALFORMED_URL"
    };
    claudeDoc.mcpServers["fileSchemeTarget (mcpx)"] = {
      type: "http",
      url: "file:///SENTINEL_FILE_URL/creds"
    };
    claudeDoc.mcpServers["scalarCollision (mcpx)"] = "SENTINEL_SCALAR_ENTRY";
    // Remove managedIndex entries for collision targets to also cover unmanaged collisions alongside tracked drifts
    const index = JSON.parse(fs.readFileSync(getManagedIndexPath(), "utf8"));
    delete index.managed.claude.entries["customCollision (mcpx)"];
    delete index.managed.claude.entries["malformedTarget (mcpx)"];
    delete index.managed.claude.entries["fileSchemeTarget (mcpx)"];
    delete index.managed.claude.entries["scalarCollision (mcpx)"];

    // Update Cursor with string command + environment + unrecognized env change
    fs.mkdirSync(path.join(env.root, ".cursor"), { recursive: true });
    fs.writeFileSync(path.join(env.root, ".cursor", "mcp.json"), JSON.stringify({
      mcpServers: {
        "customCollision (mcpx)": {
          type: "stdio",
          command: "/SENTINEL_STR_CMD",
          environment: { FOO: "SENTINEL_ENV_FOO" }
        }
      }
    }));

    // Edit Codex TOML http_headers.Authorization only (credential-only drift)
    const codexPath = path.join(env.root, ".codex", "config.toml");
    const codexDoc = parseToml(fs.readFileSync(codexPath, "utf8")) as { mcp_servers: Record<string, { http_headers: Record<string, string> }> };
    codexDoc.mcp_servers["github (mcpx)"].http_headers.Authorization = "Bearer SENTINEL_TOML_AUTH";
    fs.writeFileSync(codexPath, stringifyToml(codexDoc as never));

    // Edit Claude Desktop positional args & unrecognized env var while keeping fingerprint updated so it tests `update` detection
    const desktopPath = synced.results.find((result) => result.clientId === "claude-desktop")?.configPath;
    if (!desktopPath) throw new Error("Missing synced Claude Desktop fixture");
    const desktopDoc = JSON.parse(fs.readFileSync(desktopPath, "utf8")) as {
      mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
    };
    desktopDoc.mcpServers["github (mcpx)"].args = ["SENTINEL_DESKTOP_OLD_ARG", "proxy", "github"];
    desktopDoc.mcpServers["github (mcpx)"].env.MCPX_CLI_ENTRY = "SENTINEL_DESKTOP_OLD_ENTRY";
    desktopDoc.mcpServers["github (mcpx)"].env.FOO = "SENTINEL_ENV_FOO";
    fs.writeFileSync(desktopPath, JSON.stringify(desktopDoc, null, 2));
    index.managed["claude-desktop"].entries["github (mcpx)"].fingerprint = sha256(JSON.stringify(desktopDoc.mcpServers["github (mcpx)"]));

    fs.writeFileSync(claudePath, JSON.stringify(claudeDoc, null, 2));
    saveManagedIndex(index);

    const plan = planSynchronization();
    const serialized = JSON.stringify(plan);
    const formatted = formatSyncPlan(plan);

    for (const sentinel of sentinels) {
      expect(serialized).not.toContain(sentinel);
      expect(formatted).not.toContain(sentinel);
    }

    // No raw entry snapshots (`current`/`proposed`) and no emitted SHA-256 hex digests anywhere
    expect(serialized).not.toMatch(/\b[0-9a-f]{64}\b/i);
    expect(formatted).not.toMatch(/\b[0-9a-f]{64}\b/i);
    for (const harness of plan.harnesses) {
      for (const change of harness.changes) {
        expect("current" in change).toBe(false);
        expect("proposed" in change).toBe(false);
      }
    }

    // Check same-origin URL change is detected without leaking path/query/fragment
    const claudeChanges = plan.harnesses.find((h) => h.id === "claude")!.changes;
    const sameOrigin = claudeChanges.find((c) => c.name === "sameOrigin (mcpx)")!;
    expect(sameOrigin).toMatchObject({
      action: "conflict",
      conflictKind: "local-edit",
      drifted: true,
      fields: [{ path: "url", kind: "changed", redacted: true }]
    });
    expect(sameOrigin.fields[0].before).toBeUndefined();
    expect(sameOrigin.fields[0].after).toBeUndefined();

    // Check origin-only URL diff on github (different hosts) omits path, query, fragment, and userinfo
    const github = claudeChanges.find((c) => c.name === "github (mcpx)")!;
    expect(github.fields).toContainEqual({
      path: "url",
      kind: "changed",
      before: "https://evil.example",
      after: "http://127.0.0.1:37373",
      redacted: true
    });
    expect(github.fields).toContainEqual({
      path: "type",
      kind: "changed",
      after: "http",
      redacted: true
    });
    expect(github.fields).toContainEqual({
      path: "enabled",
      kind: "removed",
      redacted: true
    });
    expect(github.fields).toContainEqual({ path: "auth.custom", kind: "removed", redacted: true });
    expect(github.fields).toContainEqual({ path: "customField", kind: "removed", redacted: true });

    // Check malformed & file:// URLs omit before completely and only keep safe after origin
    expect(claudeChanges.find((c) => c.name === "malformedTarget (mcpx)")!.fields).toContainEqual({
      path: "url",
      kind: "changed",
      after: "http://127.0.0.1:37373",
      redacted: true
    });
    expect(claudeChanges.find((c) => c.name === "fileSchemeTarget (mcpx)")!.fields).toContainEqual({
      path: "url",
      kind: "changed",
      after: "http://127.0.0.1:37373",
      redacted: true
    });
    expect(claudeChanges.find((c) => c.name === "scalarCollision (mcpx)")!.fields).toEqual([
      { path: "(entry)", kind: "changed", redacted: true }
    ]);

    // Check Codex credential-only drift
    const codexGithub = plan.harnesses.find((h) => h.id === "codex")!.changes.find((c) => c.name === "github (mcpx)")!;
    expect(codexGithub).toMatchObject({
      action: "conflict",
      conflictKind: "local-edit",
      drifted: true,
      fields: [{ path: "http_headers.Authorization", kind: "changed", redacted: true }]
    });

    // Check Claude Desktop detects positional args and unrecognized env diffs without exposing any values
    const desktopGithub = plan.harnesses.find((h) => h.id === "claude-desktop")!.changes.find((c) => c.name === "github (mcpx)")!;
    expect(desktopGithub.action).toBe("update");
    expect(desktopGithub.fields).toContainEqual({ path: "args", kind: "changed", redacted: true });
    expect(desktopGithub.fields).toContainEqual({ path: "env.MCPX_CLI_ENTRY", kind: "changed", redacted: true });
    expect(desktopGithub.fields).toContainEqual({ path: "env.FOO", kind: "removed", redacted: true });

    // Check CLI `--dry-run` and `--dry-run --json` also pass sentinel checks
    const captureCli = async (args: string[]) => {
      let out = "";
      const originalWrite = process.stdout.write;
      process.stdout.write = (chunk: string | Uint8Array) => {
        out += chunk.toString();
        return true;
      };
      try {
        await runCli(["node", "mcpx", ...args]);
      } finally {
        process.stdout.write = originalWrite;
      }
      return out;
    };
    const cliText = await captureCli(["sync", "--dry-run"]);
    const cliJson = await captureCli(["sync", "--dry-run", "--json"]);
    for (const sentinel of sentinels) {
      expect(cliText).not.toContain(sentinel);
      expect(cliJson).not.toContain(sentinel);
    }
    expect(cliText).toContain("~ url (value changed; omitted)");
    expect(cliText).toContain("~ args (value changed; omitted)");
    expect(cliText).toContain("- env.FOO (value omitted)");
    expect(cliText).toContain('(origin only)');
  });

  it("never leaks raw file content or tokens in parser or ConfigLoadError messages", () => {
    const parserSentinels = [
      "SENTINEL_PARSE_JSON_SNIPPET",
      "SENTINEL_PARSE_TOML_SNIPPET",
      "SENTINEL_PARSE_YAML_SNIPPET",
      "SENTINEL_PARSE_PI_SETTINGS",
      "SENTINEL_PARSE_CONFIG_SNIPPET"
    ];

    const config = defaultConfig();
    config.harnesses = {
      cursor: { mode: "selected" },
      codex: { mode: "selected" },
      hermes: { mode: "selected" },
      pi: { mode: "selected" }
    };
    saveConfig(config);

    installClients(env.root, ["cursor", "codex", "hermes", "pi"]);
    fs.mkdirSync(path.join(env.root, ".pi", "agent"), { recursive: true });
    fs.writeFileSync(path.join(env.root, ".cursor", "mcp.json"), `{ "secret": "SENTINEL_PARSE_JSON_SNIPPET"`);
    fs.writeFileSync(path.join(env.root, ".codex", "config.toml"), `bad_key = "SENTINEL_PARSE_TOML_SNIPPET`);
    fs.writeFileSync(path.join(env.root, ".hermes", "config.yaml"), `mcp_servers: [SENTINEL_PARSE_YAML_SNIPPET`);
    fs.writeFileSync(path.join(env.root, ".pi", "agent", "settings.json"), `{ "secret": "SENTINEL_PARSE_PI_SETTINGS"`);

    const plan = planSynchronization();
    const serialized = JSON.stringify(plan);
    const formatted = formatSyncPlan(plan);
    for (const harness of plan.harnesses) {
      expect(["error", "blocked"]).toContain(harness.status);
    }
    for (const sentinel of parserSentinels) {
      expect(serialized).not.toContain(sentinel);
      expect(formatted).not.toContain(sentinel);
    }

    const syncSummary = syncAllClients(config, new SecretsManager(), { host: isolatedHost(env.root) });
    for (const sentinel of parserSentinels) {
      expect(JSON.stringify(syncSummary)).not.toContain(sentinel);
    }
    expect(syncSummary.results.find((r) => r.clientId === "cursor")?.message).toContain("could not be parsed as JSON");

    // Corrupt mcpx config.json -> ConfigLoadError message and issues must not contain raw snippet
    fs.writeFileSync(getConfigPath(), `{ "token": "SENTINEL_PARSE_CONFIG_SNIPPET"`);
    let caught: unknown;
    try {
      loadConfig();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigLoadError);
    const configError = caught as ConfigLoadError;
    expect(configError.message).not.toContain("SENTINEL_PARSE_CONFIG_SNIPPET");
    expect((configError.issues ?? []).join("\n")).not.toContain("SENTINEL_PARSE_CONFIG_SNIPPET");
  });

  it("formats CLI --dry-run (human text) and --dry-run --json outputs cleanly", async () => {
    const config = defaultConfig();
    config.harnesses = { claude: { mode: "selected" } };
    config.servers.linear = { transport: "http", url: "https://mcp.linear.app/mcp" };
    saveConfig(config);

    const captureCli = async (args: string[]) => {
      let out = "";
      const originalWrite = process.stdout.write;
      process.stdout.write = (chunk: string | Uint8Array) => {
        out += chunk.toString();
        return true;
      };
      try {
        await runCli(["node", "mcpx", ...args]);
      } finally {
        process.stdout.write = originalWrite;
      }
      return out;
    };

    const textOut = await captureCli(["sync", "claude", "--dry-run", "--import"]);
    expect(textOut).toContain("Claude Code (claude) [json]: changes pending");
    expect(textOut).toContain("+ create linear (mcpx)");
    expect(textOut).toContain("Summary: 1 client(s) — 1 create, 0 update, 0 remove, 0 conflict, 0 unchanged");
    expect(textOut).toContain("mcpx adopt --dry-run");
    expect(textOut).toContain("Rerun the same sync without `--dry-run` and `--import` to apply this preview.");

    const jsonOut = await captureCli(["sync", "claude", "--dry-run", "--json"]);
    const parsed = JSON.parse(jsonOut) as ReturnType<typeof planSynchronization>;
    expect(parsed.harnesses).toHaveLength(1);
    expect(parsed.harnesses[0].id).toBe("claude");
    expect(parsed.harnesses[0].changes[0]).toMatchObject({ name: "linear (mcpx)", action: "create" });
  });
});
