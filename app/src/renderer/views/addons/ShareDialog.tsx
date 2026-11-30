import { useLayoutEffect, useRef, useState } from "react";
import { FolderDown, FolderUp } from "lucide-react";
import { Button, Dialog, InlineAlert, Input } from "../../components/ui";
import { api } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { plural } from "../../lib/format";
import { useMutation } from "../../lib/query";
import { refreshAddons } from "../../hooks/useAddons";
import { refreshStatus } from "../../hooks/useServers";
import type { ShareImportResult } from "../../../shared/ipc-contract";

type Mode = "choose" | "review" | "done";

function describe(result: { importedSkills: string[]; importedPlugins: string[]; importedServers: string[] }): string {
  const parts = [
    result.importedServers.length > 0 && plural(result.importedServers.length, "server"),
    result.importedPlugins.length > 0 && plural(result.importedPlugins.length, "plugin"),
    result.importedSkills.length > 0 && plural(result.importedSkills.length, "skill")
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "nothing";
}

/**
 * Export writes your servers, plugins and skills to a folder you can commit
 * or send; import reads one back (verified against its lockfile), asking for
 * any values the environment needs, such as API keys.
 */
export function ShareDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <ShareSession onClose={onClose} /> : null;
}

function ShareSession({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<Mode>("choose");
  const [review, setReview] = useState<{ directory: string; preview: ShareImportResult } | null>(null);
  const [inputs, setInputs] = useState(() => new Map<string, string>());
  const [summary, setSummary] = useState<string | null>(null);
  const [inputErrors, setInputErrors] = useState<string[]>([]);
  const importChoiceRef = useRef<HTMLButtonElement>(null);
  const reviewTitleRef = useRef<HTMLHeadingElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const lastFocused = useRef<EventTarget | null>(null);
  const focusOrigin = useRef<HTMLButtonElement | null>(null);

  useLayoutEffect(() => {
    lastFocused.current = document.activeElement;
    const trackFocus = (event: FocusEvent) => { lastFocused.current = event.target; };
    document.addEventListener("focusin", trackFocus, true);
    return () => document.removeEventListener("focusin", trackFocus, true);
  }, []);

  useLayoutEffect(() => {
    const origin = focusOrigin.current;
    focusOrigin.current = null;
    if (!origin || lastFocused.current !== origin || !document.hasFocus()) return;
    // Disabling or removing the initiating button can leave focus on the body.
    if (document.activeElement !== origin && document.activeElement !== document.body) return;
    const target = { choose: importChoiceRef, review: reviewTitleRef, done: doneRef }[mode].current;
    if (target?.isConnected) target.focus();
  }, [mode]);

  const clearReview = () => {
    setReview(null);
    setInputs(new Map());
    setInputErrors([]);
  };

  const exportEnv = useMutation(async () => {
    const target = await api().app.selectDirectory();
    if (!target) return;
    const result = await api().share.export(target);
    const env = result.environment;
    setSummary(`Exported ${describe({
      importedServers: Object.keys(env.servers ?? {}),
      importedPlugins: env.plugins.map((entry) => entry.id),
      importedSkills: env.skills.map((entry) => entry.id)
    })} to ${target}.`);
    setMode("done");
  });

  const chooseImport = useMutation(async (button: HTMLButtonElement) => {
    const source = await api().app.selectDirectory();
    if (!source) return;
    const result = await api().share.import(source, { locked: true, dryRun: true });
    setReview({ directory: source, preview: result });
    focusOrigin.current = button;
    setMode("review");
  });

  const runImport = useMutation(async (button: HTMLButtonElement) => {
    if (!review) return;
    const requestedInputs = review.preview.missingInputs.map((name) => [name, inputs.get(name) ?? ""] as const);
    const missing = requestedInputs.filter(([, value]) => !value.trim()).map(([name]) => name);
    setInputErrors(missing);
    if (missing.length > 0) return;
    const result = await api().share.import(review.directory, { locked: true, inputs: Object.fromEntries(requestedInputs) });
    await Promise.all([refreshAddons(), refreshStatus()]);
    clearReview();
    setSummary(`Imported ${describe(result)}.`);
    focusOrigin.current = button;
    setMode("done");
  });

  const busy = exportEnv.pending || chooseImport.pending || runImport.pending;
  const error = exportEnv.error ?? chooseImport.error ?? runImport.error;
  const preview = review?.preview;

  return (
    <Dialog
      open
      onClose={onClose}
      title={mode === "review" ? "Review import" : mode === "done" ? "Done" : "Import or export your environment"}
      titleRef={mode === "review" ? reviewTitleRef : undefined}
      description={mode === "choose" ? "Move your servers, plugins and skills between computers, or share them with your team. Secret values are never exported." : undefined}
      size="md"
      dismissible={!busy}
      footer={
        mode === "review" ? (
          <>
            <Button variant="ghost" onClick={(event) => {
              clearReview();
              runImport.reset();
              focusOrigin.current = event.currentTarget;
              setMode("choose");
            }} disabled={busy}>Back</Button>
            <Button variant="primary" loading={runImport.pending} onClick={(event) => void runImport.run(event.currentTarget)}>Import</Button>
          </>
        ) : mode === "done" ? (
          <Button ref={doneRef} variant="primary" onClick={onClose} data-autofocus>Done</Button>
        ) : undefined
      }
    >
      {mode === "choose" && (
        <div className="share-choices">
          <button type="button" className="share-choice" onClick={() => {
            chooseImport.reset();
            void exportEnv.run();
          }} disabled={busy}>
            <FolderUp size={18} strokeWidth={1.75} aria-hidden />
            <span className="share-choice__title">{exportEnv.pending ? "Exporting…" : "Export to a folder"}</span>
            <span className="share-choice__copy">Writes an environment file and a lockfile.</span>
          </button>
          <button ref={importChoiceRef} type="button" className="share-choice" onClick={(event) => {
            exportEnv.reset();
            void chooseImport.run(event.currentTarget);
          }} disabled={busy}>
            <FolderDown size={18} strokeWidth={1.75} aria-hidden />
            <span className="share-choice__title">{chooseImport.pending ? "Reading…" : "Import from a folder"}</span>
            <span className="share-choice__copy">Shows what will be added before anything changes.</span>
          </button>
        </div>
      )}

      {mode === "review" && review && preview && (
        <div className="form-stack">
          <p>This will add {describe(preview)} from <span className="mono">{review.directory}</span>.</p>
          {([
            ["Servers", preview.importedServers],
            ["Plugins", preview.importedPlugins],
            ["Skills", preview.importedSkills]
          ] as const).map(([kind, ids]) => ids.length > 0 && (
            <div key={kind}>
              <strong>{kind}</strong>
              <ul role="list" aria-label={kind}>
                {ids.map((id, index) => <li key={index} className="mono">{id}</li>)}
              </ul>
            </div>
          ))}
          {preview.missingInputs.length > 0 && (
            <>
              <p className="text-muted">The environment needs these values. They're stored as secrets on this computer.</p>
              {preview.missingInputs.map((name) => (
                <Input
                  key={name}
                  label={name}
                  type="password"
                  mono
                  value={inputs.get(name) ?? ""}
                  error={inputErrors.includes(name) ? "Required" : undefined}
                  onChange={(event) => {
                    const value = event.target.value;
                    setInputs((current) => new Map(current).set(name, value));
                  }}
                />
              ))}
            </>
          )}
        </div>
      )}

      {mode === "done" && summary && <InlineAlert tone="success">{summary}</InlineAlert>}
      {error && <InlineAlert tone="danger" className="share-error">{errorMessage(error)}</InlineAlert>}
    </Dialog>
  );
}
