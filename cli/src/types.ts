/** Harness IDs come from the adapter registry, including project installations. */
export type ClientId = string;

export type PluginComponent = "mcpServers" | "skills" | "hooks" | "agents" | "commands";

export interface HttpServerSpec {
  scope?: string;
  transport: "http";
  url: string;
  headers?: Record<string, string>;
  enabled?: boolean;
}

export interface StdioServerSpec {
  scope?: string;
  transport: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  enabled?: boolean;
}

export type UpstreamServerSpec = HttpServerSpec | StdioServerSpec;

export interface GatewayConfig {
  port: number;
  tokenRef: string;
  autoStart: boolean;
}

/** Where stored secrets live. `file` is the default encrypted file; `keychain` is opt-in. */
export type SecretBackendKind = "file" | "keychain";

export type ClientStatus = "SYNCED" | "UNSUPPORTED_HTTP" | "ERROR" | "SKIPPED";

export interface ClientSyncState {
  status: ClientStatus;
  lastSyncAt?: string;
  message?: string;
  configPath?: string;
}

export interface ProjectConfig {
  name: string;
  path: string;
  disabledServers?: string[];
}

export interface ProjectScope {
  path: string;
  disabledServerNames: string[]; // already in "<server> (mcpx)" form
}

export interface McpxConfig {
  schemaVersion: 1;
  consumers?: Record<string, { tokenRef: string; projectPath?: string }>;
  packages?: Record<string, { id: string; root: string; source: string; harness: string; fingerprint: string; pinned: boolean; name?: string; identity?: string; servers?: string[]; skills?: Array<{ id: string; path: string; projectionPath: string }>; scope?: string; previous?: { root: string; fingerprint: string } }>;
  revision?: number;
  harnesses?: Record<string, { mode: "observe" | "selected" | "automatic" }>;
  origins?: Record<string, { id: string; kind: string; harness: string; source: string; nativeKey: string; fingerprint: string; operationId: string }>;
  name?: string;
  gateway: GatewayConfig;
  servers: Record<string, UpstreamServerSpec>;
  clients: Partial<Record<ClientId, ClientSyncState>>;
  projects?: Record<string, ProjectConfig>;
  plugins?: Record<string, ManagedPlugin>;
  marketplaces?: Record<string, ManagedMarketplace>;
  secrets?: {
    backend: SecretBackendKind;
  };
}

export interface ManagedEntry {
  fingerprint: string;
  lastSyncedAt: string;
}

export interface ManagedClientState {
  configPath: string;
  entries: Record<string, ManagedEntry>;
}

export interface ManagedIndex {
  schemaVersion: 1;
  managed: Record<string, ManagedClientState>;
}

export interface ClientImportCandidate {
  clientId: ClientId;
  configPath?: string;
  sourceEntryName: string;
  serverName: string;
  spec: UpstreamServerSpec;
}

export interface ClientImportSkippedEntry {
  clientId: ClientId;
  configPath?: string;
  sourceEntryName: string;
  serverName: string;
  reason: string;
}

export interface ClientImportScanResult {
  clientId: ClientId;
  configPath?: string;
  candidates: ClientImportCandidate[];
  skipped: ClientImportSkippedEntry[];
}

export interface SyncImportedEntry {
  clientId: ClientId;
  configPath?: string;
  sourceEntryName: string;
  serverName: string;
}

export interface SyncDuplicateImportEntry {
  clientId: ClientId;
  configPath?: string;
  sourceEntryName: string;
  serverName: string;
}

export interface SyncImportConflictEntry {
  clientId: ClientId;
  configPath?: string;
  sourceEntryName: string;
  serverName: string;
  message: string;
}

export interface SyncImportErrorEntry {
  clientId: ClientId;
  configPath?: string;
  message: string;
}

export interface SyncImportReport {
  imported: SyncImportedEntry[];
  duplicates: SyncDuplicateImportEntry[];
  skipped: ClientImportSkippedEntry[];
  conflicts: SyncImportConflictEntry[];
  errors: SyncImportErrorEntry[];
}

export interface SyncResult {
  clientId: ClientId;
  status: ClientStatus;
  configPath?: string;
  message?: string;
  driftedEntries?: string[];
  /** Set with status "SKIPPED" when the client was not detected and nothing was written for it. */
  reason?: "not-installed";
}

export interface Skill {
  projectionPath?: string;
  scope?: string;
  ownerHarness?: string;
  id: string;
  content: string;
  /** Canonical directory containing SKILL.md and optional resources. */
  root?: string;
  source?: "authored" | "installed";
  readOnly?: boolean;
}

export interface PluginSyncInput {
  pluginId: string;
  pluginName: string;
  pluginRoot: string;
  components: Record<PluginComponent, boolean>;
  approvals: Partial<Record<PluginComponent, boolean>>;
  enabled: boolean;
  serverNames: string[];
  skills: DiscoveredComponent[];
  commands: DiscoveredComponent[];
  agents: DiscoveredComponent[];
  hooks: DiscoveredComponent[];
}

export interface PluginSyncResult {
  clientId: ClientId;
  status: "SYNCED" | "ERROR" | "SKIPPED";
  projectedDirs: string[];
  unsupported: PluginComponent[];
  error?: string;
}

export interface ClientInstallation {
  installed: boolean;
  /** The path (config file/dir, app bundle, binary) that proved the client is installed. */
  evidence?: string;
}

