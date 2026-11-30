import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUpCircle, Copy, Download, History, NotebookPen, Pin, PinOff, Plus, Trash2 } from "lucide-react";
import type { Skill } from "@mcpx/core";
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, InlineAlert, Input, List, ListRow, Menu, SkeletonList, Textarea, useToast } from "../../components/ui";
import { api } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { useMutation, type MutationResult } from "../../lib/query";
import { refreshAddons, useSkills } from "../../hooks/useAddons";

// Agent Skills naming: lowercase words joined by single hyphens, at most 64 characters.
const SKILL_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function normalizeSkillName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-");
}

export function validateSkillName(name: string, existing: string[]): string | null {
  const id = normalizeSkillName(name);
  if (!id) return "Give the skill a name.";
  if (id.length > 64) return "Keep the name to 64 characters or fewer.";
  if (!SKILL_ID.test(id)) return "Use lowercase letters and numbers, with single hyphens between words.";
  if (existing.includes(id)) return `A skill named "${id}" already exists.`;
  return null;
}

function template(id: string): string {
  return `---\nname: ${id}\ndescription: When to use ${id}.\n---\n\nWrite the instructions your AI apps should follow here.\n`;
}

interface SkillDraft {
  id: string;
  base: string;
  text: string;
  submitted?: string;
}

type SkillAction = "customize" | "update" | "rollback" | "pin" | "unpin";

