import { CheckCircle2, FileDiff } from "lucide-react";
import { Badge, Button, Dialog, EmptyState, InlineAlert, StatusLabel } from "../../components/ui";
import type { Tone } from "../../components/ui/Badge";
import type { HarnessSyncPlan, SyncPlan, SyncPlanChange, SyncPlanFieldDiff } from "../../../shared/ipc-contract";
import { clientName } from "../../lib/domain";
import { plural, tildify } from "../../lib/format";
import { useMutation } from "../../lib/query";

const HARNESS_STATUS: Record<HarnessSyncPlan["status"], { label: string; tone: Tone }> = {
  "up-to-date": { label: "Up to date", tone: "success" },
  changes: { label: "Changes pending", tone: "accent" },
  conflict: { label: "Conflict", tone: "warning" },
  observe: { label: "Watching only", tone: "neutral" },
  blocked: { label: "Blocked", tone: "warning" },
  unsupported: { label: "Not supported", tone: "warning" },
  error: { label: "Couldn't read", tone: "danger" }
};

function changeBadge(change: SyncPlanChange): { label: string; tone: Tone } {
  if (change.action === "create") {
    return { label: change.drifted ? "Recreate missing" : "Create", tone: "success" };
  }
  if (change.action === "update") {
    return { label: "Update", tone: "accent" };
  }
  if (change.action === "remove") {
    return { label: change.drifted ? "Prune stale record" : "Remove", tone: "neutral" };
  }
  if (change.action === "conflict") {
    if (change.conflictKind === "local-edit") return { label: "Conflict · Local edit", tone: "warning" };
    if (change.conflictKind === "local-edit-remove") return { label: "Conflict · Local edit vs removal", tone: "warning" };
    return { label: "Conflict · Unmanaged entry", tone: "warning" };
  }
  return { label: "Unchanged", tone: "neutral" };
}