export interface HarnessDescriptor {
  label?: string;
  projectConfig?: string;
  skillPath?: string;
  projectSkills?: string;
  skillLayout?: "dir";
  pluginComponents?: PluginComponent[];
  stdioBridge?: boolean;
}
export interface ClientAdapter {
  descriptor?: HarnessDescriptor;
  managedName?(serverName: string): string;
  id: ClientId;
  displayName?: string;
  detectConfigPath(): string | null;
  /** Whether the client is installed on this machine. Adapters without it are treated as installed. */
  detectInstallation?(): ClientInstallation;
  supportsHttp(): boolean;
  scanForImports(config: McpxConfig, managedIndex: ManagedIndex): ClientImportScanResult;
  syncGateway(config: McpxConfig, options: SyncClientOptions): SyncResult;
  skillDirectory?(): string | undefined;
  additionalSkillDirectories?(): string[];
  syncSkills?(skills: Skill[]): void;
  syncPlugins?(plugins: PluginSyncInput[]): PluginSyncResult;
}

export interface SyncClientOptions {
  managedEntries: ManagedGatewayEntry[];
  managedIndex: ManagedIndex;
  managedIndexPath: string;
  sourceEntriesToRemove?: string[];
  projectScopes?: ProjectScope[];
}

export interface ManagedGatewayEntry {
  name: string;
  url: string;
  headers: Record<string, string>;
  enabled: boolean;
}

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface UpstreamServerRuntime {
  name: string;
  spec: UpstreamServerSpec;
}

export function isServerEnabled(spec: UpstreamServerSpec): boolean {
  return spec.enabled !== false;
}

export function normalizeServerSpecEnabled<T extends UpstreamServerSpec>(spec: T): T & { enabled: boolean } {
  return {
    ...spec,
    enabled: isServerEnabled(spec)
  };
}

export interface UpstreamTokenCount {
  tools: number;
  resources: number;
  prompts: number;
  total: number;
  error?: string;
  runtimeError?: string;
  errorCode?: string;
  runtimeErrorCode?: string;
}

export type PluginSourceType = "github" | "git" | "git-subdir" | "local" | "npm" | "marketplace";

export interface PluginSource {
  type: PluginSourceType;
  original: string;
  /** Canonical package name for npm sources, without the npm: prefix or ref. */
  packageName?: string;
  ref?: string;
  resolvedSha?: string;
  path?: string;
}

export interface DiscoveredComponent {
  id: string;
  type: PluginComponent;
  path: string;
  description?: string;
}

export interface DiscoveredMcpServer {
  id: string;
  transport?: "stdio" | "http";
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  oauthResource?: string;
  headers?: Record<string, string>;
}

export interface DiscoveredComponents {
  skills: DiscoveredComponent[];
  commands: DiscoveredComponent[];
  agents: DiscoveredComponent[];
  hooks: DiscoveredComponent[];
  mcpServers: DiscoveredMcpServer[];
}

export interface PluginManifest {
  name: string;
  version: string;
  description?: string;
  source?: string;
  icon?: string;
  assets?: string[];
  entry?: string;
  author?: { name: string; email?: string; url?: string };
  homepage?: string;
  repository?: string;
  license?: string;
  keywords?: string[];
  displayName?: string;
  category?: string;
  declaredCapabilities?: string[];
}

export type MarketplaceFormat = "claude" | "codex" | "cursor";
export type MarketplaceSourceType = "github" | "git" | "local" | "hosted-json";

export interface ManagedMarketplace {
  name: string;
  displayName: string;
  source: string;
  sourceType: MarketplaceSourceType;
  manifestPath?: string;
  format?: MarketplaceFormat;
  builtIn: boolean;
  autoUpdate: boolean;
  addedAt: string;
  lastCheckedAt?: string;
  lastUpdatedAt?: string;
  resolvedRevision?: string;
  status: "ready" | "stale" | "error" | "unavailable";
  error?: string;
}

export interface MarketplaceListing {
  id: string;
  name: string;
  displayName: string;
  marketplace: string;
  description?: string;
  author?: { name: string; email?: string; url?: string };
  homepage?: string;
  version?: string;
  category?: string;
  tags: string[];
  source: unknown;
  supportedCapabilities: string[];
  unsupportedCapabilities: string[];
  compatible: boolean;
  installed: boolean;
  authentication?: string;
  compatibilityError?: string;
}

export interface MarketplaceCatalog {
  listings: MarketplaceListing[];
  incompleteSources: string[];
}

export interface MarketplacePluginDetail extends MarketplaceListing {
  manifest: PluginManifest | null;
  discovered: DiscoveredComponents;
  resolvedSource?: string;
  sourceFingerprint?: string;
}

export interface ManagedPlugin {
  id: string;
  name: string;
  source: string;
  version: string;
  ref: string;
  resolvedSha: string;
  installedAt: string;
  root: string;
  dataDir: string;
  components: Record<PluginComponent, boolean>;
  discovered: DiscoveredComponents;
  enabled: boolean;
  status: "healthy" | "unhealthy" | "preparing" | "updating" | "error";
  error?: string;
  serverNames: string[];
  projectedClients: string[];
  config?: Record<string, unknown>;
  approvals?: Partial<Record<PluginComponent, boolean>>;
  marketplace?: {
    name: string;
    pluginName: string;
    sourceFingerprint: string;
  };
  updateError?: string;
  pinned?: boolean;
  previous?: { version: string; resolvedSha: string; root: string; source?: string; sourceFingerprint?: string };
  projectOverrides?: Record<string, {
    enabled?: boolean;
    components?: Partial<Record<PluginComponent, boolean>>;
    config?: Record<string, unknown>;
  }>;
}
