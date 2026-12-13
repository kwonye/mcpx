/**
 * Client-native compatibility layer for mcpx CLI.
 * 
 * This module detects client-native argv patterns before Commander parses
 * and normalizes them to canonical `mcpx add` format.
 */

import { parseClaudeArgs } from "./claude.js";
import { parseCodexArgs } from "./codex.js";
import { parseVSCodeArgs } from "./vscode.js";
import { parseQwenArgs } from "./qwen.js";
import { parseOpenClawArgs } from "./openclaw.js";
import { parseHermesArgs } from "./hermes.js";
import { parseAmpArgs, parseCopilotArgs, parseDroidArgs, parseGeminiArgs } from "./modern.js";
import { detectUnsupportedClient } from "./unsupported.js";

export interface CompatibilityResult {
  /** The detected client name, or null if using canonical mcpx add */
  client: string | null;
  /** Normalized args for canonical `mcpx add`, or null if not a compatibility command */
  normalizedArgs: string[] | null;
  /** Error message if the command is unsupported or invalid */
  error?: string;
}

const NATIVE_MCP_ADD_PARSERS: Record<string, (args: string[]) => { normalizedArgs: string[]; error?: string }> = {
  claude: parseClaudeArgs,
  codex: parseCodexArgs,
  qwen: parseQwenArgs,
  gemini: parseGeminiArgs,
  copilot: parseCopilotArgs,
  amp: parseAmpArgs,
  droid: parseDroidArgs,
};

const SPEC_MCP_ADD_PARSERS: Record<string, (args: string[]) => { name: string; spec: Record<string, unknown> } | { error: string }> = {
  openclaw: parseOpenClawArgs,
  hermes: parseHermesArgs,
};

/**
 * Detects client-native argv patterns and normalizes them to canonical mcpx add format.
 *
 * @param argv - The command-line arguments (typically process.argv.slice(2))
 * @returns Compatibility result with normalized args or error
 */
export function parseCompatibilityArgs(argv: string[]): CompatibilityResult {
  // Check for unsupported client patterns first (before valid patterns)
  const unsupported = detectUnsupportedClient(argv);
  if (unsupported) {
    return {
      client: unsupported.client,
      normalizedArgs: null,
      error: unsupported.error
    };
  }

  if (argv[1] === "mcp" && (argv[2] === "add" || (argv[0] === "openclaw" && argv[2] === "set"))) {
    const client = argv[0];
    const subArgs = argv.slice(3);

    const nativeParser = NATIVE_MCP_ADD_PARSERS[client];
    if (nativeParser) {
      const result = nativeParser(subArgs);
      if (result.error) {
        return { client, normalizedArgs: null, error: result.error };
      }
      return { client, normalizedArgs: result.normalizedArgs };
    }

    const specParser = SPEC_MCP_ADD_PARSERS[client];
    if (specParser) {
      const result = specParser(subArgs);
      if ("error" in result) {
        return { client, normalizedArgs: null, error: result.error };
      }
      return {
        client,
        normalizedArgs: [result.name, ...buildSpecArgs(result.spec)]
      };
    }
  }

  // Check for VS Code: mcpx code --add-mcp '<json>'
  if (argv[0] === "code" && argv[1] === "--add-mcp") {
    const jsonPayload = argv[2];
    const result = parseVSCodeArgs(jsonPayload);
    if (result.error) {
      return {
        client: "vscode",
        normalizedArgs: null,
        error: result.error
      };
    }
    return {
      client: "vscode",
      normalizedArgs: result.normalizedArgs
    };
  }

  // Not a client-native compatibility command
  return {
    client: null,
    normalizedArgs: null
  };
}

function buildSpecArgs(spec: Record<string, unknown>): string[] {
  const args: string[] = [];
  if (spec.transport === "http") {
    args.push(spec.url as string);
    if (spec.headers) {
      for (const [k, v] of Object.entries(spec.headers as Record<string, string>)) {
        args.push("--header", `${k}=${v}`);
      }
    }
  } else {
    if (spec.env) {
      for (const [k, v] of Object.entries(spec.env as Record<string, string>)) {
        args.push("--env", `${k}=${v}`);
      }
    }
    if (spec.cwd) {
      args.push("--cwd", spec.cwd as string);
    }
    args.push("--", spec.command as string);
    if (Array.isArray(spec.args) && (spec.args as string[]).length > 0) {
      args.push(...(spec.args as string[]));
    }
  }
  return args;
}

/**
 * Checks if argv matches any client-native pattern.
 *
 * @param argv - The command-line arguments
 * @returns True if argv matches a client-native pattern
 */
export function isClientNativeCommand(argv: string[]): boolean {
  const result = parseCompatibilityArgs(argv);
  return result.client !== null;
}
