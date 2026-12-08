import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { loadManagedIndex } from "./managed-index.js";
import { installationAdapters, synchronizationTargets, type HarnessInstallation, type SyncMode } from "./harnesses.js";
import { readNativeDocument, nativeServers } from "./native-document.js";
import { buildProjectScopes, getGatewayUrl } from "./sync.js";
import { currentHost, getClientDefinition, type HostContext } from "../adapters/index.js";
import type { ConfigFormat } from "../adapters/catalogue.js";
import { isServerEnabled, type ClientAdapter, type ManagedGatewayEntry, type McpxConfig } from "../types.js";
import { sha256 } from "../util/fs.js";

export type SyncPlanAction = "create" | "update" | "remove" | "conflict" | "unchanged";
export type SyncPlanConflictKind = "local-edit" | "local-edit-remove" | "unmanaged-collision";
export type SyncPlanFieldDiffKind = "added" | "removed" | "changed";
export type SyncPlanHarnessStatus = "up-to-date" | "changes" | "conflict" | "observe" | "blocked" | "unsupported" | "error";

export interface SyncPlanFieldDiff {
  path: string;
  kind: SyncPlanFieldDiffKind;
  before?: unknown;
  after?: unknown;
  redacted?: boolean;
}

export interface SyncPlanChange {
  name: string;
  serverName?: string;
  action: SyncPlanAction;
  conflictKind?: SyncPlanConflictKind;
  drifted: boolean;
  reason?: string;
  fields: SyncPlanFieldDiff[];
}

export interface HarnessSyncPlan {
  id: string;
  harness: string;
  label: string;
  scope: "global" | "project";
  projectPath?: string;
  mode: SyncMode;
  format?: ConfigFormat;
  configPath: string | null;
  configExists: boolean;
  container?: string[];
  status: SyncPlanHarnessStatus;
  changes: SyncPlanChange[];
  documentChanges: SyncPlanFieldDiff[];
  summary: {
    create: number;
    update: number;
    remove: number;
    conflict: number;
    unchanged: number;
    documentChanges: number;
  };
  message: string;
}

export interface SyncPlan {
  revision: number;
  gatewayUrl: string;
  harnesses: HarnessSyncPlan[];
  summary: {
    clients: number;
    clientsWithChanges: number;
    clientsWithConflicts: number;
    clientsBlockedOrError: number;
    create: number;
    update: number;
    remove: number;
    conflict: number;
    unchanged: number;
    documentChanges: number;
  };
}

export interface SyncPlanOptions {
  host?: Partial<HostContext>;
  configPath?: string;
  managedIndexPath?: string;
}

