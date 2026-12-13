import { z } from "zod";
import path from "node:path";
import fs from "node:fs";
import { normalizeServerSpecEnabled, type ClientId, type McpxConfig, type StdioServerSpec, type UpstreamServerSpec, type ManagedPlugin, type PluginComponent, type DiscoveredComponents } from "../types.js";
import { getConfigPath, findProjectConfigPath } from "./paths.js";
import { readJsonFile, writeJsonAtomic } from "../util/fs.js";
import { repairConfig } from "./config-repair.js";
import { ensureDefaultMarketplaces } from "./marketplace-defaults.js";

export class ConfigLoadError extends Error {
  readonly configPath: string;
  readonly backupPath?: string;
  readonly issues?: string[];

  constructor(configPath: string, message: string, issues?: string[], backupPath?: string) {
    super(message);
    this.name = "ConfigLoadError";
    this.configPath = configPath;
    this.backupPath = backupPath;
    this.issues = issues;
  }
}

const clientStateSchema = z.object({
  status: z.enum(["SYNCED", "UNSUPPORTED_HTTP", "ERROR", "SKIPPED"]),
  lastSyncAt: z.string().optional(),
  message: z.string().optional(),
  configPath: z.string().optional()
});

const httpServerSchema = z.object({
  scope: z.string().optional(),
  transport: z.literal("http"),
  url: z.url(),
  headers: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().default(true)
});

const stdioServerSchema = z.object({
  scope: z.string().optional(),
  transport: z.literal("stdio"),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().min(1).optional(),
  enabled: z.boolean().default(true)
});

const serverSchema = z.discriminatedUnion("transport", [httpServerSchema, stdioServerSchema]);

const projectEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  disabledServers: z.array(z.string()).default([])
});

const pluginComponentSchema = z.enum(["mcpServers", "skills", "hooks", "agents", "commands"]);

const discoveredComponentSchema = z.object({
  id: z.string(),
  type: pluginComponentSchema,
  path: z.string(),
  description: z.string().optional(),
});

const discoveredMcpServerSchema = z.object({
  id: z.string(),
  transport: z.enum(["stdio", "http"]).optional(),
  command: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
  url: z.string().optional(),
  oauthResource: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

const discoveredComponentsSchema = z.object({
  skills: z.array(discoveredComponentSchema).default([]),
  commands: z.array(discoveredComponentSchema).default([]),
  agents: z.array(discoveredComponentSchema).default([]),
  hooks: z.array(discoveredComponentSchema).default([]),
  mcpServers: z.array(discoveredMcpServerSchema).default([]),
});

const managedPluginSchema = z.object({
  id: z.string(),
  name: z.string(),
  source: z.string(),
  version: z.string(),
  ref: z.string(),
  resolvedSha: z.string(),
  installedAt: z.string(),
  root: z.string(),
  dataDir: z.string(),
  components: z.record(pluginComponentSchema, z.boolean()).default({} as Record<string, boolean>),
  discovered: discoveredComponentsSchema.default({} as unknown as DiscoveredComponents),
  enabled: z.boolean().default(true),
  status: z.enum(["healthy", "unhealthy", "preparing", "updating", "error"]).default("healthy"),
  error: z.string().optional(),
  serverNames: z.array(z.string()).default([]),
  projectedClients: z.array(z.string()).default([]),
  config: z.record(z.string(), z.unknown()).optional(),
  approvals: z.object({
    mcpServers: z.boolean().optional(),
    skills: z.boolean().optional(),
    hooks: z.boolean().optional(),
    agents: z.boolean().optional(),
    commands: z.boolean().optional(),
  }).optional(),
  marketplace: z.object({
    name: z.string(),
    pluginName: z.string(),
    sourceFingerprint: z.string(),
  }).optional(),
  updateError: z.string().optional(),
  pinned: z.boolean().default(false),
  previous: z.object({ version: z.string(), resolvedSha: z.string(), root: z.string(), source: z.string().optional(), sourceFingerprint: z.string().optional() }).optional(),
  projectOverrides: z.record(z.string(), z.object({
    enabled: z.boolean().optional(),
    components: z.partialRecord(pluginComponentSchema, z.boolean()).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  })).optional(),
});

const managedMarketplaceSchema = z.object({
  name: z.string(),
  displayName: z.string(),
  source: z.string(),
  sourceType: z.enum(["github", "git", "local", "hosted-json"]).default("github"),
  manifestPath: z.string().optional(),
  format: z.enum(["claude", "codex", "cursor"]).optional(),
  builtIn: z.boolean().default(false),
  autoUpdate: z.boolean().default(false),
  addedAt: z.string(),
  lastCheckedAt: z.string().optional(),
  lastUpdatedAt: z.string().optional(),
  resolvedRevision: z.string().optional(),
  status: z.enum(["ready", "stale", "error", "unavailable"]).default("unavailable"),
  error: z.string().optional(),
});

const configSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  consumers: z.record(z.string(), z.object({ tokenRef: z.string().regex(/^secret:\/\/[A-Za-z0-9._-]+$/), projectPath: z.string().optional() })).default({}),
  packages: z.record(z.string(), z.object({ id: z.string(), root: z.string(), source: z.string(), harness: z.string(), fingerprint: z.string(), pinned: z.boolean(), name: z.string().optional(), identity: z.string().optional(), servers: z.array(z.string()).optional(), skills: z.array(z.object({ id: z.string(), path: z.string(), projectionPath: z.string() })).optional(), scope: z.string().optional(), previous: z.object({ root: z.string(), fingerprint: z.string() }).optional() })).default({}),
  revision: z.number().int().nonnegative().default(0),
  harnesses: z.record(z.string(), z.object({ mode: z.enum(["observe", "selected", "automatic"]) })).default({}),
  origins: z.record(z.string(), z.object({ id: z.string(), kind: z.string(), harness: z.string(), source: z.string(), nativeKey: z.string(), fingerprint: z.string(), operationId: z.string() })).default({}),
  gateway: z.object({
    port: z.number().int().min(1).max(65535).default(37373),
    tokenRef: z.string().regex(/^secret:\/\/[A-Za-z0-9._-]+$/).default("secret://local_gateway_token"),
    autoStart: z.boolean().default(true)
  }).default({
    port: 37373,
    tokenRef: "secret://local_gateway_token",
    autoStart: true
  }),
  servers: z.record(z.string(), serverSchema).default({}),
  clients: z.record(z.string(), clientStateSchema).default({}),
  projects: z.record(z.string(), projectEntrySchema).default({}),
  plugins: z.record(z.string(), managedPluginSchema).default({}),
  marketplaces: z.record(z.string(), managedMarketplaceSchema).default({}),
  secrets: z.object({
    backend: z.enum(["file", "keychain"]).default("file")
  }).default({ backend: "file" })
});

