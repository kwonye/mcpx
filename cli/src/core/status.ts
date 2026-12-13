import { getDaemonStatus, type DaemonStatus } from "./daemon.js";
import { getGatewayInternalUrl, getGatewayUrl } from "./sync.js";
import { listAuthBindings, secretRefName } from "./server-auth.js";
import { isServerEnabled, type ClientId, type ClientStatus, type ManagedIndex, type McpxConfig, type UpstreamServerSpec, type UpstreamTokenCount } from "../types.js";
import { SecretsManager } from "./secrets.js";
import { ensureGatewayToken } from "./registry.js";

import { installationAdapters } from "./harnesses.js";
import { getAdapters } from "../adapters/index.js";
export const STATUS_CLIENTS: ClientId[] = getAdapters().map(adapter => adapter.id);

export interface StatusAuthBinding {
  kind: "header" | "env";
  key: string;
  value: string;
  secretName?: string;
}

export interface StatusClientMapping {
  clientId: ClientId;
  managed: boolean;
  status: ClientStatus;
  configPath?: string;
  message?: string;
  lastSyncAt?: string;
}

export interface StatusServerEntry {
  name: string;
  enabled: boolean;
  transport: UpstreamServerSpec["transport"];
  target: string;
  /** Typed source configuration used by the desktop editor. */
  spec?: UpstreamServerSpec;
  authBindings: StatusAuthBinding[];
  clients: StatusClientMapping[];
  tokenCount?: UpstreamTokenCount;
  health?: "ok" | "error" | "unknown";
}

export interface StatusReport {
  gatewayUrl: string;
  daemon: DaemonStatus;
  upstreamCount: number;
  servers: StatusServerEntry[];
  clients: McpxConfig["clients"];
  projects?: McpxConfig["projects"];
  fetchError?: string;
  totalGlobalTokens?: number;
  totalProjectTokens?: Record<string, number>;
}

function describeServerTarget(spec: UpstreamServerSpec): string {
  if (spec.transport === "http") {
    return spec.url;
  }

  const args = (spec.args ?? []).join(" ");
  const command = `${spec.command}${args ? ` ${args}` : ""}`;
  return spec.cwd ? `${command} (cwd: ${spec.cwd})` : command;
}

function deriveClientStatus(managed: boolean, configured?: ClientStatus): ClientStatus {
  if (configured) {
    return configured;
  }

  return managed ? "SYNCED" : "SKIPPED";
}

function buildClientMappings(
  config: McpxConfig,
  managedIndex: ManagedIndex,
  serverName: string,
  installations: ReturnType<typeof installationAdapters>
): StatusClientMapping[] {
  return installations.map(({ adapter }) => {
    const clientId = adapter.id;
    const configState = config.clients[clientId];
    const managedClient = managedIndex.managed[clientId];
    const managedEntry = managedClient?.entries?.[adapter.managedName?.(serverName) ?? `${serverName} (mcpx)`];
    const managed = Boolean(managedEntry);

    return {
      clientId,
      managed,
      status: deriveClientStatus(managed, configState?.status),
      configPath: managedClient?.configPath ?? configState?.configPath,
      message: configState?.message,
      lastSyncAt: managedEntry?.lastSyncedAt ?? configState?.lastSyncAt
    };
  });
}

function buildAuthBindings(spec: UpstreamServerSpec): StatusAuthBinding[] {
  return listAuthBindings(spec).map((binding) => ({
    kind: binding.kind,
    key: binding.key,
    value: binding.value,
    secretName: secretRefName(binding.value) ?? undefined
  }));
}

async function fetchTokenCounts(gatewayUrl: string, token: string): Promise<{ counts: Record<string, UpstreamTokenCount>; fetchError?: string }> {
  try {
    const res = await fetch(gatewayUrl, {
      method: "POST",
      headers: {
        "authorization": `Bearer ${token}`
      },
      signal: AbortSignal.timeout(65_000)
    });
    if (!res.ok) {
      return { counts: {}, fetchError: `HTTP ${res.status}` };
    }
    const data = await res.json() as { counts?: Record<string, UpstreamTokenCount> };
    return { counts: data?.counts ?? {} };
  } catch (error) {
    return { counts: {}, fetchError: error instanceof Error ? error.message : String(error) };
  }
}

export async function buildStatusReport(
  config: McpxConfig,
  managedIndex: ManagedIndex,
  daemon: DaemonStatus = getDaemonStatus(config)
): Promise<StatusReport> {
  const secrets = new SecretsManager();
  const token = ensureGatewayToken(config, secrets);
  const gatewayUrl = getGatewayUrl(config);

  let tokenCounts: Record<string, UpstreamTokenCount> = {};
  let tokenCountFetchError: string | undefined;
  if (daemon.running) {
    const result = await fetchTokenCounts(getGatewayInternalUrl(config, "/internal/token-counts"), token);
    tokenCounts = result.counts;
    tokenCountFetchError = result.fetchError;
  }

  const projectEntries = Object.values(config.projects ?? {});
  const installations = installationAdapters(config);
  let totalGlobalTokens = 0;
  const totalProjectTokens: Record<string, number> = {};

  const serverNames = Object.keys(config.servers).sort((left, right) => left.localeCompare(right));
  const servers = serverNames.map((name) => {
    const spec = config.servers[name];
    let tokenCount = tokenCounts[name];

    // Only suppress method-level errors if at least one upstream call
    // succeeded (total > 0). When all three fail (tools, resources, prompts)
    // the error is likely auth or connectivity — show it so the user knows
    // they need to configure auth or check the server.
    if (tokenCount?.error && buildAuthBindings(spec).length > 0 && tokenCount.total > 0) {
      tokenCount = { ...tokenCount, error: undefined };
    }

    const health: "ok" | "error" | "unknown" = tokenCount
      ? (tokenCount.error || tokenCount.runtimeError ? "error" : "ok")
      : "unknown";

    const serverEntry = {
      name,
      enabled: isServerEnabled(spec),
      transport: spec.transport,
      target: describeServerTarget(spec),
      spec,
      authBindings: buildAuthBindings(spec),
      clients: buildClientMappings(config, managedIndex, name, installations),
      tokenCount,
      health
    };

    if (serverEntry.enabled && tokenCount) {
      if (!spec.scope) {
        totalGlobalTokens += tokenCount.total;
      }
      // For each registered project, accumulate tokens for servers effectively enabled there.
      for (const projectEntry of projectEntries) {
        if (spec.scope && spec.scope !== projectEntry.path) continue;
        if (!(projectEntry.disabledServers ?? []).includes(name)) {
          totalProjectTokens[projectEntry.path] = (totalProjectTokens[projectEntry.path] ?? 0) + tokenCount.total;
        }
      }
    }

    return serverEntry;
  });

  return {
    gatewayUrl,
    fetchError: tokenCountFetchError,
    daemon,
    upstreamCount: servers.length,
    servers,
    clients: config.clients,
    projects: config.projects,
    totalGlobalTokens,
    totalProjectTokens
  };
}
