import type { Command } from "commander";
import { loadConfig } from "../core/config.js";
import { SecretsManager } from "../core/secrets.js";
import { synchronizeClients } from "../core/sync.js";
import {
  planSynchronization,
  type HarnessSyncPlan,
  type SyncPlan,
  type SyncPlanChange,
  type SyncPlanFieldDiff,
  type SyncPlanHarnessStatus
} from "../core/sync-plan.js";
import { planAdoption, applyAdoption } from "../core/adoption.js";
import { listHarnesses } from "../core/harnesses.js";
import type { ClientId } from "../types.js";
import { captureTelemetryEvent, durationBucket, markTelemetryMilestone } from "../core/telemetry.js";
import { ensureDaemonIfEnabled, ensureExitCodeForSyncFailures, printSyncSummary, type CommandContext } from "./shared.js";

const HARNESS_STATUS_LABEL: Record<SyncPlanHarnessStatus, string> = {
  "up-to-date": "up to date",
  changes: "changes pending",
  conflict: "conflict (sync will pause)",
  observe: "observe only",
  blocked: "blocked",
  unsupported: "unsupported",
  error: "error"
};

const CONFLICT_KIND_LABEL: Record<NonNullable<SyncPlanChange["conflictKind"]>, string> = {
  "local-edit": "local edit",
  "local-edit-remove": "local edit vs removal",
  "unmanaged-collision": "unmanaged collision"
};

function formatDiffValue(value: unknown): string {
  if (value === undefined) return "(unset)";
  return JSON.stringify(value);
}

function formatFieldDiff(diff: SyncPlanFieldDiff, indent: string): string {
  const originSuffix = diff.redacted ? " (origin only)" : "";
  if (diff.kind === "added") {
    return diff.after !== undefined
      ? `${indent}+ ${diff.path}: ${formatDiffValue(diff.after)}${originSuffix}`
      : `${indent}+ ${diff.path} (value omitted)`;
  }
  if (diff.kind === "removed") {
    return diff.before !== undefined
      ? `${indent}- ${diff.path}: ${formatDiffValue(diff.before)}${originSuffix}`
      : `${indent}- ${diff.path} (value omitted)`;
  }
  if (diff.before !== undefined && diff.after !== undefined) {
    return `${indent}~ ${diff.path}: ${formatDiffValue(diff.before)} -> ${formatDiffValue(diff.after)}${originSuffix}`;
  }
  if (diff.before !== undefined) {
    return `${indent}~ ${diff.path}: ${formatDiffValue(diff.before)} -> (value omitted)`;
  }
  if (diff.after !== undefined) {
    return `${indent}~ ${diff.path}: (value omitted) -> ${formatDiffValue(diff.after)}`;
  }
  return `${indent}~ ${diff.path} (value changed; omitted)`;
}

function formatChangeLine(change: SyncPlanChange): string[] {
  const lines: string[] = [];
  let tag: string;
  if (change.action === "create") {
    tag = change.drifted ? "+ create (recreate missing)" : "+ create";
  } else if (change.action === "update") {
    tag = "~ update";
  } else if (change.action === "remove") {
    tag = change.drifted ? "- remove (prune stale record)" : "- remove";
  } else if (change.action === "conflict") {
    const kind = change.conflictKind ? CONFLICT_KIND_LABEL[change.conflictKind] : "conflict";
    tag = `! conflict (${kind})`;
  } else {
    tag = "= unchanged";
  }

  lines.push(`  ${tag} ${change.name}`);
  if (change.reason) {
    lines.push(`    ${change.reason}`);
  }
  for (const field of change.fields) {
    lines.push(formatFieldDiff(field, "    "));
  }
  return lines;
}

function formatHarnessSection(harness: HarnessSyncPlan): string[] {
  const lines: string[] = [];
  const headerName = harness.label && harness.label !== harness.id ? `${harness.label} (${harness.id})` : harness.id;
  const formatLabel = harness.format ? ` [${harness.format}]` : "";
  lines.push(`${headerName}${formatLabel}: ${HARNESS_STATUS_LABEL[harness.status]}`);

  if (harness.configPath) {
    lines.push(`  Config: ${harness.configPath} (${harness.configExists ? "exists" : "will be created"})`);
  }

  if (harness.status === "observe" || harness.status === "blocked" || harness.status === "unsupported" || harness.status === "error") {
    lines.push(`  ${harness.message}`);
    return lines;
  }

  const actionable = harness.changes.filter((change) => change.action !== "unchanged");
  const unchanged = harness.changes.filter((change) => change.action === "unchanged");

  for (const change of actionable) {
    lines.push(...formatChangeLine(change));
  }

  if (harness.documentChanges.length > 0) {
    lines.push("  Document changes:");
    for (const diff of harness.documentChanges) {
      lines.push(formatFieldDiff(diff, "    "));
    }
  }

  if (unchanged.length > 0) {
    const shown = unchanged.slice(0, 5).map((entry) => entry.name);
    const remainder = unchanged.length > 5 ? `, +${unchanged.length - 5} more` : "";
    lines.push(`  = ${unchanged.length} unchanged (${shown.join(", ")}${remainder})`);
  } else if (actionable.length === 0 && harness.documentChanges.length === 0) {
    lines.push("  No managed entries configured for this client.");
  }

  return lines;
}

