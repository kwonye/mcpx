// Repository conventions enforced as code instead of agent-facing prose.
// When a check fails, fix the code. Allowlists only shrink: remove an entry
// once its exception is gone, never add one for new code.
import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";

const repo = path.resolve(import.meta.dir, "../..");
const rel = (file: string) => path.relative(repo, file).split(path.sep).join("/");

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.name === "node_modules") return [];
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const sourceRoots = ["cli/src", "app/src"].map(root => path.join(repo, root));
const sourceFiles = sourceRoots.flatMap(walk);
const tsFiles = sourceFiles.filter(file => /\.tsx?$/.test(file));
const parsed = new Map(tsFiles.map(file => [file, ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)]));

function visit(node: ts.Node, fn: (node: ts.Node) => void): void {
  fn(node);
  ts.forEachChild(node, child => visit(child, fn));
}

function findNodes(predicate: (node: ts.Node) => boolean): Map<string, string[]> {
  const hits = new Map<string, string[]>();
  for (const [file, source] of parsed) {
    visit(source, node => {
      if (!predicate(node)) return;
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      hits.set(rel(file), [...(hits.get(rel(file)) ?? []), `${rel(file)}:${line}`]);
    });
  }
  return hits;
}

const packageJson = (pkg: "cli" | "app") => JSON.parse(fs.readFileSync(path.join(repo, pkg, "package.json"), "utf8")) as {
  type?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
};
const allDeps = (pkg: "cli" | "app") => ({ ...packageJson(pkg).dependencies, ...packageJson(pkg).devDependencies });