function formatDiffValue(value: unknown): string {
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function formatDiffText(diff: SyncPlanFieldDiff): string {
  const originSuffix = diff.redacted ? " (origin only)" : "";
  if (diff.kind === "added") {
    return diff.after !== undefined
      ? `${formatDiffValue(diff.after)}${originSuffix}`
      : "added (value omitted)";
  }
  if (diff.kind === "removed") {
    return diff.before !== undefined
      ? `${formatDiffValue(diff.before)}${originSuffix}`
      : "removed (value omitted)";
  }
  if (diff.before !== undefined && diff.after !== undefined) {
    return `${formatDiffValue(diff.before)} -> ${formatDiffValue(diff.after)}${originSuffix}`;
  }
  if (diff.before !== undefined) {
    return `${formatDiffValue(diff.before)} -> (value omitted)`;
  }
  if (diff.after !== undefined) {
    return `(value omitted) -> ${formatDiffValue(diff.after)}`;
  }
  return "value changed (omitted)";
}

function DiffList({ diffs }: { diffs: SyncPlanFieldDiff[] }) {
  if (diffs.length === 0) return null;
  return (
    <ul className="sync-preview__diffs">
      {diffs.map((diff) => (
        <li key={`${diff.kind}:${diff.path}`} className={`sync-preview__diff sync-preview__diff--${diff.kind}`}>
          <span className="sync-preview__diff-op" aria-hidden="true">
            {diff.kind === "added" ? "+" : diff.kind === "removed" ? "-" : "~"}
          </span>
          <span className="sync-preview__diff-path">{diff.path}:</span>{" "}
          <span className="sync-preview__diff-value">{formatDiffText(diff)}</span>
        </li>
      ))}
    </ul>
  );
}

function HarnessSection({ harness }: { harness: HarnessSyncPlan }) {
  const statusMeta = HARNESS_STATUS[harness.status];
  const actionable = harness.changes.filter((change) => change.action !== "unchanged");
  const unchanged = harness.changes.filter((change) => change.action === "unchanged");
  const displayName = harness.label || clientName(harness.harness);

  return (
    <section className="sync-preview__harness" aria-label={displayName}>
      <header className="sync-preview__harness-header">
        <div className="sync-preview__harness-title">
          <strong>{displayName}</strong>
          {harness.scope === "project" && <Badge>Project</Badge>}
          {harness.format && <Badge>{harness.format.toUpperCase()}</Badge>}
        </div>
        <StatusLabel tone={statusMeta.tone}>{statusMeta.label}</StatusLabel>
      </header>

      {harness.configPath && (
        <p className="sync-preview__path">
          <span className="mono-subtle">{tildify(harness.configPath)}</span>
          {" · "}
          {harness.configExists ? "existing file" : "new file"}
        </p>
      )}

      {(harness.status === "observe" || harness.status === "blocked" || harness.status === "unsupported" || harness.status === "error") && (
        <InlineAlert tone={harness.status === "error" ? "danger" : harness.status === "observe" ? "info" : "warning"}>
          {harness.message}
        </InlineAlert>
      )}

      {actionable.length > 0 && (
        <div className="sync-preview__changes">
          {actionable.map((change) => {
            const badge = changeBadge(change);
            return (
              <div key={change.name} className="sync-preview__change">
                <div className="sync-preview__change-header">
                  <span className="sync-preview__entry-name">{change.name}</span>
                  <Badge tone={badge.tone}>{badge.label}</Badge>
                </div>
                {change.reason && <p className="sync-preview__reason">{change.reason}</p>}
                <DiffList diffs={change.fields} />
              </div>
            );
          })}
        </div>
      )}

      {harness.documentChanges.length > 0 && (
        <div className="sync-preview__change">
          <div className="sync-preview__change-header">
            <span className="sync-preview__entry-name">Document settings</span>
            <Badge tone="accent">Update</Badge>
          </div>
          <DiffList diffs={harness.documentChanges} />
        </div>
      )}

      {unchanged.length > 0 && (
        <details className="sync-preview__unchanged">
          <summary>{plural(unchanged.length, "unchanged entry", "unchanged entries")}</summary>
          <ul>
            {unchanged.map((entry) => (
              <li key={entry.name} className="mono-subtle">{entry.name}</li>
            ))}
          </ul>
        </details>
      )}

      {harness.status === "up-to-date" && unchanged.length === 0 && (
        <p className="sync-preview__reason">No managed entries configured for this client.</p>
      )}
    </section>
  );
}

/**
 * Read-only preview of configuration drift and proposed client file changes
 * before running synchronization. Credentials stay redacted.
 */
export function SyncPreviewDialog({
  plan,
  targets,
  onApply,
  onClose
}: {
  plan: SyncPlan;
  targets?: string[];
  onApply: (targets?: string[]) => Promise<void>;
  onClose: () => void;
}) {
  const apply = useMutation(async () => {
    await onApply(targets);
    onClose();
  });

  const empty = plan.harnesses.length === 0;
  const allUpToDate = !empty && plan.harnesses.every((harness) => harness.status === "up-to-date");
  const hasApplicableChanges = plan.harnesses.some((harness) => harness.status === "changes");

  const title = plan.harnesses.length === 1
    ? `Preview changes for ${plan.harnesses[0].label || clientName(plan.harnesses[0].harness)}`
    : "Preview client changes";

  const footerNote = hasApplicableChanges
    ? [
      `${plural(plan.summary.clientsWithChanges, "client")} ready to update`,
      plan.summary.clientsWithConflicts > 0 ? `${plural(plan.summary.clientsWithConflicts, "client")} paused on conflict` : null
    ].filter(Boolean).join(" · ")
    : plan.summary.clientsWithConflicts > 0
      ? "Resolve conflicts locally before syncing"
      : "No writes needed";

  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      description="Review proposed changes and configuration drift before mcpx writes any client files. Sensitive values are omitted."
      size="lg"
      dismissible={!apply.pending}
      footer={hasApplicableChanges ? (
        <>
          <span className="sync-preview__footer-note">{footerNote}</span>
          <Button variant="ghost" onClick={onClose} disabled={apply.pending}>Cancel</Button>
          <Button variant="primary" loading={apply.pending} onClick={() => void apply.run()}>Apply changes</Button>
        </>
      ) : (
        <>
          {!empty && <span className="sync-preview__footer-note">{footerNote}</span>}
          <Button variant="primary" onClick={onClose}>Done</Button>
        </>
      )}
    >
      <div className="form-stack">
        {empty ? (
          <EmptyState
            size="sm"
            icon={FileDiff}
            title="No clients to preview"
            description="No detected or targeted apps are configured for synchronization."
          />
        ) : allUpToDate ? (
          <EmptyState
            size="sm"
            icon={CheckCircle2}
            title="All previewed clients are up to date"
            description="No configuration drift or pending changes found."
          />
        ) : (
          <>
            <div className="sync-preview__summary">
              {plan.summary.create > 0 && <Badge tone="success">{plan.summary.create} create</Badge>}
              {plan.summary.update > 0 && <Badge tone="accent">{plan.summary.update} update</Badge>}
              {plan.summary.remove > 0 && <Badge tone="neutral">{plan.summary.remove} remove</Badge>}
              {plan.summary.conflict > 0 && <Badge tone="warning">{plural(plan.summary.conflict, "conflict")}</Badge>}
              {plan.summary.documentChanges > 0 && (
                <Badge tone="accent">{plural(plan.summary.documentChanges, "document change")}</Badge>
              )}
              {plan.summary.unchanged > 0 && <Badge tone="neutral">{plan.summary.unchanged} unchanged</Badge>}
            </div>

            {plan.summary.clientsWithConflicts > 0 && (
              <InlineAlert tone="warning" title={`${plural(plan.summary.clientsWithConflicts, "client")} will pause on conflict`}>
                Sync will skip conflicting entries rather than overwriting local edits or unmanaged entries.
              </InlineAlert>
            )}

            <div className="sync-preview__harnesses">
              {plan.harnesses.map((harness) => (
                <HarnessSection key={harness.id} harness={harness} />
              ))}
            </div>
          </>
        )}

        {apply.error && <InlineAlert tone="danger" title="Couldn't apply changes">{apply.error}</InlineAlert>}
      </div>
    </Dialog>
  );
}