export function formatSyncPlan(
  plan: SyncPlan,
  options?: { importIgnored?: boolean }
): string {
  const lines: string[] = [
    "Sync preview (dry run — no files will be modified)",
    `Gateway: ${plan.gatewayUrl} (config revision ${plan.revision})`,
    ""
  ];

  if (plan.harnesses.length === 0) {
    lines.push("No detected or targeted clients to sync.");
    lines.push("Run `mcpx sync <client> --dry-run` to preview a specific client.");
    if (options?.importIgnored) {
      lines.push("Note: --dry-run previews managed gateway changes only. Run `mcpx adopt --dry-run` to preview unmanaged imports.");
    }
    return `${lines.join("\n")}\n`;
  }

  for (const harness of plan.harnesses) {
    lines.push(...formatHarnessSection(harness));
    lines.push("");
  }

  const summaryParts = [
    `${plan.summary.create} create`,
    `${plan.summary.update} update`,
    `${plan.summary.remove} remove`,
    `${plan.summary.conflict} conflict`,
    `${plan.summary.unchanged} unchanged`
  ];
  if (plan.summary.documentChanges > 0) {
    summaryParts.push(`${plan.summary.documentChanges} document change(s)`);
  }
  lines.push(`Summary: ${plan.summary.clients} client(s) — ${summaryParts.join(", ")}`);

  if (plan.summary.clientsWithConflicts > 0) {
    lines.push(`Warning: ${plan.summary.clientsWithConflicts} client(s) have conflicts and will pause during sync until resolved.`);
  }

  if (options?.importIgnored) {
    lines.push("Note: --dry-run previews managed gateway changes only. Run `mcpx adopt --dry-run` to preview unmanaged imports.");
  }

  if (plan.summary.clientsWithChanges > 0 || plan.summary.clientsWithConflicts > 0) {
    // Reuse the user's quoting: project installation IDs may contain spaces or commas.
    const omitImport = options?.importIgnored ? " and `--import`" : "";
    lines.push(`Rerun the same sync without \`--dry-run\`${omitImport} to apply this preview.`);
  }

  return `${lines.join("\n")}\n`;
}

export function parseClientList(values: string[] | undefined): ClientId[] | undefined {
  if (!values || values.length === 0) {
    return undefined;
  }

  // A full installation ID takes precedence over the legacy comma-list syntax:
  // registered project paths can themselves contain commas or whitespace.
  const validClients = new Set(listHarnesses(loadConfig()).map(({ id }) => id));
  const normalized = values.flatMap((value) => {
    if (validClients.has(value)) return [value];
    const trimmed = value.trim();
    return validClients.has(trimmed) ? [trimmed] : value.split(",").map((client) => client.trim());
  });
  const unique = [...new Set(normalized)];
  for (const client of unique) {
    if (!client) {
      throw new Error("Empty sync target. Specify a client ID or omit all targets to sync the detected and selected clients.");
    }
    if (!validClients.has(client)) {
      throw new Error(`Unknown client: ${client}. Valid clients: ${[...validClients].join(", ")}`);
    }
  }

  return unique;
}

export function registerSync(program: Command, { cliPath }: CommandContext): void {
  program
    .command("sync [clients...]")
    .option("--client <id>", "Limit sync to client IDs (comma-separated or repeated; use a separate flag for IDs containing commas)", (value, prev: string[] = []) => [...prev, value], [])
    .option("--dry-run", "Preview synchronization without writing native configurations")
    .option("--import", "Also scan clients for unmanaged servers and adopt them into the mcpx catalog", false)
    .option("--json", "Output JSON")
    .description("Sync gateway configuration to supported clients (e.g. `mcpx sync claude`)")
    .action(async (clients: string[], options: { client: string[]; json?: boolean; import?: boolean; dryRun?: boolean }) => {
      const startedAt = Date.now();
      const targetClients = parseClientList([...(clients ?? []), ...(options.client ?? [])]);
      if (options.dryRun) {
        const plan = planSynchronization(targetClients);
        if (options.json) {
          process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
        } else {
          process.stdout.write(formatSyncPlan(plan, { importIgnored: Boolean(options.import) }));
        }
        return;
      }
      const secrets = new SecretsManager();
      await ensureDaemonIfEnabled(cliPath, secrets);
      // Under a control-service lease, imports go through the receipt-backed adoption flow.
      if (options.import && process.env.MCPX_CONTROL_CHILD === "1") {
        const plan = planAdoption(targetClients);
        if (plan.items.some(item => ["import", "reuse"].includes(item.action))) await applyAdoption(plan);
      }
      const summary = await synchronizeClients({ targetClients, importScan: options.import && process.env.MCPX_CONTROL_CHILD !== "1" }, secrets);
      printSyncSummary(summary, options.json ?? false);
      ensureExitCodeForSyncFailures(summary.hasErrors);
      if (!summary.hasErrors) markTelemetryMilestone("first_sync_succeeded");
      captureTelemetryEvent({
        name: "operation_completed",
        properties: {
          operation: "client_sync",
          outcome: summary.hasErrors ? "failure" : "success",
          errorCode: summary.hasErrors ? "sync_error" : undefined,
          durationBucket: durationBucket(Date.now() - startedAt)
        }
      });
    });
}
