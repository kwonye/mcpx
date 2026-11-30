import { useId, useState } from "react";
import { History } from "lucide-react";
import { Button, ConfirmDialog, List, ListRow, Section, StatusLabel, useToast } from "../../components/ui";
import type { Tone } from "../../components/ui/Badge";
import type { Operation } from "../../../shared/ipc-contract";
import { api } from "../../lib/api";
import { relativeTime } from "../../lib/format";
import { invalidate } from "../../lib/query";
import { MANAGEMENT_KEY } from "../../hooks/useManagement";
import { refreshStatus } from "../../hooks/useServers";
import { refreshAddons } from "../../hooks/useAddons";

const PHASE: Record<Operation["phase"], { label: string; tone: Tone }> = {
  prepared: { label: "Ready", tone: "neutral" },
  applying: { label: "In progress", tone: "accent" },
  complete: { label: "Done", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  "rolled-back": { label: "Undone", tone: "neutral" },
  "recovery-required": { label: "Needs recovery", tone: "warning" }
};

const VISIBLE = 8;

function canRollback(operation: Operation): boolean {
  return operation.undoable === true && (operation.phase === "complete" || operation.phase === "recovery-required");
}

/** The operations log: what mcpx changed in your apps, with undo for adoptions. */
export function ActivitySection({ operations }: { operations: Operation[] }) {
  const id = useId();
  const listId = `${id}-list`;
  const toast = useToast();
  const [showAll, setShowAll] = useState(false);
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const undoing = operations.find((operation) => operation.id === undoingId && canRollback(operation));
  if (undoingId !== null && !undoing) setUndoingId(null);
  const undoingTime = relativeTime(undoing?.startedAt);
  const sorted = [...operations].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  const collapsed = sorted.filter((operation, index) =>
    index < VISIBLE || operation.phase === "applying" || (operation.phase === "recovery-required" && canRollback(operation))
  );
  const shown = showAll ? sorted : collapsed;

  return (
    <Section
      title="Recent activity"
      description="Changes mcpx made to your apps. Moves can be undone."
      variant="plain"
      actions={sorted.length > collapsed.length ? (
        <Button size="sm" variant="ghost" aria-expanded={showAll} aria-controls={listId} onClick={() => setShowAll((value) => !value)}>
          {showAll ? "Show less" : `Show all ${sorted.length}`}
        </Button>
      ) : undefined}
    >
      {sorted.length === 0 ? (
        <p className="text-muted">Nothing yet.</p>
      ) : (
        <div id={listId}>
          <List label="Recent activity">
            {shown.map((operation) => {
              const phase = PHASE[operation.phase] ?? { label: operation.phase, tone: "neutral" as Tone };
              const labelId = `${id}-${operation.id}-label`;
              const timeId = `${id}-${operation.id}-time`;
              const relative = relativeTime(operation.startedAt);
              return (
                <ListRow
                  key={operation.id}
                  leading={<span className="row-icon"><History size={15} strokeWidth={1.75} /></span>}
                  title={<span id={labelId}>{operation.label}</span>}
                  subtitle={relative || operation.message ? (
                    <>
                      {relative && <time id={timeId} dateTime={operation.startedAt}>{relative}</time>}
                      {relative && operation.message && " · "}
                      {operation.message}
                    </>
                  ) : undefined}
                  meta={<StatusLabel tone={phase.tone} pulse={operation.phase === "applying"}>{phase.label}</StatusLabel>}
                  trailing={canRollback(operation) ? (
                    <Button size="sm" aria-describedby={relative ? `${labelId} ${timeId}` : labelId} onClick={() => setUndoingId(operation.id)}>
                      {operation.phase === "recovery-required" ? "Recover" : "Undo"}
                    </Button>
                  ) : undefined}
                >
                  {operation.phase === "applying" && <progress className="activity__progress" max={1} value={operation.progress} aria-label={`${operation.label} progress`} />}
                  {operation.details && operation.details.length > 0 && (
                    <ul className="row-note activity__details">{operation.details.map((detail, index) => <li key={index}>{detail}</li>)}</ul>
                  )}
                </ListRow>
              );
            })}
          </List>
        </div>
      )}
      <ConfirmDialog
        open={undoing !== undefined}
        title={undoing?.phase === "recovery-required" ? "Recover this change?" : "Undo this change?"}
        message={(
          <>
            {undoing && (
              <>
                <strong>{undoing.label}</strong>
                {undoingTime && <> · <time dateTime={undoing.startedAt}>{undoingTime}</time></>}
                <br />{" "}
              </>
            )}
            The app settings it changed are restored. Anything you edited since then is kept and reported as a conflict.
          </>
        )}
        confirmLabel={undoing?.phase === "recovery-required" ? "Recover" : "Undo"}
        onConfirm={async () => {
          if (!undoing) return;
          await api().management.rollback(undoing.id);
          await Promise.all([invalidate(MANAGEMENT_KEY), refreshStatus(), refreshAddons()]);
          toast.success("Change undone");
          setUndoingId((current) => current === undoing.id ? null : current);
        }}
        onCancel={() => setUndoingId(null)}
      />
    </Section>
  );
}