export function SkillsTab({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const skills = useSkills();
  const toast = useToast();
  const list = skills.data ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<SkillDraft | null>(null);
  const [pendingSelect, setPendingSelect] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [deleting, setDeleting] = useState<Skill | null>(null);
  const [skillErrors, setSkillErrors] = useState(() => new Map<string, string>());

  const selected = list.find((skill) => skill.id === selectedId) ?? (draft ? undefined : list[0]);
  const editorId = draft?.id ?? selected?.id;
  const editable = Boolean(selected && !selected.readOnly);
  const dirty = draft !== null;
  const storedChanged = draft && selected && selected.content !== draft.base && selected.content !== draft.text;
  const skillError = editorId && skillErrors.get(editorId);
  const activeEditor = useRef({ id: editorId, dirty });

  if (selected && selected.id !== selectedId) setSelectedId(selected.id);
  if (draft && selected) {
    // Acknowledge the submitted text without clearing edits made during the save.
    if (draft.submitted === selected.content) {
      setDraft(draft.text === selected.content ? null : { id: draft.id, base: selected.content, text: draft.text });
    } else if (draft.submitted === undefined && draft.text === selected.content) {
      setDraft(null);
    }
  }

  useLayoutEffect(() => {
    activeEditor.current = { id: editorId, dirty };
  }, [editorId, dirty]);

  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const save = useMutation(async (draft: SkillDraft) => {
    const { id, text } = draft;
    setDraft({ ...draft, submitted: text });
    try {
      await api().skills.save(id, text);
    } catch (error) {
      setDraft((current) => current?.id === id && current.submitted === text ? { ...current, submitted: undefined } : current);
      throw error;
    }
    await refreshAddons();
    toast.success(`Saved ${id}`);
  });

  const action = useMutation(async (id: string, kind: SkillAction) => {
    if (kind === "customize") {
      const startingEditor = activeEditor.current;
      const copy = await api().skills.customize(id);
      await refreshAddons();
      // Follow the copy only if the original editor kept the selection.
      if (activeEditor.current === startingEditor) select(copy.id);
      toast.success(`${copy.id} is now editable`);
      return;
    }
    if (kind === "update") { await api().skills.update(id); toast.success(`Updated ${id}`); }
    if (kind === "rollback") { await api().skills.rollback(id); toast.success(`Rolled back ${id}`); }
    if (kind === "pin") { await api().skills.pin(id); toast.success(`Pinned ${id}`, "It won't update until you unpin it."); }
    if (kind === "unpin") { await api().skills.unpin(id); toast.success(`Unpinned ${id}`); }
    await refreshAddons();
  });

  function clearSkillError(id: string) {
    setSkillErrors((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }

  async function showSkillError(id: string, request: Promise<MutationResult<unknown>>) {
    clearSkillError(id);
    const result = await request;
    if (!result.ok) setSkillErrors((current) => new Map(current).set(id, result.error));
  }

  function runSave() {
    if (editable && draft && !save.pending) void showSkillError(draft.id, save.run(draft));
  }

  function runAction(kind: SkillAction) {
    if (selected) void showSkillError(selected.id, action.run(selected.id, kind));
  }

  function openSkill(id: string | null) {
    setDraft(null);
    setSelectedId(id);
  }

  function select(id: string) {
    const editor = activeEditor.current;
    if (id === editor.id) return;
    if (editor.dirty) {
      setPendingSelect(id);
      return;
    }
    openSkill(id);
  }

  if (skills.error && !skills.data) return (
    <InlineAlert tone="danger" title="Couldn't load skills" action={<Button size="sm" loading={skills.fetching} onClick={() => void skills.refetch()}>Retry</Button>}>
      {errorMessage(skills.error)}
    </InlineAlert>
  );
  if (skills.loading) return <SkeletonList rows={3} label="Loading skills" />;

  return (
    <div className="view-stack">
      <div className="toolbar toolbar--end">
        <p className="text-muted toolbar__text">Skills are instructions your AI apps load when a task matches. They're shared with every app mcpx manages.</p>
        <Button icon={Download} onClick={() => setInstalling(true)}>Install…</Button>
        <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>New skill</Button>
      </div>

      {!editorId ? (
        <EmptyState icon={NotebookPen} title="No skills yet" description="Write your own, or install skills from a GitHub repo." actions={<Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>New skill</Button>} />
      ) : (
        <div className="skills">
          <List label="Skills" className="skills__list">
            {list.map((skill) => (
              <ListRow
                key={skill.id}
                selected={skill.id === selected?.id}
                onOpen={() => select(skill.id)}
                openLabel={skill.id}
                title={<span className="mono">{skill.id}</span>}
                subtitle={skill.readOnly ? "Installed · read-only" : "Yours"}
              />
            ))}
          </List>

          {editorId && (
            <section className="skills__editor" aria-label={`Edit ${editorId}`}>
              <div className="skills__editor-head">
                <h3 className="mono">{editorId}</h3>
                {dirty ? <Badge tone="accent">Unsaved</Badge> : selected?.readOnly ? <Badge>Read-only</Badge> : null}
                <div className="skills__editor-actions">
                  {editable && <Button variant="primary" size="sm" loading={save.pending} disabled={!dirty} onClick={runSave}>Save</Button>}
                  <Menu
                    label={`More actions for ${editorId}`}
                    size="sm"
                    items={[
                      selected?.readOnly && { label: "Make an editable copy", icon: Copy, onSelect: () => runAction("customize") },
                      selected?.readOnly && { label: "Check for update", icon: ArrowUpCircle, onSelect: () => runAction("update") },
                      selected?.readOnly && { label: "Roll back", icon: History, onSelect: () => runAction("rollback") },
                      selected?.readOnly && { label: "Pin this version", icon: Pin, onSelect: () => runAction("pin") },
                      selected?.readOnly && { label: "Unpin", icon: PinOff, onSelect: () => runAction("unpin") },
                      dirty && { label: "Discard changes", onSelect: () => setDraft(null) },
                      selected && { label: "Delete", icon: Trash2, danger: true, separated: true, onSelect: () => setDeleting(selected) }
                    ]}
                  />
                </div>
              </div>
              {selected?.readOnly && (
                <InlineAlert action={<Button size="sm" icon={Copy} loading={action.pending} onClick={() => runAction("customize")}>Make editable copy</Button>}>
                  Installed from a source, so it updates with that source and can't be edited here.
                </InlineAlert>
              )}
              {!selected && <InlineAlert tone="warning" title="Skill removed">You can still copy your unsaved draft.</InlineAlert>}
              {storedChanged && (
                <InlineAlert tone="warning" title="Stored version changed">
                  <details>
                    <summary>View stored version</summary>
                    <Textarea label={`Stored contents of ${editorId}`} hideLabel mono readOnly value={selected.content} />
                  </details>
                  {editable && <p>Saving replaces the stored version with your draft.</p>}
                </InlineAlert>
              )}
              {skillError && <InlineAlert tone="danger" onDismiss={() => clearSkillError(editorId)}>{skillError}</InlineAlert>}
              <Textarea
                label={`Contents of ${editorId}`}
                hideLabel
                className="skills__textarea"
                mono
                value={draft?.text ?? selected?.content ?? ""}
                readOnly={!editable}
                onChange={(event) => {
                  if (!selected || selected.readOnly) return;
                  const text = event.target.value;
                  setDraft({ id: selected.id, base: draft?.base ?? selected.content, text, submitted: draft?.submitted });
                }}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "s") {
                    event.preventDefault();
                    runSave();
                  }
                }}
              />
              {editable && <p className="text-muted skills__hint">Keep the name and description lines at the top. Press {navigator.platform.includes("Mac") ? "⌘S" : "Ctrl+S"} to save.</p>}
            </section>
          )}
        </div>
      )}

      <NewSkillDialog open={creating} existing={list.map((skill) => skill.id)} onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); select(id); }} />
      <InstallSkillDialog open={installing} onClose={() => setInstalling(false)} onInstalled={(id) => { setInstalling(false); select(id); }} />
      <ConfirmDialog
        open={pendingSelect !== null}
        title="Discard unsaved changes?"
        message="Your edits to this skill haven't been saved."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        destructive
        onConfirm={() => {
          openSkill(pendingSelect);
          setPendingSelect(null);
        }}
        onCancel={() => setPendingSelect(null)}
      />
      <ConfirmDialog
        open={deleting !== null}
        title={`Delete ${deleting?.id ?? "skill"}?`}
        message="It's removed from every app. This can't be undone."
        confirmLabel="Delete"
        destructive
        onConfirm={async () => {
          if (!deleting) return;
          await api().skills.delete(deleting.id);
          toast.success(`Deleted ${deleting.id}`);
          setDeleting(null);
          setDraft((current) => current?.id === deleting.id ? null : current);
          setSelectedId((current) => current === deleting.id ? null : current);
          await refreshAddons();
        }}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

