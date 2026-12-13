import { parseQwenArgs } from "./qwen.js";

export interface CompatParseResult {
  normalizedArgs: string[];
  error?: string;
}

function convertColonHeader(header: string): string {
  const colonIndex = header.indexOf(":");
  if (colonIndex > 0 && !header.includes("=")) {
    return `${header.slice(0, colonIndex).trim()}=${header.slice(colonIndex + 1).trim()}`;
  }
  return header;
}

export function parseGeminiArgs(argv: string[]): CompatParseResult {
  if (argv.length === 0) {
    return {
      normalizedArgs: [],
      error: "Usage: mcpx gemini mcp add <name> <commandOrUrl> [options...]"
    };
  }
  const result = parseQwenArgs(argv);
  if (result.error) {
    return {
      normalizedArgs: [],
      error: result.error.replace(/\bQwen\b/g, "Gemini").replace(/\bqwen mcp add\b/g, "gemini mcp add")
    };
  }
  return result;
}

export function parseCopilotArgs(argv: string[]): CompatParseResult {
  if (argv.length === 0) {
    return {
      normalizedArgs: [],
      error: "Usage: mcpx copilot mcp add [--transport http|stdio] <name> <url|command> [args...]"
    };
  }

  let transport: string | undefined;
  const headers: string[] = [];
  const envVars: string[] = [];
  const positionals: string[] = [];

  const sep = argv.indexOf("--");
  const preSep = sep === -1 ? argv : argv.slice(0, sep);
  const postSep = sep === -1 ? [] : argv.slice(sep + 1);

  for (let i = 0; i < preSep.length; i++) {
    const arg = preSep[i];
    if (arg === "--transport" || arg === "-t") {
      if (i + 1 >= preSep.length) return { normalizedArgs: [], error: "Missing value for --transport." };
      transport = preSep[++i];
    } else if (arg.startsWith("--transport=")) {
      transport = arg.slice("--transport=".length);
    } else if (arg === "--header" || arg === "-H") {
      if (i + 1 >= preSep.length) return { normalizedArgs: [], error: "Missing value for --header." };
      headers.push(convertColonHeader(preSep[++i]));
    } else if (arg === "--env" || arg === "-e") {
      if (i + 1 >= preSep.length) return { normalizedArgs: [], error: "Missing value for --env." };
      envVars.push(preSep[++i]);
    } else if (arg === "--tools") {
      if (i + 1 < preSep.length) i++;
    } else if (arg.startsWith("--tools=")) {
      // ignore tool allowlist hint
    } else if (arg.startsWith("-")) {
      return { normalizedArgs: [], error: `Unsupported Copilot flag "${arg}". Use \`mcpx add\` directly.` };
    } else {
      positionals.push(arg);
    }
  }

  if (transport && transport.toLowerCase() === "sse") {
    return { normalizedArgs: [], error: "Copilot --transport sse is not supported. Use `mcpx add <name> <url>` for MCP v2 streamable HTTP servers." };
  }

  const name = positionals[0];
  if (!name) {
    return { normalizedArgs: [], error: "Server name is required." };
  }

  const targetAndArgs = [...positionals.slice(1), ...postSep];
  if (targetAndArgs.length === 0) {
    return { normalizedArgs: [], error: "Copilot mcp add requires a URL or command." };
  }

  const isHttp = transport === "http" || (!transport && targetAndArgs.length === 1 && /^https?:\/\//i.test(targetAndArgs[0]));
  if (isHttp) {
    if (targetAndArgs.length !== 1) {
      return { normalizedArgs: [], error: "HTTP mode requires: copilot mcp add --transport http <name> <url>" };
    }
    const normalized: string[] = [name, targetAndArgs[0]];
    for (const h of headers) normalized.push("--header", h);
    if (transport === "http") normalized.push("--transport", "http");
    return { normalizedArgs: normalized };
  }

  const normalized: string[] = [name];
  for (const e of envVars) normalized.push("--env", e);
  for (const h of headers) normalized.push("--header", h);
  normalized.push("--", ...targetAndArgs);
  return { normalizedArgs: normalized };
}

export function parseAmpArgs(argv: string[]): CompatParseResult {
  if (argv.length === 0) {
    return {
      normalizedArgs: [],
      error: "Usage: mcpx amp mcp add <name> [<url> | -- <command> [args...]]"
    };
  }

  const headers: string[] = [];
  const envVars: string[] = [];
  const positionals: string[] = [];

  const sep = argv.indexOf("--");
  const preSep = sep === -1 ? argv : argv.slice(0, sep);
  const postSep = sep === -1 ? [] : argv.slice(sep + 1);

  for (let i = 0; i < preSep.length; i++) {
    const arg = preSep[i];
    if (arg === "--header" || arg === "-H") {
      if (i + 1 >= preSep.length) return { normalizedArgs: [], error: "Missing value for --header." };
      headers.push(convertColonHeader(preSep[++i]));
    } else if (arg === "--env" || arg === "-e") {
      if (i + 1 >= preSep.length) return { normalizedArgs: [], error: "Missing value for --env." };
      envVars.push(preSep[++i]);
    } else if (arg.startsWith("-")) {
      return { normalizedArgs: [], error: `Unsupported Amp flag "${arg}". Use \`mcpx add\` directly.` };
    } else {
      positionals.push(arg);
    }
  }

  const name = positionals[0];
  if (!name) return { normalizedArgs: [], error: "Server name is required." };

  const targetAndArgs = [...positionals.slice(1), ...postSep];
  if (targetAndArgs.length === 0) {
    return { normalizedArgs: [], error: "Amp mcp add requires a URL or command." };
  }

  if (sep === -1 && targetAndArgs.length === 1 && /^https?:\/\//i.test(targetAndArgs[0])) {
    const normalized: string[] = [name, targetAndArgs[0]];
    for (const h of headers) normalized.push("--header", h);
    return { normalizedArgs: normalized };
  }

  const normalized: string[] = [name];
  for (const e of envVars) normalized.push("--env", e);
  for (const h of headers) normalized.push("--header", h);
  normalized.push("--", ...targetAndArgs);
  return { normalizedArgs: normalized };
}

export function parseDroidArgs(argv: string[]): CompatParseResult {
  if (argv.length === 0) {
    return {
      normalizedArgs: [],
      error: "Usage: mcpx droid mcp add <name> <url|command> [--type http|stdio] [options...]"
    };
  }

  let type: string | undefined;
  const headers: string[] = [];
  const envVars: string[] = [];
  const positionals: string[] = [];

  const sep = argv.indexOf("--");
  const preSep = sep === -1 ? argv : argv.slice(0, sep);
  const postSep = sep === -1 ? [] : argv.slice(sep + 1);

  for (let i = 0; i < preSep.length; i++) {
    const arg = preSep[i];
    if (arg === "--type" || arg === "-t") {
      if (i + 1 >= preSep.length) return { normalizedArgs: [], error: "Missing value for --type." };
      type = preSep[++i];
    } else if (arg.startsWith("--type=")) {
      type = arg.slice("--type=".length);
    } else if (arg === "--header" || arg === "-H") {
      if (i + 1 >= preSep.length) return { normalizedArgs: [], error: "Missing value for --header." };
      headers.push(convertColonHeader(preSep[++i]));
    } else if (arg === "--env" || arg === "-e") {
      if (i + 1 >= preSep.length) return { normalizedArgs: [], error: "Missing value for --env." };
      envVars.push(preSep[++i]);
    } else if (arg === "--no-oauth") {
      // acknowledged
    } else if (arg.startsWith("-")) {
      return { normalizedArgs: [], error: `Unsupported Droid flag "${arg}". Use \`mcpx add\` directly.` };
    } else {
      positionals.push(arg);
    }
  }

  if (type && type.toLowerCase() === "sse") {
    return { normalizedArgs: [], error: "Droid --type sse is not supported. Use `mcpx add <name> <url>` for MCP v2 streamable HTTP servers." };
  }

  const name = positionals[0];
  if (!name) return { normalizedArgs: [], error: "Server name is required." };

  const targetAndArgs = [...positionals.slice(1), ...postSep];
  if (targetAndArgs.length === 0) {
    return { normalizedArgs: [], error: "Droid mcp add requires a URL or command." };
  }

  const isHttp = type === "http" || (!type && targetAndArgs.length === 1 && /^https?:\/\//i.test(targetAndArgs[0]));
  if (isHttp) {
    if (targetAndArgs.length !== 1) {
      return { normalizedArgs: [], error: "HTTP mode requires: droid mcp add <name> <url> --type http" };
    }
    const normalized: string[] = [name, targetAndArgs[0]];
    for (const h of headers) normalized.push("--header", h);
    if (type === "http") normalized.push("--transport", "http");
    return { normalizedArgs: normalized };
  }

  const normalized: string[] = [name];
  for (const e of envVars) normalized.push("--env", e);
  for (const h of headers) normalized.push("--header", h);
  normalized.push("--", ...targetAndArgs);
  return { normalizedArgs: normalized };
}
