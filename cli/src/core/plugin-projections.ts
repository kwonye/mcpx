import fs from "node:fs";
import { z } from "zod";
import { writeJsonAtomic } from "../util/fs.js";
import { pathFingerprint } from "./file-state.js";
import path from "node:path";
import { loadConfig } from "./config.js";
import { installationAdapters } from "./harnesses.js";
import { homeDir, ensureDir } from "./paths.js";
import { normalizePluginName } from "./identifiers.js";
import { parseAgentSkill, validateAgentSkillDirectory } from "./agent-skills.js";
import type { PluginSyncInput, PluginSyncResult } from "../types.js";

const OWNERSHIP_MANIFEST = "mcpx-plugins.json";

interface OwnershipManifest {
  version: 1;
  plugins: Record<string, {
    pluginId: string;
    paths: string[];
    installedAt: string;
    hashes?: Record<string, string>;
  }>;
}

function removeTargetSafe(target: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    try {
      fs.unlinkSync(target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return;
      if (code !== "EPERM" && code !== "EISDIR") throw error;
      fs.rmdirSync(target);
    }
    return;
  }
  fs.rmSync(target, { recursive: true, force: true });
}

function loadOwnership(targetDir: string): OwnershipManifest {
  const manifestPath = path.join(targetDir, OWNERSHIP_MANIFEST);
  if (!fs.existsSync(manifestPath)) {
    return { version: 1, plugins: {} };
  }
  try {
    return z.object({ version: z.literal(1), plugins: z.record(z.string(), z.object({ pluginId: z.string(), paths: z.array(z.string()), installedAt: z.string(), hashes: z.record(z.string(), z.string()).optional() })) }).parse(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
  } catch {
    console.error(`[mcpx] Warning: corrupt plugin ownership manifest at ${manifestPath}, failing closed`);
    throw new Error(`Invalid plugin ownership manifest: ${manifestPath}`);
  }
}

function saveOwnership(targetDir: string, manifest: OwnershipManifest): void {
  writeJsonAtomic(path.join(targetDir, OWNERSHIP_MANIFEST), manifest);
}

function prunePluginFromManifest(targetDir: string, manifest: OwnershipManifest, pluginId: string): boolean {
  const entry = manifest.plugins[pluginId];
  if (!entry) return false;
  delete manifest.plugins[pluginId];
  for (const p of entry.paths) {
    const fullPath = path.join(targetDir, p);
    try {
      assertWithinBase(targetDir, fullPath);
      if (entry.hashes?.[p] && entry.hashes[p] === pathFingerprint(fullPath)) {
        removeTargetSafe(fullPath);
      }
    } catch {
      // ignore
    }
  }
  return true;
}

export function prunePluginProjections(targetDir: string, pluginId: string): void {
  const manifest = loadOwnership(targetDir);
  if (prunePluginFromManifest(targetDir, manifest, pluginId)) {
    saveOwnership(targetDir, manifest);
  }
}

export function pruneAllPluginProjections(targetDir: string): void {
  const manifest = loadOwnership(targetDir);
  let changed = false;
  for (const pluginId of Object.keys(manifest.plugins)) {
    if (prunePluginFromManifest(targetDir, manifest, pluginId)) changed = true;
  }
  if (changed) saveOwnership(targetDir, manifest);
}

/**
 * Prune every plugin from the ownership manifest that is NOT in the keep list.
 */
export function pruneUnlistedPlugins(targetDir: string, keepPluginIds: string[]): void {
  const manifest = loadOwnership(targetDir);
  const keep = new Set(keepPluginIds);
  let changed = false;
  for (const pluginId of Object.keys(manifest.plugins)) {
    if (!keep.has(pluginId) && prunePluginFromManifest(targetDir, manifest, pluginId)) {
      changed = true;
    }
  }
  if (changed) saveOwnership(targetDir, manifest);
}

function assertWithinBase(base: string, target: string): void {
  if (!path.resolve(target).startsWith(path.resolve(base) + path.sep)) throw new Error("Invalid skill projection path");
}

export function syncProjectPluginSkills(clientId: string, skillsBase: string, plugins: PluginSyncInput[]): PluginSyncResult {
  const projectedDirs: string[] = [];
  const errors: string[] = [];
  const manifest = loadOwnership(skillsBase);
  let dirty = false;

  const keepIds = new Set(plugins.filter(plugin => plugin.enabled).map(plugin => plugin.pluginId));
  for (const pluginId of Object.keys(manifest.plugins)) {
    if (!keepIds.has(pluginId) && prunePluginFromManifest(skillsBase, manifest, pluginId)) {
      dirty = true;
    }
  }

  for (const plugin of plugins) {
    const prior = manifest.plugins[plugin.pluginId];
    const owned: string[] = [];
    const hashes: Record<string, string> = {};
    if (plugin.enabled && plugin.components.skills && plugin.approvals?.skills !== false) {
      for (const skill of plugin.skills) {
        try {
          const root = path.basename(skill.path) === "SKILL.md" ? path.dirname(skill.path) : skill.path;
          const metadata = parseAgentSkill(fs.readFileSync(path.join(root, "SKILL.md"), "utf8"), path.basename(root));
          validateAgentSkillDirectory(root, metadata.name);
          const relative = path.join(normalizePluginName(plugin.pluginName), metadata.name);
          const target = path.join(skillsBase, relative);
          assertWithinBase(skillsBase, target);
          const current = pathFingerprint(target);
          if (current !== null && (!prior?.paths.includes(relative) || prior.hashes?.[relative] !== current)) {
            throw new Error(`Preserving local skill: ${relative}`);
          }
          if (current !== null) removeTargetSafe(target);
          ensureDir(path.dirname(target));
          fs.cpSync(root, target, { recursive: true, dereference: true });
          owned.push(relative);
          hashes[relative] = pathFingerprint(target) ?? "";
          projectedDirs.push(target);
        } catch (error) {
          errors.push(`${plugin.pluginName}/${skill.id}: ${(error as Error).message}`);
        }
      }
    }

    // Keep receipts for conflicts, so later syncs cannot claim edited files.
    for (const relative of prior?.paths ?? []) {
      if (owned.includes(relative)) continue;
      const target = path.join(skillsBase, relative);
      const current = pathFingerprint(target);
      if (current !== null && prior?.hashes?.[relative] !== current) {
        owned.push(relative);
        hashes[relative] = prior?.hashes?.[relative] ?? "";
      } else if (current !== null && prior?.hashes?.[relative] === current) {
        try {
          assertWithinBase(skillsBase, target);
          removeTargetSafe(target);
        } catch {
          // ignore
        }
      }
    }

    if (owned.length > 0 || prior) {
      manifest.plugins[plugin.pluginId] = {
        pluginId: plugin.pluginId,
        paths: owned,
        installedAt: new Date().toISOString(),
        hashes
      };
      dirty = true;
    }
  }

  if (dirty && fs.existsSync(skillsBase)) {
    saveOwnership(skillsBase, manifest);
  }
  return { clientId, status: errors.length ? "ERROR" : "SYNCED", projectedDirs, unsupported: ["hooks", "agents", "commands"], ...(errors.length ? { error: errors.join("; ") } : {}) };
}

export function syncPluginsToClient(clientId: string, plugins: PluginSyncInput[]): PluginSyncResult {
  const adapter = installationAdapters(loadConfig()).find(entry => entry.adapter.id === clientId)?.adapter;
  if (adapter?.syncPlugins) return adapter.syncPlugins(plugins);
  const base = adapter?.skillDirectory?.() ?? (adapter?.descriptor?.skillPath ? path.join(homeDir(), adapter.descriptor.skillPath) : undefined);
  if (!base) return { clientId, status: "SKIPPED", projectedDirs: [], unsupported: ["skills", "hooks", "agents", "commands"] };
  return syncProjectPluginSkills(clientId, base, plugins);
}