function NewSkillDialog({ open, existing, onClose, onCreated }: { open: boolean; existing: string[]; onClose: () => void; onCreated: (id: string) => void }) {
  const toast = useToast();
  const formId = useId();
  const submitting = useRef(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useMutation(async (id: string) => {
    await api().skills.save(id, template(id));
    await refreshAddons();
    toast.success(`Created ${id}`);
    onCreated(id);
  });

  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
      create.reset();
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const problem = validateSkillName(name, existing);
    setError(problem);
    if (problem) return;
    submitting.current = true;
    try {
      await create.run(normalizeSkillName(name));
    } finally {
      submitting.current = false;
    }
  }

  function close() {
    if (!submitting.current) onClose();
  }

  const id = normalizeSkillName(name);
  return (
    <Dialog
      open={open}
      onClose={close}
      title="New skill"
      size="sm"
      dismissible={!create.pending}
      footer={<><Button variant="ghost" disabled={create.pending} onClick={close}>Cancel</Button><Button variant="primary" type="submit" form={formId} loading={create.pending}>Create</Button></>}
    >
      <form id={formId} className="form-stack" onSubmit={submit}>
        <Input
          label="Name"
          value={name}
          readOnly={create.pending}
          onChange={(event) => { setName(event.target.value); setError(null); }}
          placeholder="release-notes"
          error={error ?? create.error}
          hint={id && id !== name ? <>Will be saved as <code>{id}</code></> : "Lowercase, no spaces. Apps see this name."}
          mono
        />
      </form>
    </Dialog>
  );
}

function InstallSkillDialog({ open, onClose, onInstalled }: { open: boolean; onClose: () => void; onInstalled: (id: string) => void }) {
  const toast = useToast();
  const formId = useId();
  const submitting = useRef(false);
  const [source, setSource] = useState("");
  const [skillName, setSkillName] = useState("");
  const install = useMutation(async () => {
    const skill = await api().skills.install(source.trim(), skillName.trim() || undefined);
    await refreshAddons();
    toast.success(`Installed ${skill.id}`);
    onInstalled(skill.id);
  });

  useEffect(() => {
    if (open) {
      setSource("");
      setSkillName("");
      install.reset();
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !source.trim()) return;
    submitting.current = true;
    try {
      await install.run();
    } finally {
      submitting.current = false;
    }
  }

  function close() {
    if (!submitting.current) onClose();
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Install a skill"
      description="From a GitHub repo, git URL or folder that contains a SKILL.md."
      size="sm"
      dismissible={!install.pending}
      footer={<><Button variant="ghost" disabled={install.pending} onClick={close}>Cancel</Button><Button variant="primary" type="submit" form={formId} loading={install.pending} disabled={!source.trim()}>Install</Button></>}
    >
      <form id={formId} className="form-stack" onSubmit={submit}>
        <Input label="Source" value={source} readOnly={install.pending} onChange={(event) => setSource(event.target.value)} placeholder="owner/repo" mono />
        <Input label="Skill" value={skillName} readOnly={install.pending} onChange={(event) => setSkillName(event.target.value)} placeholder="Optional, if the source has several" mono />
        {install.error && <InlineAlert tone="danger" title="Couldn't install">{install.error}</InlineAlert>}
      </form>
    </Dialog>
  );
}