export interface ProjectLocalConfig {
  name?: string;
  servers: Record<string, UpstreamServerSpec>;
}

const projectConfigSchema = z.object({
  name: z.string().min(1).optional(),
  servers: z.record(z.string(), serverSchema).default({})
});

export function defaultConfig(): McpxConfig {
  return {
    schemaVersion: 1,
    gateway: {
      port: 37373,
      tokenRef: "secret://local_gateway_token",
      autoStart: true
    },
    servers: {},
    clients: {},
    projects: {},
    plugins: {},
    marketplaces: ensureDefaultMarketplaces(undefined),
    secrets: { backend: "file" }
  };
}

export function loadConfig(configPath = getConfigPath()): McpxConfig {
  // File missing → default (safe path: no data to lose)
  if (!fs.existsSync(configPath)) {
    return defaultConfig();
  }

  // Read with explicit fs.readFileSync + JSON.parse so ENOENT is distinguishable
  // from corrupt JSON.
  let raw: unknown;
  try {
    const content = fs.readFileSync(configPath, "utf8");
    raw = JSON.parse(content);
  } catch (err) {
    // Corrupt JSON file — backup and throw
    const backupPath = `${configPath}.invalid-${Date.now()}`;
    try {
      fs.copyFileSync(configPath, backupPath);
    } catch {
      // best-effort backup
    }
    const message = `Failed to parse config file at ${configPath}.`;
    throw new ConfigLoadError(configPath, `${message} Backed up to ${backupPath}.`, [`JSON parse error: ${(err as Error).message}`], backupPath);
  }

  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    // Schema-invalid — backup and throw
    const backupPath = `${configPath}.invalid-${Date.now()}`;
    try {
      fs.copyFileSync(configPath, backupPath);
    } catch {
      // best-effort backup
    }
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    const message = `Config file at ${configPath} has validation errors.`;
    throw new ConfigLoadError(configPath, `${message} Backed up to ${backupPath}.`, issues, backupPath);
  }

  const clientEntries: Partial<Record<ClientId, McpxConfig["clients"][ClientId]>> = {};
  for (const [key, value] of Object.entries(parsed.data.clients)) {
    clientEntries[key as ClientId] = value;
  }

  const servers = Object.fromEntries(
    Object.entries(parsed.data.servers).map(([name, spec]) => [name, normalizeServerSpecEnabled(spec)])
  );

  return repairConfig({
    schemaVersion: 1,
    consumers: parsed.data.consumers,
    packages: parsed.data.packages,
    revision: parsed.data.revision,
    harnesses: parsed.data.harnesses,
    origins: parsed.data.origins,
    gateway: parsed.data.gateway,
    servers,
    clients: clientEntries,
    projects: parsed.data.projects,
    plugins: parsed.data.plugins,
    marketplaces: ensureDefaultMarketplaces(parsed.data.marketplaces),
    secrets: parsed.data.secrets
  });
}

export function saveConfig(config: McpxConfig, configPath = getConfigPath()): void {
  // Normalize in-place so callers see the resolved enabled flags after saving.
  config.servers = Object.fromEntries(
    Object.entries(config.servers).map(([name, spec]) => [name, normalizeServerSpecEnabled(spec)])
  );
  writeJsonAtomic(configPath, config);
}

