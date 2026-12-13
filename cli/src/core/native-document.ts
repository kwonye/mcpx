import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import TOML from "@iarna/toml";
import YAML from "yaml";
import { z } from "zod";
import { writeJsonAtomic } from "../util/fs.js";
import { getClientDefinition, type ConfigFormat } from "../adapters/catalogue.js";

/** Strip JSONC `//` line comments, block comments, and trailing commas outside string literals. */
export function stripJsonCommentsAndTrailingCommas(text: string): string {
  let noComments = "";
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      noComments += ch;
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      noComments += ch;
    } else if (ch === "/" && text[i + 1] === "/") {
      i += 1;
      while (i + 1 < text.length && text[i + 1] !== "\n") i += 1;
    } else if (ch === "/" && text[i + 1] === "*") {
      i += 1;
      while (i + 1 < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") noComments += "\n";
        i += 1;
      }
      if (i + 1 < text.length) i += 1;
    } else {
      noComments += ch;
    }
  }

  let out = "";
  inString = false;
  escape = false;
  for (let i = 0; i < noComments.length; i += 1) {
    const ch = noComments[i];
    if (inString) {
      out += ch;
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === ",") {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments[j])) j += 1;
      if (noComments[j] === "}" || noComments[j] === "]") continue;
      out += ch;
    } else {
      out += ch;
    }
  }
  return out;
}

export function inferDocumentFormat(file: string): ConfigFormat {
  if (file.endsWith(".toml")) return "toml";
  if (/\.ya?ml$/i.test(file)) return "yaml";
  return "json";
}

export function parseNativeDocument(format: ConfigFormat, text: string): Record<string, any> {
  if (text.trim().length === 0) return {};
  const raw = format === "toml"
    ? TOML.parse(text)
    : format === "yaml"
      ? (YAML.parse(text) ?? {})
      : JSON.parse(stripJsonCommentsAndTrailingCommas(text));
  return z.record(z.string(), z.unknown()).parse(raw);
}

export function stringifyNativeDocument(format: ConfigFormat, document: Record<string, any>): string {
  if (format === "toml") return TOML.stringify(document as never);
  if (format === "yaml") return YAML.stringify(document);
  return `${JSON.stringify(document, null, 2)}\n`;
}

export function readNativeDocument(file: string, format: ConfigFormat = inferDocumentFormat(file)): Record<string, any> {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, "utf8");
  if (text.trim().length === 0) return {};
  try {
    return parseNativeDocument(format, text);
  } catch {
    throw new Error(`Configuration at ${file} could not be parsed as a valid ${format.toUpperCase()} object.`);
  }
}

/** The client's server map, at the container path its catalogue entry declares. */
export function nativeServers(harness: string, document: Record<string, any>): Record<string, any> {
  const container = getClientDefinition(harness)?.container ?? ["mcpServers"];
  let node: any = document;
  for (const key of container) node = node?.[key];
  return node && typeof node === "object" && !Array.isArray(node) ? node : {};
}

export function writeNativeDocument(file: string, document: Record<string, any>, format: ConfigFormat = inferDocumentFormat(file)): void {
  if (format === "json") return writeJsonAtomic(file, document);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  try {
    fs.writeFileSync(temp, stringifyNativeDocument(format, document), { mode: 0o600 });
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    throw error;
  }
}