describe("ES modules and TypeScript", () => {
  it("keeps source in TypeScript", () => {
    const disallowed = sourceFiles.filter(file => /\.(c|m)?jsx?$/.test(file)).map(rel);
    expect(disallowed).toEqual([]);
  });

  it("uses ESM syntax, not require() or module.exports", () => {
    const hits = findNodes(node =>
      (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require")
      || (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "module" && node.name.text === "exports"));
    expect([...hits.values()].flat()).toEqual([]);
  });

  it("declares the CLI package as an ES module", () => {
    expect(packageJson("cli").type).toBe("module");
  });
});

describe("validation", () => {
  // Parse external data with zod schemas. Existing unchecked casts are tracked
  // here so that the count can only go down.
  const jsonCastAllowlist: Record<string, number> = {
    "cli/src/adapters/catalogue.ts": 1,
    "cli/src/core/oauth.ts": 1,
    "cli/src/core/plugin-cache.ts": 2,
    "cli/src/core/update.ts": 1,
    "cli/src/gateway/server.ts": 3,
    "cli/src/util/fs.ts": 1
  };

  it("does not add unchecked `JSON.parse(...) as T` casts", () => {
    const unwrap = (node: ts.Expression): ts.Expression => ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;
    const hits = findNodes(node => {
      if (!ts.isAsExpression(node) && !ts.isTypeAssertionExpression(node)) return false;
      const inner = unwrap(node.expression);
      return ts.isCallExpression(inner) && inner.expression.getText() === "JSON.parse";
    });
    const counts = Object.fromEntries([...hits].map(([file, lines]) => [file, lines.length]));
    const grown = Object.entries(counts).filter(([file, count]) => count > (jsonCastAllowlist[file] ?? 0));
    expect(grown.map(([file]) => hits.get(file))).toEqual([]);
    const stale = Object.entries(jsonCastAllowlist).filter(([file, count]) => (counts[file] ?? 0) < count);
    expect(stale.map(([file]) => `${file}: lower its allowlist count to ${counts[file] ?? 0}`)).toEqual([]);
  });

  it("uses zod as the only validation library", () => {
    const others = ["ajv", "joi", "yup", "valibot", "superstruct", "io-ts", "class-validator", "@sinclair/typebox", "arktype", "runtypes"];
    for (const pkg of ["cli", "app"] as const) expect(Object.keys(allDeps(pkg)).filter(dep => others.includes(dep))).toEqual([]);
  });
});

describe("desktop styling", () => {
  it("uses plain CSS files without CSS frameworks or CSS-in-JS", () => {
    const frameworks = /^(tailwindcss|@tailwindcss\/.*|bootstrap|react-bootstrap|styled-components|@emotion\/.*|sass|less|stylus|@mui\/.*|@chakra-ui\/.*|antd|@mantine\/.*|unocss|@unocss\/.*|windicss|@vanilla-extract\/.*|@stitches\/.*|bulma|daisyui)$/;
    expect(Object.keys(allDeps("app")).filter(dep => frameworks.test(dep))).toEqual([]);
    expect(sourceFiles.filter(file => /\.(scss|sass|less|styl)$/.test(file)).map(rel)).toEqual([]);
  });
});

describe("tests", () => {
  // Core modules that predate this check and are covered only indirectly.
  const untestedCoreAllowlist = [
    "config-repair",
    "error-reporting",
    "identifiers",
    "marketplace-defaults",
    "native-document",
    "proxy",
    "registry-client",
    "update-manager"
  ];

  it("gives every cli/src/core module a direct test import", () => {
    const testSources = walk(path.join(repo, "cli/test")).filter(file => /\.tsx?$/.test(file)).map(file => fs.readFileSync(file, "utf8")).join("\n");
    const modules = fs.readdirSync(path.join(repo, "cli/src/core")).filter(file => file.endsWith(".ts") && file !== "index.ts").map(file => file.slice(0, -3));
    const untested = modules.filter(name => !new RegExp(`src/core/${name.replace(/[-]/g, "\\-")}\\.js["']`).test(testSources));
    expect(untested.filter(name => !untestedCoreAllowlist.includes(name))).toEqual([]);
    expect(untestedCoreAllowlist.filter(name => !untested.includes(name)).map(name => `${name}: now tested, remove it from the allowlist`)).toEqual([]);
  });
});

describe("secrets", () => {
  it("encrypts only through the shared secrets store", () => {
    const hits = findNodes(node => ts.isPropertyAccessExpression(node) && ["createCipheriv", "createDecipheriv"].includes(node.name.text));
    expect([...hits.keys()].filter(file => file !== "cli/src/core/secrets.ts")).toEqual([]);
  });
});

describe("MCP SDK", () => {
  it("pins the CLI and desktop to the same SDK 2.x and zod ranges", () => {
    const shared = ["@modelcontextprotocol/client", "@modelcontextprotocol/node", "@modelcontextprotocol/server", "zod"];
    for (const dep of shared) expect({ dep, app: allDeps("app")[dep] }).toEqual({ dep, app: allDeps("cli")[dep] });
    for (const dep of shared.slice(0, 3)) expect(allDeps("cli")[dep]).toMatch(/^\^?2\./);
  });
});

describe("agent-facing docs", () => {
  const docs = [
    ...walk(repo).filter(file => path.basename(file) === "AGENTS.md" && !rel(file).includes("node_modules")),
    path.join(repo, "README.md"),
    ...fs.readdirSync(path.join(repo, "docs")).filter(file => file.endsWith(".md")).map(file => path.join(repo, "docs", file))
  ].filter(file => fs.existsSync(file));
  // Build outputs (dist/, out/) are excluded; they exist only after a build.
  const repoPath = /^(cli|app|docs|\.github\/(workflows|scripts)|\.githooks)\/(?!dist\b|out\b)[\w./@-]+$/;

  it("only names repository paths that exist", () => {
    const missing: string[] = [];
    for (const doc of docs) {
      const text = fs.readFileSync(doc, "utf8");
      for (const [, token] of text.matchAll(/`([^`\s]+)`/g)) {
        if (repoPath.test(token) && !token.includes("*") && !fs.existsSync(path.join(repo, token))) missing.push(`${rel(doc)}: ${token}`);
      }
      for (const [, target] of text.matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)/g)) {
        if (!fs.existsSync(path.resolve(path.dirname(doc), target))) missing.push(`${rel(doc)}: ${target}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("only shows mcpx commands that exist", () => {
    // Read the real command tree rather than guessing from source.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "mcpx-help-"));
    const help = Bun.spawnSync(["bun", "src/cli.ts", "--help"], { cwd: path.join(repo, "cli"), env: { ...process.env, HOME: home, MCPX_NO_UPDATE: "1" } }).stdout.toString();
    fs.rmSync(home, { recursive: true, force: true });
    const names = new Set([...help.split("Commands:")[1]?.matchAll(/^  ([a-z][\w-]*)/gm) ?? []].map(([, name]) => name));
    const compatSource = fs.readFileSync(path.join(repo, "cli/src/compat/index.ts"), "utf8");
    for (const [, name] of compatSource.matchAll(/argv\[0\] === "([\w-]+)"/g)) names.add(name);
    for (const [, quoted, bare] of compatSource.matchAll(/^\s*(?:"([\w-]+)"|([\w-]+)):\s*parse\w+Args,/gm)) names.add(quoted ?? bare);
    const missing: string[] = [];
    for (const doc of docs) {
      const text = fs.readFileSync(doc, "utf8");
      const fenced = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].flatMap(([, body]) => body.split("\n"));
      const inline = [...text.matchAll(/`(mcpx [^`]+)`/g)].map(([, code]) => code).filter(code => code.split(/\s+/).length >= 3);
      for (const line of [...fenced, ...inline]) {
        const match = /^\s*(?:\$\s+)?mcpx\s+([a-z][\w-]*)/.exec(line);
        if (match && !names.has(match[1])) missing.push(`${rel(doc)}: mcpx ${match[1]}`);
      }
    }
    expect(names.size).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });

  it("only names package scripts that exist", () => {
    const scripts = new Set([...Object.keys(packageJson("cli").scripts ?? {}), ...Object.keys(packageJson("app").scripts ?? {})]);
    const missing: string[] = [];
    for (const doc of docs) {
      for (const [, script] of fs.readFileSync(doc, "utf8").matchAll(/\bbun run ([\w:-]+)/g)) {
        if (!scripts.has(script)) missing.push(`${rel(doc)}: bun run ${script}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
