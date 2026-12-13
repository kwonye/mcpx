import { parseCompatibilityArgs } from "../compat/index.js";
import type { UpstreamServerSpec } from "../types.js";

export function tokenizeCommandLine(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let quote: "'" | "\"" | null = null;
  let escaping = false;

  for (const char of command.trim()) {
    if (escaping) {
      current += char;
      hasToken = true;
      escaping = false;
      continue;
    }

    if (char === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }

    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }

    if (char === "'" || char === "\"") {
      quote = char;
      hasToken = true;
      continue;
    }

    if (/\s/.test(char)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }

    current += char;
    hasToken = true;
  }

  if (escaping) {
    current += "\\";
    hasToken = true;
  }

  if (quote) {
    throw new Error("Unterminated quoted string.");
  }

  if (hasToken) {
    tokens.push(current);
  }

  return tokens;
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function parseKeyValueFlag(value: string, label: string): [string, string] {
  const split = value.indexOf("=");
  if (split <= 0 || split >= value.length - 1) {
    throw new Error(`Invalid ${label} format: ${value}. Use KEY=VALUE.`);
  }
  return [value.slice(0, split), value.slice(split + 1)];
}

export function parseCliAddCommand(command: string): { name: string; spec: UpstreamServerSpec; force?: boolean } {
  let trimmed = command.trim();
  if (trimmed.startsWith("mcpx ")) {
    trimmed = trimmed.slice(5).trim();
  }

  const parts = tokenizeCommandLine(trimmed);
  const sepIndex = parts.indexOf("--");
  const preSep = sepIndex === -1 ? parts : parts.slice(0, sepIndex);
  const postSep = sepIndex === -1 ? [] : parts.slice(sepIndex);
  const force = preSep.includes("--force");
  const parseParts = [...preSep.filter((part) => part !== "--force"), ...postSep];

  let parsed: { name: string; spec: UpstreamServerSpec };
  if (parseParts[0] === "add") {
    parsed = parseStandardAdd(parseParts.slice(1));
  } else {
    const compat = parseCompatibilityArgs(parseParts);
    if (compat.client !== null) {
      if (compat.error) {
        throw new Error(compat.error);
      }
      parsed = parseStandardAdd(compat.normalizedArgs ?? []);
    } else {
      throw new Error(
        'Unrecognized command. Supported forms: "add <name> <url|command>", "claude mcp add ...", "codex mcp add ...", "qwen mcp add ...", "gemini mcp add ...", "copilot mcp add ...", "amp mcp add ...", "droid mcp add ...", "code --add-mcp ...", "openclaw mcp add ...", "hermes mcp add ...".'
      );
    }
  }
  return force ? { ...parsed, force: true } : parsed;
}

function normalizeHeaderInput(value: string): string {
  const eq = value.indexOf("=");
  const colon = value.indexOf(":");
  if (colon > 0 && (eq === -1 || colon < eq)) {
    return `${value.slice(0, colon).trim()}=${value.slice(colon + 1).trim()}`;
  }
  return value;
}

function parseStandardAdd(args: string[]): { name: string; spec: UpstreamServerSpec } {
  const header: string[] = [];
  const env: string[] = [];
  let cwd: string | undefined;
  let transport: "auto" | "http" | "stdio" = "auto";
  const values: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--transport") {
      if (i + 1 >= args.length) throw new Error("Missing value for --transport.");
      const val = args[++i].toLowerCase();
      if (val !== "auto" && val !== "http" && val !== "stdio") {
        throw new Error(`Invalid transport "${val}". Use auto, http, or stdio.`);
      }
      transport = val;
    } else if (arg === "--header" || arg === "-H") {
      if (i + 1 >= args.length) throw new Error("Missing value for --header.");
      header.push(normalizeHeaderInput(args[++i]));
    } else if (arg === "--env" || arg === "-e") {
      if (i + 1 >= args.length) throw new Error("Missing value for --env.");
      env.push(args[++i]);
    } else if (arg === "--cwd") {
      if (i + 1 >= args.length) throw new Error("Missing value for --cwd.");
      cwd = args[++i];
    } else if (arg === "--force") {
      // Already handled above before `--`.
    } else if (arg === "--") {
      values.push(...args.slice(i + 1));
      break;
    } else {
      values.push(arg);
    }
  }

  return buildServerSpec(values, { header, env, cwd, transport });
}

function buildServerSpec(
  values: string[],
  options: { header: string[]; env: string[]; cwd?: string; transport?: "auto" | "http" | "stdio" }
): { name: string; spec: UpstreamServerSpec } {
  if (values.length < 2) {
    throw new Error("Usage: add [--transport auto|http|stdio] <name> <url|command> [args...]");
  }

  const name = values[0] ?? "";
  const target = values[1] ?? "";
  const trailing = values.slice(2);
  const requestedTransport = options.transport ?? "auto";
  const transport = requestedTransport === "auto"
    ? (isHttpUrl(target) && trailing.length === 0 ? "http" : "stdio")
    : requestedTransport;

  if (transport === "http") {
    if (values.length !== 2) {
      throw new Error("HTTP upstream usage: add <name> --transport http <url>");
    }
    if (!isHttpUrl(target)) {
      throw new Error(`Invalid HTTP URL: ${target}`);
    }
    if (options.env.length > 0 || options.cwd) {
      throw new Error("--env/--cwd are only valid for stdio transport.");
    }

    const headers: Record<string, string> = {};
    for (const item of options.header) {
      const [key, value] = parseKeyValueFlag(item, "header");
      headers[key] = value;
    }

    return {
      name,
      spec: {
        transport: "http",
        url: target,
        headers: Object.keys(headers).length > 0 ? headers : undefined
      }
    };
  }

  if (options.header.length > 0) {
    throw new Error("--header is only valid for HTTP transport.");
  }

  const env: Record<string, string> = {};
  for (const item of options.env) {
    const [key, value] = parseKeyValueFlag(item, "env");
    env[key] = value;
  }

  return {
    name,
    spec: {
      transport: "stdio",
      command: target,
      args: trailing.length > 0 ? trailing : undefined,
      env: Object.keys(env).length > 0 ? env : undefined,
      cwd: options.cwd
    }
  };
}
