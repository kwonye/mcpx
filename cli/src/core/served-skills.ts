import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { parseAgentSkill, agentSkillFrontmatterSchema } from "./agent-skills.js";
import type { z } from "zod";
import { listSkills } from "./skills.js";
import { getSkillPackagesRoot, getSkillsDir } from "./paths.js";
import type { McpxConfig, Skill } from "../types.js";

export function skillVisible(config: McpxConfig, id: string, projectPath?: string): boolean {
  const origins = Object.values(config.origins ?? {}).filter(origin => origin.kind === "skill" && origin.id === id);
  return !origins.length || origins.some(origin => !origin.harness.includes("@") || origin.harness.slice(origin.harness.indexOf("@") + 1) === projectPath);
}

interface ServedSkillManifest {
  uri: string;
  base: string;
  root?: string;
  content: string;
  frontmatter: z.infer<typeof agentSkillFrontmatterSchema>;
  resources: Array<{ uri: string; digest: string; size: number }>;
  filePaths: Map<string, string>;
}

const manifestCache = new Map<string, { stamp: string; entries: ServedSkillManifest[] }>();

function dirStamp(dir: string): string {
  try {
    const stat = fs.statSync(dir);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "missing";
  }
}

function collectVisibleSkills(config: McpxConfig, projectPath?: string): Skill[] {
  const skills: Skill[] = listSkills().filter(skill => (!skill.scope || skill.scope === projectPath) && skillVisible(config, skill.id, projectPath));
  for (const plugin of Object.values(config.plugins ?? {})) if (plugin.enabled && plugin.components.skills && plugin.approvals?.skills !== false) {
    const override = projectPath ? plugin.projectOverrides?.[projectPath] : undefined;
    if (override?.enabled === false || override?.components?.skills === false) continue;
    for (const skill of plugin.discovered.skills) {
      const file = path.basename(skill.path).toLowerCase() === "skill.md" ? skill.path : path.join(skill.path, "SKILL.md");
      if (fs.existsSync(file)) skills.push({ id: `${plugin.name}__${skill.id}`, root: path.dirname(file), content: fs.readFileSync(file, "utf8") });
    }
  }
  return skills;
}

export function servedSkills(config: McpxConfig, projectPath?: string): Array<Omit<ServedSkillManifest, "base" | "root" | "content" | "filePaths">> {
  return buildServedSkillManifests(config, projectPath).map(({ uri, frontmatter, resources }) => ({ uri, frontmatter, resources }));
}

function buildServedSkillManifests(config: McpxConfig, projectPath?: string): ServedSkillManifest[] {
  const cacheKey = `${getSkillsDir()}|${getSkillPackagesRoot()}|${projectPath ?? ""}`;
  const skills = collectVisibleSkills(config, projectPath);
  const stamp = [
    String(config.revision ?? 0),
    dirStamp(getSkillsDir()),
    dirStamp(getSkillPackagesRoot()),
    ...skills.map(s => `${s.id}:${s.root ? dirStamp(s.root) : s.content.length}`)
  ].join("|");
  const cached = manifestCache.get(cacheKey);
  if (cached && cached.stamp === stamp) {
    return cached.entries;
  }

  const entries = skills.flatMap((skill): ServedSkillManifest[] => {
    try {
      const frontmatter = parseAgentSkill(skill.content, skill.root ? path.basename(skill.root) : undefined);
      const base = `skill://mcpx/${encodeURIComponent(skill.id)}/${frontmatter.name}`;
      const resources: Array<{ uri: string; digest: string; size: number }> = [];
      const filePaths = new Map<string, string>();
      let total = 0;

      const addEntry = (relative: string, buf: Buffer, diskPath: string) => {
        total += buf.byteLength;
        if (total > 16 * 1024 * 1024 || filePaths.size >= 512) throw new Error("Skill exceeds protocol limits");
        const uri = `${base}/${relative.split(path.sep).map(encodeURIComponent).join("/")}`;
        filePaths.set(uri, diskPath);
        resources.push({
          uri,
          digest: `sha256:${crypto.createHash("sha256").update(buf).digest("hex")}`,
          size: buf.byteLength
        });
      };

      if (skill.root) {
        const root = fs.realpathSync(skill.root);
        const visited = new Set<string>();
        const walk = (directory: string, prefix = "") => {
          const real = fs.realpathSync(directory);
          if (visited.has(real)) throw new Error("Skill contains a link cycle");
          visited.add(real);
          for (const name of fs.readdirSync(directory).sort()) {
            const target = path.join(directory, name), resolved = fs.realpathSync(target);
            if (!resolved.startsWith(root + path.sep)) throw new Error("Skill link escapes its root");
            const relative = prefix ? `${prefix}/${name}` : name;
            if (fs.statSync(target).isDirectory()) walk(target, relative);
            else addEntry(relative, fs.readFileSync(target), resolved);
          }
          visited.delete(real);
        };
        walk(root);
      } else {
        addEntry("SKILL.md", Buffer.from(skill.content), "");
      }
      return [{ uri: `${base}/SKILL.md`, base, root: skill.root, content: skill.content, frontmatter, resources, filePaths }];
    } catch { return []; }
  }).sort((a, b) => a.uri.localeCompare(b.uri));

  manifestCache.set(cacheKey, { stamp, entries });
  return entries;
}

export function listServedSkills(config: McpxConfig, projectPath?: string, cursor?: string) {
  const start = cursor ? Number(Buffer.from(cursor, "base64url").toString()) : 0;
  if (!Number.isSafeInteger(start) || start < 0) throw new Error("Invalid skills cursor");
  const all = buildServedSkillManifests(config, projectPath);
  return {
    resultType: "complete",
    skills: all.slice(start, start + 50).map(({ uri, frontmatter, resources }) => ({ uri, frontmatter, resources })),
    ...(start + 50 < all.length ? { nextCursor: Buffer.from(String(start + 50)).toString("base64url") } : {}),
    ttlMs: 0,
    cacheScope: "private"
  };
}

export function getServedSkill(config: McpxConfig, uri: string, projectPath?: string) {
  const entry = buildServedSkillManifests(config, projectPath).find(skill => skill.uri === uri);
  if (!entry) throw new Error("Unknown skill URI");
  const { uri: skillUri, frontmatter, resources } = entry;
  return { resultType: "complete", skill: { uri: skillUri, frontmatter, resources }, ttlMs: 0, cacheScope: "private" };
}

export function readServedSkill(config: McpxConfig, uri: string, projectPath?: string) {
  const manifests = buildServedSkillManifests(config, projectPath);
  let targetContent: Buffer | undefined;
  for (const manifest of manifests) {
    if (!uri.startsWith(`${manifest.base}/`)) continue;
    const diskPath = manifest.filePaths.get(uri);
    if (diskPath === undefined) continue;
    targetContent = diskPath ? fs.readFileSync(diskPath) : Buffer.from(manifest.content);
    break;
  }
  if (!targetContent) throw new Error("Unknown skill resource");
  const text = /\.(md|txt|json|ya?ml|csv|ts|js|py|sh|html|css)$/i.test(uri);
  const mimeType = /\.md$/i.test(uri) ? "text/markdown" : text ? "text/plain" : "application/octet-stream";
  return { resultType: "complete", contents: [{ uri, mimeType, ...(text ? { text: targetContent.toString("utf8") } : { blob: targetContent.toString("base64") }) }], ttlMs: 0, cacheScope: "private" };
}
