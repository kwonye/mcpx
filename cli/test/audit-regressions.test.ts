import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";
import { SecretsManager } from "../src/core/secrets.js";
import { withManagedIndexLock } from "../src/core/managed-index-lock.js";
import { applyWrites, listOperations, rollbackOperation, snapshot } from "../src/core/operations.js";
import { getStateRoot } from "../src/core/paths.js";
import { parseAmpArgs, parseCopilotArgs, parseDroidArgs, parseGeminiArgs } from "../src/compat/modern.js";
import { parseOpenClawArgs } from "../src/compat/openclaw.js";
import { parseHermesArgs } from "../src/compat/hermes.js";
import { setupTempEnv } from "./helpers.js";

describe("audit regressions", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()!();
  });

  it("SecretsManager batches reads and invalidates mtime cache on external updates", () => {
    const env = setupTempEnv("mcpx-secrets-cache-");
    cleanups.push(env.restore);

    const storePath = path.join(env.root, "custom-secrets.enc");
    const writer = new SecretsManager(storePath);
    writer.setSecret("TOKEN_A", "val-a");
    writer.setSecret("TOKEN_B", "val-b");

    const reader = new SecretsManager(storePath);
    expect(reader.getAllSecrets()).toEqual({ TOKEN_A: "val-a", TOKEN_B: "val-b" });

    // External update through a separate SecretsManager instance
    writer.setSecret("TOKEN_B", "val-b-2");
    writer.setSecret("TOKEN_C", "val-c");
    expect(reader.getSecret("TOKEN_B")).toBe("val-b-2");
    expect(reader.getAllSecrets()).toEqual({ TOKEN_A: "val-a", TOKEN_B: "val-b-2", TOKEN_C: "val-c" });
  });

  it("withManagedIndexLock throws immediately on non-EEXIST errors", () => {
    const env = setupTempEnv("mcpx-lock-eexist-");
    cleanups.push(env.restore);

    // Creating a regular file where a parent directory is expected triggers ENOTDIR / EEXIST before spinning.
    const fileAsDir = path.join(env.root, "not-a-dir");
    fs.writeFileSync(fileAsDir, "x");
    const started = Date.now();
    expect(() => withManagedIndexLock(path.join(fileAsDir, "index.lock"), () => "never", 5000)).toThrow();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("operations stores snapshots under operations/snapshots and prunes completed history beyond 50", () => {
    const env = setupTempEnv("mcpx-ops-prune-");
    cleanups.push(env.restore);

    const target = path.join(env.root, "note.txt");
    for (let i = 0; i < 55; i++) {
      const before = snapshot(target);
      const after = { kind: "file" as const, content: Buffer.from(`v${i}`).toString("base64"), mode: 0o644 };
      applyWrites(`op-${i}`, [{ path: target, before, after }]);
    }

    const remaining = listOperations();
    expect(remaining.length).toBe(50);

    const newest = remaining[0];
    const snapFile = path.join(getStateRoot(), "mcpx", "operations", "snapshots", `${newest.id}.json`);
    expect(fs.existsSync(snapFile)).toBe(true);
    if (process.platform !== "win32") {
      expect(fs.statSync(snapFile).mode & 0o777).toBe(0o600);
    }

    rollbackOperation(newest.id);
    expect(fs.readFileSync(target, "utf8")).toBe("v53");
  });

  it("parses modern compat commands with headers, env, and -- stdio separator", () => {
    expect(parseGeminiArgs(["srv", "-H", "X-Key: val", "https://example.com/mcp", "--transport", "http"]).normalizedArgs).toEqual([
      "srv", "https://example.com/mcp", "--header", "X-Key=val", "--transport", "http"
    ]);
    expect(parseCopilotArgs(["srv", "-e", "A=1", "--tools", "read", "--", "npx", "-y", "pkg"]).normalizedArgs).toEqual([
      "srv", "--env", "A=1", "--", "npx", "-y", "pkg"
    ]);
    expect(parseAmpArgs(["srv", "--", "node", "index.js", "--flag"]).normalizedArgs).toEqual([
      "srv", "--", "node", "index.js", "--flag"
    ]);
    expect(parseDroidArgs(["srv", "--type", "http", "https://example.com/mcp", "--no-oauth"]).normalizedArgs).toEqual([
      "srv", "https://example.com/mcp", "--transport", "http"
    ]);
    expect(parseOpenClawArgs(["srv", "--command", "npx", "--arg", "--yes", "--arg", "pkg"])).toEqual({
      name: "srv",
      spec: { transport: "stdio", command: "npx", args: ["--yes", "pkg"] }
    });
    expect("error" in parseHermesArgs(["srv", "--url", "https://a.example", "--command", "npx"])).toBe(true);
  });
});