const INTERNAL_MANAGED_TOKEN = "mcpx-internal-preview-token";
const SYNTHETIC_AUTH_HEADER = `Bearer ${INTERNAL_MANAGED_TOKEN}`;
const SAFE_TRANSPORT_VALUES = new Set(["http", "stdio", "streamable-http", "streamableHttp", "remote", "local", "sse"]);
const KEY_VALUE_CONTAINERS = new Set(["headers", "http_headers", "env", "environment"]);
const URL_FIELDS = new Set(["url", "httpUrl"]);
const TRANSPORT_FIELDS = new Set(["type", "transport", "transportType"]);
const BOOLEAN_FIELDS = new Set(["enabled", "disabled"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (value instanceof Date || value instanceof RegExp) return false;
  return true;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function safeUrlOrigin(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return undefined;
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.host.length === 0) {
    return undefined;
  }
  return `${parsed.protocol}//${parsed.host}`;
}

function safeTransportValue(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_TRANSPORT_VALUES.has(value) ? value : undefined;
}

function safeBooleanValue(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function isManagedCredentialPath(fieldPath: string): boolean {
  const lower = fieldPath.toLowerCase();
  return lower === "headers.authorization" || lower === "http_headers.authorization" || fieldPath === "env.MCPX_PROXY_TOKEN";
}

function normalizeRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort((a, b) => a.localeCompare(b))) {
    const val = record[key];
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      out[key] = val.map((item) => (isPlainRecord(item) ? normalizeRecord(item) : item));
    } else if (isPlainRecord(val)) {
      out[key] = normalizeRecord(val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    return left.every((item, idx) => valuesEqual(item, right[idx]));
  }
  if (isPlainRecord(left) && isPlainRecord(right)) {
    return JSON.stringify(normalizeRecord(left)) === JSON.stringify(normalizeRecord(right));
  }
  return false;
}

function sortedDefinedKeys(record: Record<string, unknown> | undefined): string[] {
  if (!record) return [];
  return Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort((a, b) => a.localeCompare(b));
}

function diffKeyValueContainer(
  key: string,
  beforeVal: unknown,
  afterVal: unknown,
  options: { isTracked: boolean; managedCredentialUnchanged: boolean }
): SyncPlanFieldDiff[] {
  const hasBefore = beforeVal !== undefined;
  const hasAfter = afterVal !== undefined;

  if (!hasBefore && hasAfter) {
    if (!isPlainRecord(afterVal)) return [{ path: key, kind: "added", redacted: true }];
    const subKeys = sortedDefinedKeys(afterVal);
    if (subKeys.length === 0) return [{ path: key, kind: "added", redacted: true }];
    return subKeys.map((subKey) => ({ path: `${key}.${subKey}`, kind: "added", redacted: true }));
  }

  if (hasBefore && !hasAfter) {
    if (!isPlainRecord(beforeVal)) return [{ path: key, kind: "removed", redacted: true }];
    const subKeys = sortedDefinedKeys(beforeVal);
    if (subKeys.length === 0) return [{ path: key, kind: "removed", redacted: true }];
    return subKeys.map((subKey) => ({ path: `${key}.${subKey}`, kind: "removed", redacted: true }));
  }

  if (!isPlainRecord(beforeVal) || !isPlainRecord(afterVal)) {
    return valuesEqual(beforeVal, afterVal) ? [] : [{ path: key, kind: "changed", redacted: true }];
  }

  const diffs: SyncPlanFieldDiff[] = [];
  const subKeys = [...new Set([...sortedDefinedKeys(beforeVal), ...sortedDefinedKeys(afterVal)])].sort((a, b) => a.localeCompare(b));
  for (const subKey of subKeys) {
    const subPath = `${key}.${subKey}`;
    const bSub = beforeVal[subKey];
    const aSub = afterVal[subKey];
    if (bSub === undefined && aSub !== undefined) {
      diffs.push({ path: subPath, kind: "added", redacted: true });
      continue;
    }
    if (bSub !== undefined && aSub === undefined) {
      diffs.push({ path: subPath, kind: "removed", redacted: true });
      continue;
    }
    if (bSub !== undefined && aSub !== undefined) {
      if (isManagedCredentialPath(subPath)) {
        if (options.managedCredentialUnchanged) continue;
        if (!options.isTracked) {
          diffs.push({ path: subPath, kind: "changed", redacted: true });
        }
        continue;
      }
      if (!valuesEqual(bSub, aSub)) {
        diffs.push({ path: subPath, kind: "changed", redacted: true });
      }
    }
  }
  return diffs;
}

function diffUrlField(key: string, beforeVal: unknown, afterVal: unknown): SyncPlanFieldDiff[] {
  const hasBefore = beforeVal !== undefined;
  const hasAfter = afterVal !== undefined;

  if (!hasBefore && hasAfter) {
    const afterOrigin = safeUrlOrigin(afterVal);
    return [{ path: key, kind: "added", ...(afterOrigin ? { after: afterOrigin } : {}), redacted: true }];
  }
  if (hasBefore && !hasAfter) {
    const beforeOrigin = safeUrlOrigin(beforeVal);
    return [{ path: key, kind: "removed", ...(beforeOrigin ? { before: beforeOrigin } : {}), redacted: true }];
  }
  if (valuesEqual(beforeVal, afterVal)) return [];

  const beforeOrigin = safeUrlOrigin(beforeVal);
  const afterOrigin = safeUrlOrigin(afterVal);
  if (beforeOrigin && afterOrigin && beforeOrigin === afterOrigin) {
    return [{ path: key, kind: "changed", redacted: true }];
  }
  return [{
    path: key,
    kind: "changed",
    ...(beforeOrigin ? { before: beforeOrigin } : {}),
    ...(afterOrigin ? { after: afterOrigin } : {}),
    redacted: true
  }];
}

function diffAllowlistedScalar(
  key: string,
  beforeVal: unknown,
  afterVal: unknown,
  allow: (value: unknown) => string | boolean | undefined
): SyncPlanFieldDiff[] {
  const hasBefore = beforeVal !== undefined;
  const hasAfter = afterVal !== undefined;

  if (!hasBefore && hasAfter) {
    const safeAfter = allow(afterVal);
    return [{ path: key, kind: "added", ...(safeAfter !== undefined ? { after: safeAfter } : { redacted: true }) }];
  }
  if (hasBefore && !hasAfter) {
    const safeBefore = allow(beforeVal);
    return [{ path: key, kind: "removed", ...(safeBefore !== undefined ? { before: safeBefore } : { redacted: true }) }];
  }
  if (valuesEqual(beforeVal, afterVal)) return [];

  const safeBefore = allow(beforeVal);
  const safeAfter = allow(afterVal);
  return [{
    path: key,
    kind: "changed",
    ...(safeBefore !== undefined ? { before: safeBefore } : {}),
    ...(safeAfter !== undefined ? { after: safeAfter } : {}),
    ...(safeBefore === undefined || safeAfter === undefined ? { redacted: true } : {})
  }];
}

function diffOpaqueValue(
  fieldPath: string,
  beforeVal: unknown,
  afterVal: unknown,
  allowNestedObject: boolean
): SyncPlanFieldDiff[] {
  const hasBefore = beforeVal !== undefined;
  const hasAfter = afterVal !== undefined;

  if (!hasBefore && hasAfter) {
    if (allowNestedObject && isPlainRecord(afterVal)) {
      const subKeys = sortedDefinedKeys(afterVal);
      if (subKeys.length === 0) return [{ path: fieldPath, kind: "added", redacted: true }];
      return subKeys.flatMap((subKey) => diffOpaqueValue(`${fieldPath}.${subKey}`, undefined, afterVal[subKey], true));
    }
    return [{ path: fieldPath, kind: "added", redacted: true }];
  }

  if (hasBefore && !hasAfter) {
    if (allowNestedObject && isPlainRecord(beforeVal)) {
      const subKeys = sortedDefinedKeys(beforeVal);
      if (subKeys.length === 0) return [{ path: fieldPath, kind: "removed", redacted: true }];
      return subKeys.flatMap((subKey) => diffOpaqueValue(`${fieldPath}.${subKey}`, beforeVal[subKey], undefined, true));
    }
    return [{ path: fieldPath, kind: "removed", redacted: true }];
  }

  if (valuesEqual(beforeVal, afterVal)) return [];

  if (allowNestedObject && isPlainRecord(beforeVal) && isPlainRecord(afterVal)) {
    const subKeys = [...new Set([...sortedDefinedKeys(beforeVal), ...sortedDefinedKeys(afterVal)])].sort((a, b) => a.localeCompare(b));
    return subKeys.flatMap((subKey) => diffOpaqueValue(`${fieldPath}.${subKey}`, beforeVal[subKey], afterVal[subKey], true));
  }

  return [{ path: fieldPath, kind: "changed", redacted: true }];
}

function diffNativeEntries(
  rawBefore: unknown,
  rawAfter: unknown,
  options: { isTracked: boolean; managedCredentialUnchanged: boolean }
): SyncPlanFieldDiff[] {
  const hasBefore = rawBefore !== undefined;
  const hasAfter = rawAfter !== undefined;

  if (!hasBefore && !hasAfter) return [];
  if (hasBefore && !isPlainRecord(rawBefore)) {
    return hasAfter && valuesEqual(rawBefore, rawAfter)
      ? []
      : [{ path: "(entry)", kind: hasAfter ? "changed" : "removed", redacted: true }];
  }
  if (hasAfter && !isPlainRecord(rawAfter)) {
    return hasBefore && valuesEqual(rawBefore, rawAfter)
      ? []
      : [{ path: "(entry)", kind: hasBefore ? "changed" : "added", redacted: true }];
  }

  const beforeRec = hasBefore ? rawBefore : undefined;
  const afterRec = hasAfter ? rawAfter : undefined;
  const keys = [...new Set([...sortedDefinedKeys(beforeRec), ...sortedDefinedKeys(afterRec)])].sort((a, b) => a.localeCompare(b));
  const diffs: SyncPlanFieldDiff[] = [];

  for (const key of keys) {
    const beforeVal = beforeRec?.[key];
    const afterVal = afterRec?.[key];
    if (beforeVal === undefined && afterVal === undefined) continue;

    if (KEY_VALUE_CONTAINERS.has(key)) {
      diffs.push(...diffKeyValueContainer(key, beforeVal, afterVal, options));
      continue;
    }
    if (URL_FIELDS.has(key)) {
      diffs.push(...diffUrlField(key, beforeVal, afterVal));
      continue;
    }
    if (TRANSPORT_FIELDS.has(key)) {
      diffs.push(...diffAllowlistedScalar(key, beforeVal, afterVal, safeTransportValue));
      continue;
    }
    if (BOOLEAN_FIELDS.has(key)) {
      diffs.push(...diffAllowlistedScalar(key, beforeVal, afterVal, safeBooleanValue));
      continue;
    }

    const allowNestedObject = key !== "args" && key !== "command";
    diffs.push(...diffOpaqueValue(key, beforeVal, afterVal, allowNestedObject));
  }

  return diffs;
}

function detectManagedCredentialPath(rawProposed: unknown, rawCurrent: unknown): string {
  const pRec = isPlainRecord(rawProposed) ? rawProposed : {};
  const cRec = isPlainRecord(rawCurrent) ? rawCurrent : {};

  for (const containerKey of ["http_headers", "headers"] as const) {
    const pObj = isPlainRecord(pRec[containerKey]) ? pRec[containerKey] : undefined;
    const cObj = isPlainRecord(cRec[containerKey]) ? cRec[containerKey] : undefined;
    const authKey = [...new Set([...Object.keys(pObj ?? {}), ...Object.keys(cObj ?? {})])]
      .find((key) => key.toLowerCase() === "authorization");
    if (authKey) return `${containerKey}.${authKey}`;
  }

  for (const envKey of ["env"] as const) {
    const pEnv = isPlainRecord(pRec[envKey]) ? pRec[envKey] : undefined;
    const cEnv = isPlainRecord(cRec[envKey]) ? cRec[envKey] : undefined;
    if ((pEnv && "MCPX_PROXY_TOKEN" in pEnv) || (cEnv && "MCPX_PROXY_TOKEN" in cEnv)) {
      return `${envKey}.MCPX_PROXY_TOKEN`;
    }
  }

  return "credentials";
}

function diffStringArrayDocumentField(fieldPath: string, beforeVal: unknown, afterVal: unknown): SyncPlanFieldDiff[] {
  const hasBefore = beforeVal !== undefined;
  const hasAfter = afterVal !== undefined;
  if (!hasBefore && !hasAfter) return [];

  if (!hasBefore && hasAfter) {
    return isStringArray(afterVal)
      ? [{ path: fieldPath, kind: "added", after: afterVal }]
      : [{ path: fieldPath, kind: "added", redacted: true }];
  }
  if (hasBefore && !hasAfter) {
    return isStringArray(beforeVal)
      ? [{ path: fieldPath, kind: "removed", before: beforeVal }]
      : [{ path: fieldPath, kind: "removed", redacted: true }];
  }
  if (valuesEqual(beforeVal, afterVal)) return [];

  const safeBefore = isStringArray(beforeVal) ? beforeVal : undefined;
  const safeAfter = isStringArray(afterVal) ? afterVal : undefined;
  return [{
    path: fieldPath,
    kind: "changed",
    ...(safeBefore !== undefined ? { before: safeBefore } : {}),
    ...(safeAfter !== undefined ? { after: safeAfter } : {}),
    ...(safeBefore === undefined || safeAfter === undefined ? { redacted: true } : {})
  }];
}

function cloneDocumentSliceForAfterMerge(harness: string, doc: Record<string, unknown>): Record<string, unknown> {
  if (harness === "claude") {
    const slice: Record<string, unknown> = {};
    if (doc.disabledMcpServers !== undefined) {
      slice.disabledMcpServers = structuredClone(doc.disabledMcpServers);
    }
    if (isPlainRecord(doc.projects)) {
      const projects: Record<string, Record<string, unknown>> = {};
      for (const projectPath of sortedDefinedKeys(doc.projects)) {
        const rawProject = doc.projects[projectPath];
        if (isPlainRecord(rawProject)) {
          projects[projectPath] = rawProject.disabledMcpServers !== undefined
            ? { disabledMcpServers: structuredClone(rawProject.disabledMcpServers) }
            : {};
        }
      }
      slice.projects = projects;
    }
    return slice;
  }

  if (harness === "qwen") {
    if (isPlainRecord(doc.mcp) && doc.mcp.excluded !== undefined) {
      return { mcp: { excluded: structuredClone(doc.mcp.excluded) } };
    }
    return {};
  }

  return {};
}

function computeDocumentChanges(
  config: McpxConfig,
  installation: HarnessInstallation,
  doc: Record<string, unknown>,
  managedNames: string[]
): SyncPlanFieldDiff[] {
  const def = getClientDefinition(installation.harness);
  if (!def?.afterMerge || installation.projectPath) return [];

  const beforeSlice = cloneDocumentSliceForAfterMerge(installation.harness, doc);
  const afterSlice = cloneDocumentSliceForAfterMerge(installation.harness, doc);

  def.afterMerge(
    afterSlice,
    {
      managedEntries: [],
      managedIndex: { schemaVersion: 1, managed: {} },
      managedIndexPath: "",
      projectScopes: buildProjectScopes(config)
    },
    managedNames
  );

  if (installation.harness === "claude") {
    const diffs: SyncPlanFieldDiff[] = [];
    diffs.push(...diffStringArrayDocumentField("disabledMcpServers", beforeSlice.disabledMcpServers, afterSlice.disabledMcpServers));

    const beforeProjects = isPlainRecord(beforeSlice.projects) ? beforeSlice.projects : {};
    const afterProjects = isPlainRecord(afterSlice.projects) ? afterSlice.projects : {};
    const projectPaths = [...new Set([...sortedDefinedKeys(beforeProjects), ...sortedDefinedKeys(afterProjects)])]
      .sort((a, b) => a.localeCompare(b));

    for (const projectPath of projectPaths) {
      const bProj = isPlainRecord(beforeProjects[projectPath]) ? beforeProjects[projectPath] : undefined;
      const aProj = isPlainRecord(afterProjects[projectPath]) ? afterProjects[projectPath] : undefined;
      diffs.push(...diffStringArrayDocumentField(
        `projects.${projectPath}.disabledMcpServers`,
        bProj?.disabledMcpServers,
        aProj?.disabledMcpServers
      ));
    }
    return diffs;
  }

  if (installation.harness === "qwen") {
    const beforeMcp = isPlainRecord(beforeSlice.mcp) ? beforeSlice.mcp : undefined;
    const afterMcp = isPlainRecord(afterSlice.mcp) ? afterSlice.mcp : undefined;
    return diffStringArrayDocumentField("mcp.excluded", beforeMcp?.excluded, afterMcp?.excluded);
  }

  return valuesEqual(beforeSlice, afterSlice) ? [] : [{ path: "document", kind: "changed", redacted: true }];
}

function emptySummary(): HarnessSyncPlan["summary"] {
  return { create: 0, update: 0, remove: 0, conflict: 0, unchanged: 0, documentChanges: 0 };
}

function buildStaticHarnessPlan(
  installation: HarnessInstallation,
  format: ConfigFormat | undefined,
  container: string[] | undefined,
  configExists: boolean,
  status: SyncPlanHarnessStatus,
  message: string
): HarnessSyncPlan {
  return {
    id: installation.id,
    harness: installation.harness,
    label: installation.label,
    scope: installation.scope,
    ...(installation.projectPath ? { projectPath: installation.projectPath } : {}),
    mode: installation.mode,
    ...(format ? { format } : {}),
    configPath: installation.configPath,
    configExists,
    ...(container ? { container } : {}),
    status,
    changes: [],
    documentChanges: [],
    summary: emptySummary(),
    message
  };
}

function planHarness(
  config: McpxConfig,
  index: ReturnType<typeof loadManagedIndex>,
  gatewayUrl: string,
  host: HostContext,
  installation: HarnessInstallation,
  adapter: ClientAdapter
): HarnessSyncPlan {
  const def = getClientDefinition(installation.harness);
  const format = def?.format;
  const container = def?.container;
  const configExists = Boolean(installation.configPath && fs.existsSync(installation.configPath));

  if (installation.mode === "observe") {
    return buildStaticHarnessPlan(
      installation,
      format,
      container,
      configExists,
      "observe",
      "Observe only — mcpx will not modify this configuration."
    );
  }

  if (!adapter.supportsHttp()) {
    return buildStaticHarnessPlan(
      installation,
      format,
      container,
      configExists,
      "unsupported",
      "Client adapter does not support MCP over HTTP."
    );
  }

  if (installation.configPath && def?.syncBlocker) {
    try {
      const blocked = def.syncBlocker(installation.configPath, host);
      if (blocked) {
        return buildStaticHarnessPlan(installation, format, container, configExists, "blocked", blocked);
      }
    } catch {
      return buildStaticHarnessPlan(
        installation,
        format,
        container,
        configExists,
        "error",
        `${installation.label} settings could not be verified safely; sync will refuse to overwrite it.`
      );
    }
  }

  const scopedServers = Object.entries(config.servers).filter(([, spec]) =>
    !spec.scope || (installation.projectPath !== undefined && path.resolve(spec.scope) === path.resolve(installation.projectPath))
  );

  const seenNormalized = new Set<string>();
  const renamedEntries: Array<{ serverName: string; name: string; entry: ManagedGatewayEntry }> = [];

  for (const [serverName, spec] of scopedServers) {
    const managedName = def?.managedName
      ? def.managedName(serverName)
      : adapter.managedName?.(serverName) ?? `${serverName} (mcpx)`;
    if (def?.managedName) {
      const identity = managedName.replace(/-/g, "_");
      if (seenNormalized.has(identity)) {
        return buildStaticHarnessPlan(
          installation,
          format,
          container,
          configExists,
          "blocked",
          `${def.displayName} server names collide after normalization; rename the integrations.`
        );
      }
      seenNormalized.add(identity);
    }
    renamedEntries.push({
      serverName,
      name: managedName,
      entry: {
        name: managedName,
        url: `${gatewayUrl}?upstream=${encodeURIComponent(serverName)}`,
        headers: { Authorization: SYNTHETIC_AUTH_HEADER },
        enabled: isServerEnabled(spec)
      }
    });
  }

  const allManagedNames = renamedEntries.map((item) => item.name);
  const writtenEntries = def?.keepDisabled
    ? renamedEntries
    : renamedEntries.filter((item) => item.entry.enabled);

  const proposedByName = new Map<string, { serverName: string; rawProposed: Record<string, unknown> }>();
  try {
    for (const item of writtenEntries) {
      const rawProposed = def
        ? def.toEntry(item.entry, host)
        : { type: "http", url: item.entry.url, headers: item.entry.headers };
      proposedByName.set(item.name, {
        serverName: item.serverName,
        rawProposed
      });
    }
  } catch {
    return buildStaticHarnessPlan(
      installation,
      format,
      container,
      configExists,
      "error",
      `${installation.label} proposed entries could not be prepared safely.`
    );
  }

  let doc: Record<string, unknown> = {};
  let native: Record<string, unknown> = {};
  try {
    doc = installation.configPath ? readNativeDocument(installation.configPath) : {};
    native = installation.configPath ? nativeServers(installation.harness, doc) : {};
  } catch {
    const formatNote = format ? ` as ${format.toUpperCase()}` : "";
    return buildStaticHarnessPlan(
      installation,
      format,
      container,
      configExists,
      "error",
      `${installation.label} configuration could not be read safely${formatNote}; sync will refuse to overwrite it.`
    );
  }

  const recorded = index.managed[installation.id]?.entries ?? {};
  const changes: SyncPlanChange[] = [];

  for (const name of [...proposedByName.keys()].sort((a, b) => a.localeCompare(b))) {
    const { serverName, rawProposed } = proposedByName.get(name)!;
    const rawCurrent = native[name];

    if (rawCurrent === undefined) {
      const drifted = Boolean(recorded[name]);
      changes.push({
        name,
        serverName,
        action: "create",
        drifted,
        reason: drifted
          ? "Managed entry is missing from the client config and will be recreated."
          : "New managed entry will be added to the client config.",
        fields: diffNativeEntries(undefined, rawProposed, { isTracked: false, managedCredentialUnchanged: false })
      });
      continue;
    }

    if (!recorded[name]) {
      changes.push({
        name,
        serverName,
        action: "conflict",
        conflictKind: "unmanaged-collision",
        drifted: false,
        reason: `An unmanaged entry named "${name}" already exists; sync will pause instead of overwriting it.`,
        fields: diffNativeEntries(rawCurrent, rawProposed, { isTracked: false, managedCredentialUnchanged: false })
      });
      continue;
    }

    const fingerprintMatches = sha256(JSON.stringify(rawCurrent)) === recorded[name].fingerprint;
    const fields = diffNativeEntries(rawCurrent, rawProposed, {
      isTracked: true,
      managedCredentialUnchanged: fingerprintMatches
    });

    if (!fingerprintMatches) {
      const resolvedFields = fields.length > 0
        ? fields
        : [{
          path: detectManagedCredentialPath(rawProposed, rawCurrent),
          kind: "changed" as const,
          redacted: true
        }];
      changes.push({
        name,
        serverName,
        action: "conflict",
        conflictKind: "local-edit",
        drifted: true,
        reason: `Managed entry "${name}" was edited locally; sync will pause instead of overwriting it.`,
        fields: resolvedFields
      });
      continue;
    }

    if (fields.length > 0) {
      changes.push({
        name,
        serverName,
        action: "update",
        drifted: false,
        reason: "Gateway or server settings changed since last sync.",
        fields
      });
      continue;
    }

    changes.push({
      name,
      serverName,
      action: "unchanged",
      drifted: false,
      fields: []
    });
  }

  for (const name of Object.keys(recorded).sort((a, b) => a.localeCompare(b))) {
    if (proposedByName.has(name)) continue;
    const rawCurrent = native[name];

    if (rawCurrent === undefined) {
      changes.push({
        name,
        action: "remove",
        drifted: true,
        reason: "Managed entry is already absent from the client config; stale ownership record will be pruned.",
        fields: []
      });
      continue;
    }

    const fields = diffNativeEntries(rawCurrent, undefined, { isTracked: true, managedCredentialUnchanged: false });

    if (sha256(JSON.stringify(rawCurrent)) !== recorded[name].fingerprint) {
      changes.push({
        name,
        action: "conflict",
        conflictKind: "local-edit-remove",
        drifted: true,
        reason: `Managed entry "${name}" was edited locally and is scheduled for removal; sync will pause instead of deleting your edits.`,
        fields
      });
      continue;
    }

    changes.push({
      name,
      action: "remove",
      drifted: false,
      reason: "Server is disabled or removed from mcpx; managed entry will be removed.",
      fields
    });
  }

  let documentChanges: SyncPlanFieldDiff[] = [];
  try {
    documentChanges = computeDocumentChanges(config, installation, doc, allManagedNames);
  } catch {
    const formatNote = format ? ` as ${format.toUpperCase()}` : "";
    return buildStaticHarnessPlan(
      installation,
      format,
      container,
      configExists,
      "error",
      `${installation.label} configuration could not be read safely${formatNote}; sync will refuse to overwrite it.`
    );
  }

  const summary = emptySummary();
  for (const change of changes) {
    summary[change.action]++;
  }
  summary.documentChanges = documentChanges.length;

  let status: SyncPlanHarnessStatus;
  let message: string;
  if (summary.conflict > 0) {
    status = "conflict";
    message = "Sync will pause on this client until conflicts are resolved.";
  } else if (summary.create + summary.update + summary.remove + summary.documentChanges > 0) {
    status = "changes";
    message = installation.reload;
  } else {
    status = "up-to-date";
    message = "Configuration is up to date.";
  }

  return {
    id: installation.id,
    harness: installation.harness,
    label: installation.label,
    scope: installation.scope,
    ...(installation.projectPath ? { projectPath: installation.projectPath } : {}),
    mode: installation.mode,
    ...(format ? { format } : {}),
    configPath: installation.configPath,
    configExists,
    ...(container ? { container } : {}),
    status,
    changes,
    documentChanges,
    summary,
    message
  };
}

/** Read-only synchronization & drift preview; credentials are never read or exposed. */
export function planSynchronization(targets?: string[], options?: SyncPlanOptions): SyncPlan {
  const config = loadConfig(options?.configPath);
  const index = loadManagedIndex(options?.managedIndexPath);
  const host = currentHost(options?.host);
  const selected = new Set(synchronizationTargets(config, targets, host));
  const gatewayUrl = getGatewayUrl(config);

  const harnesses = installationAdapters(config, host)
    .filter(({ installation }) => selected.has(installation.id))
    .map(({ installation, adapter }) => planHarness(config, index, gatewayUrl, host, installation, adapter));

  const summary = {
    clients: harnesses.length,
    clientsWithChanges: 0,
    clientsWithConflicts: 0,
    clientsBlockedOrError: 0,
    create: 0,
    update: 0,
    remove: 0,
    conflict: 0,
    unchanged: 0,
    documentChanges: 0
  };

  for (const harness of harnesses) {
    if (harness.status === "changes") summary.clientsWithChanges++;
    if (harness.status === "conflict") summary.clientsWithConflicts++;
    if (harness.status === "blocked" || harness.status === "error" || harness.status === "unsupported") {
      summary.clientsBlockedOrError++;
    }
    summary.create += harness.summary.create;
    summary.update += harness.summary.update;
    summary.remove += harness.summary.remove;
    summary.conflict += harness.summary.conflict;
    summary.unchanged += harness.summary.unchanged;
    summary.documentChanges += harness.summary.documentChanges;
  }

  return {
    revision: config.revision ?? 0,
    gatewayUrl,
    harnesses,
    summary
  };
}