export function loadProjectConfig(projectConfigPath: string, options?: { strict?: boolean }): ProjectLocalConfig {
  if (options?.strict) {
    const raw = readJsonFile(projectConfigPath, null);
    if (raw === null) {
      return { servers: {} };
    }
    const parsed = projectConfigSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ConfigLoadError(projectConfigPath, `Project config at ${projectConfigPath} has validation errors.`, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
    }
    return parsed.data;
  }

  const raw = readJsonFile(projectConfigPath, { servers: {} });
  const parsed = projectConfigSchema.safeParse(raw);
  if (!parsed.success) {
    return { servers: {} };
  }
  return parsed.data;
}

export function saveProjectConfig(config: ProjectLocalConfig, projectConfigPath: string): void {
  config.servers = Object.fromEntries(
    Object.entries(config.servers).map(([name, spec]) => [name, normalizeServerSpecEnabled(spec)])
  );
  writeJsonAtomic(projectConfigPath, config);
}

export function loadMergedConfig(configPath = getConfigPath()): McpxConfig {
  const config = loadConfig(configPath);

  if (!config.projects) {
    config.projects = {};
  }

  // Migrate legacy per-project .mcpx.json servers into the global catalog.
  // Servers are folded in under their plain name (no namespace prefix).
  // Skip any name that already exists in the catalog so the migration is idempotent.
  for (const [projectPath] of Object.entries(config.projects)) {
    const localPath = path.join(projectPath, ".mcpx.json");
    if (!fs.existsSync(localPath)) {
      continue;
    }
    try {
      const localConfig = loadProjectConfig(localPath);
      for (const [serverName, spec] of Object.entries(localConfig.servers)) {
        if (config.servers[serverName]) continue; // already in catalog
        const normalized = normalizeServerSpecEnabled(spec);
        if (normalized.transport === "stdio" && !(normalized as StdioServerSpec).cwd) {
          (normalized as StdioServerSpec & { enabled: boolean }).cwd = projectPath;
        }
        config.servers[serverName] = normalized;
      }
    } catch {
      // Ignore errors loading a project config so a bad local file doesn't crash the gateway.
    }
  }

  return config;
}

export interface ActiveConfigContext {
  type: "global" | "project";
  configPath: string;
  projectPath?: string;
  config: McpxConfig;
  save: () => void;
}

export function migrateProjectServers(config: McpxConfig, projectPath: string): { migrated: string[]; conflicts: string[] } {
  const localConfigPath = path.join(projectPath, ".mcpx.json");
  if (!fs.existsSync(localConfigPath)) {
    return { migrated: [], conflicts: [] };
  }

  const migrated: string[] = [];
  const conflicts: string[] = [];
  try {
    const localConfig = loadProjectConfig(localConfigPath);
    for (const [serverName, spec] of Object.entries(localConfig.servers)) {
      if (config.servers[serverName]) {
        conflicts.push(serverName);
        continue;
      }
      const normalized = normalizeServerSpecEnabled(spec);
      if (normalized.transport === "stdio" && !(normalized as StdioServerSpec).cwd) {
        (normalized as StdioServerSpec & { enabled: boolean }).cwd = projectPath;
      }
      config.servers[serverName] = normalized;
      migrated.push(serverName);
    }
  } catch {
    // ignore errors loading project config
  }
  return { migrated, conflicts };
}

export function resolveActiveConfig(options: { global?: boolean; local?: boolean } = {}): ActiveConfigContext {
  const globalPath = getConfigPath();
  const globalConfig = loadConfig(globalPath);

  if (!options.global) {
    const projectConfigPath = findProjectConfigPath();
    if (options.local) {
      const projectPath = projectConfigPath ? path.dirname(projectConfigPath) : process.cwd();
      const localPath = path.join(projectPath, ".mcpx.json");
      const projectConfig = loadProjectConfig(localPath);
      const mergedConfig: McpxConfig = {
        ...globalConfig,
        servers: { ...globalConfig.servers, ...projectConfig.servers }
      };
      return {
        type: "project",
        configPath: localPath,
        projectPath,
        config: mergedConfig,
        save: () => {
          const localServers: Record<string, any> = {};
          for (const [name, spec] of Object.entries(mergedConfig.servers)) {
            if (!(name in globalConfig.servers)) {
              localServers[name] = spec;
            }
          }
          saveProjectConfig({ ...projectConfig, servers: localServers }, localPath);
        }
      };
    }
    if (projectConfigPath) {
      const projectPath = path.dirname(projectConfigPath);
      return {
        type: "project",
        configPath: globalPath,
        projectPath,
        config: globalConfig,
        save: () => saveConfig(globalConfig, globalPath)
      };
    }
  }

  return {
    type: "global",
    configPath: globalPath,
    config: globalConfig,
    save: () => saveConfig(globalConfig, globalPath)
  };
}
