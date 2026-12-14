import { useEffect, useMemo, useRef, useState } from "react";
import { AppWindow, FileDiff, RefreshCw, RotateCw, ScanSearch } from "lucide-react";
import type { StatusReport } from "@mcpx/core";
import { Badge, Button, InlineAlert, List, ListRow, Menu, Section, SkeletonList, StatusLabel, useToast, type MenuItem } from "../../components/ui";
import type { AdoptionPlan, HarnessInstallation, SyncMode, SyncPlan } from "../../../shared/ipc-contract";
import { api } from "../../lib/api";
import { CLIENT_NAMES, clientName, deriveClientState, installationName, type ClientState } from "../../lib/domain";
import { errorMessage } from "../../lib/errors";
import { plural, relativeTime, tildify } from "../../lib/format";
import { invalidate, useMutation } from "../../lib/query";
import { PageBody, PageHeader } from "../../shell/PageHeader";
import { useNavigation } from "../../shell/navigation";
import { refreshStatus, useStatus } from "../../hooks/useServers";
import { MANAGEMENT_KEY, useManagementSnapshot } from "../../hooks/useManagement";
import { AdoptionDialog } from "./AdoptionDialog";
import { ActivitySection } from "./ActivitySection";
import { SyncPreviewDialog } from "./SyncPreviewDialog";
import "./ClientsView.css";

export interface ClientEntry {
  id: string;
  name: string;
  state: ClientState;
  detected: boolean;
  scope?: "global" | "project";
  projectPath?: string;
  mode?: SyncMode;
  lastSyncAt?: string;
  lastSyncFailed?: boolean;
  configPath?: string;
  serverCount?: number;
  harnessId?: string;
}

type ClientConfig = { status?: string; message?: string; lastSyncAt?: string; configPath?: string } | undefined;

function serverCounts(report?: StatusReport) {
  const counts = new Map<string, number>();
  for (const server of report?.servers ?? []) {
    for (const { managed, clientId } of server.clients) {
      if (managed) counts.set(clientId, (counts.get(clientId) ?? 0) + 1);
    }
  }
  return counts;
}

/** Preferred source: harness installations from the management service. */
export function entriesFromHarnesses(harnesses: HarnessInstallation[], report?: StatusReport): ClientEntry[] {
  const counts = serverCounts(report);
  return harnesses.map((harness) => {
    const sync = harness.sync as ClientConfig;
    const watching = harness.detected && harness.mode === "observe";
    let state = harness.detected ? deriveClientState(sync) : deriveClientState({ status: "SKIPPED" });
    // Watch-only wins over any retained sync record: that record predates the mode change.
    if (watching) {
      state = { label: "Watching only", tone: "neutral", managed: false, detail: "mcpx doesn't change this app's settings." };
    }
    return {
      id: harness.id,
      harnessId: harness.id,
      name: harness.label || clientName(harness.harness),
      state,
      detected: harness.detected,
      scope: harness.scope,
      projectPath: harness.projectPath,
      mode: harness.mode,
      // The last attempt may have failed; only claim a past sync in watch-only mode if it succeeded.
      lastSyncAt: watching && sync?.status !== "SYNCED" ? undefined : sync?.lastSyncAt,
      lastSyncFailed: sync?.status === "ERROR",
      configPath: harness.configPath ?? undefined,
      // Status report client ids are installation ids (`installationAdapters`), not harness ids.
      serverCount: report ? counts.get(harness.id) ?? 0 : undefined
    };
  });
}

/** Fallback when the management service is unreachable: the status report's client list. */
export function entriesFromStatus(report: StatusReport): ClientEntry[] {
  const counts = serverCounts(report);
  const ids = new Set([...Object.keys(report.clients), ...counts.keys()]);
  const projects = Object.values(report.projects ?? {});
  return [...ids].map((id) => {
    const config = (report.clients as Record<string, ClientConfig>)[id];
    return {
      id,
      name: installationName(id, projects),
      state: deriveClientState(config),
      detected: config?.status !== "SKIPPED",
      lastSyncAt: config?.lastSyncAt,
      lastSyncFailed: config?.status === "ERROR",
      configPath: config?.configPath,
      serverCount: counts.get(id) ?? 0
    };
  });
}

export const MODE_LABEL: Record<SyncMode, string> = {
  automatic: "Manage automatically",
  selected: "Manage what I pick",
  observe: "Watch only"
};

export function ClientsView() {
  const status = useStatus();
  const snapshot = useManagementSnapshot();
  const toast = useToast();
  const [plan, setPlan] = useState<AdoptionPlan | null>(null);
  const adoptionReviewActive = useRef(false);
  const [syncPreview, setSyncPreview] = useState<{ plan: SyncPlan; targets?: string[] } | null>(null);
  const syncPreviewActive = useRef(false);
  const [failures, setFailures] = useState<Array<{ clientId: string; message?: string }>>([]);

  const entries = useMemo(() => {
    if (snapshot.data) return entriesFromHarnesses(snapshot.data.harnesses, status.data);
    return status.data ? entriesFromStatus(status.data) : [];
  }, [snapshot.data, status.data]);
  const installed = entries.filter((entry) => entry.detected).sort((a, b) => a.name.localeCompare(b.name));
  const missing = entries.filter((entry) => !entry.detected).sort((a, b) => a.name.localeCompare(b.name));

  async function executeSync(targets?: string[]) {
    setFailures([]);
    const summary = targets?.length ? await api().status.syncAll(targets) : await api().status.syncAll();
    await Promise.all([refreshStatus(), invalidate(MANAGEMENT_KEY)]);
    const failed = summary.results.filter((result) => result.status === "ERROR");
    setFailures(failed);
    const synced = summary.results.filter((result) => result.status === "SYNCED").length;
    const unsupported = summary.results.filter((result) => result.status === "UNSUPPORTED_HTTP");
    if (unsupported.length > 0) {
      const names = new Set(unsupported.map(({ clientId }) => {
        const [harness] = clientId.split("@", 1);
        return Object.hasOwn(CLIENT_NAMES, harness) ? CLIENT_NAMES[harness] : "Unrecognized app";
      }));
      const compatibility = `No support for URL-based servers: ${[...names].join(", ")}.`;
      if (synced > 0) {
        toast.info("Some apps couldn't be updated", `${plural(synced, "app")} up to date. ${compatibility} Restart open apps to pick up changes.`);
      } else {
        toast.info("No apps updated", compatibility);
      }
    } else if (failed.length === 0) {
      toast.success("Sync complete", synced > 0 ? `${plural(synced, "app")} up to date. Restart open apps to pick up changes.` : undefined);
    }
  }

  const sync = useMutation(() => executeSync());
  const preview = useMutation((targets?: string[]) => api().status.planSync(targets));

  async function openSyncPreview(targets?: string[]) {
    if (syncPreviewActive.current) return;
    syncPreviewActive.current = true;
    const result = await preview.run(targets);
    if (result.ok) setSyncPreview({ plan: result.value, targets });
    else syncPreviewActive.current = false;
  }

  function closeSyncPreview() {
    syncPreviewActive.current = false;
    setSyncPreview(null);
  }

  const scan = useMutation((harnesses?: string[]) => api().management.planAdoption(harnesses));
  async function reviewAdoption(harnesses?: string[]) {
    // Hold the request through the review so another entry point cannot replace its plan.
    if (adoptionReviewActive.current) return;
    adoptionReviewActive.current = true;
    const result = await scan.run(harnesses);
    if (result.ok) setPlan(result.value);
    else adoptionReviewActive.current = false;
  }

  function closeAdoptionReview() {
    adoptionReviewActive.current = false;
    setPlan(null);
  }

  const { intent, clearIntent } = useNavigation();
  useEffect(() => {
    if (intent?.type !== "find-existing") return;
    clearIntent();
    void reviewAdoption();
  }, [intent]); // eslint-disable-line react-hooks/exhaustive-deps

  const nothingYet = !snapshot.data && !status.data;
  const failed = nothingYet && Boolean(snapshot.error) && Boolean(status.error);
  const statusReadFailed = status.error != null;

  return (
    <>
      <PageHeader
        title="Clients"
        description="Manage how apps sync servers and skills."
        actions={
          <>
            <Button icon={FileDiff} loading={preview.pending} onClick={() => void openSyncPreview()}>Preview changes</Button>
            <Button icon={ScanSearch} loading={scan.pending} onClick={() => void reviewAdoption()}>Find existing setups</Button>
            <Button variant="primary" icon={RefreshCw} loading={sync.pending} onClick={() => void sync.run()}>Sync now</Button>
          </>
        }
      />
      <PageBody>
        <div className="view-stack">
          {sync.error && <InlineAlert tone="danger" title="Sync didn't finish" onDismiss={sync.reset}>{sync.error}</InlineAlert>}
          {preview.error && <InlineAlert tone="danger" title="Couldn't preview sync changes" onDismiss={preview.reset}>{preview.error}</InlineAlert>}
          {scan.error && <InlineAlert tone="danger" title="Couldn't look for existing setups" onDismiss={scan.reset}>{scan.error}</InlineAlert>}
          {failures.length > 0 && (
            <InlineAlert tone="warning" title={`${plural(failures.length, "app")} couldn't be updated`} onDismiss={() => setFailures([])}>
              {failures.map((failure) => `${clientName(failure.clientId)}: ${failure.message ?? "unknown error"}`).join(" · ")}
            </InlineAlert>
          )}
          {snapshot.error != null && (snapshot.data || status.data) && (
            <InlineAlert
              tone="warning"
              title="The background service isn't responding"
              action={<Button size="sm" icon={RotateCw} loading={snapshot.fetching} onClick={() => void snapshot.refetch()}>
                {snapshot.fetching ? "Retrying…" : "Retry"}
              </Button>}
            >
              {snapshot.data ? "Showing the last loaded clients and activity." : `Showing what mcpx last knew. ${errorMessage(snapshot.error)}`}
            </InlineAlert>
          )}
          {snapshot.data && statusReadFailed && (
            <InlineAlert
              tone="warning"
              title="Couldn't load server counts"
              action={<Button size="sm" icon={RotateCw} loading={status.fetching} onClick={() => void status.refetch()}>
                {status.fetching ? "Retrying server counts…" : "Retry server counts"}
              </Button>}
            />
          )}
          {failed ? (
            <InlineAlert tone="danger" title="Couldn't reach mcpx" action={<Button size="sm" icon={RotateCw} onClick={() => { void status.refetch(); void snapshot.refetch(); }}>Try again</Button>}>
              {errorMessage(snapshot.error)}
            </InlineAlert>
          ) : nothingYet ? (
            <SkeletonList rows={5} label="Loading apps" />
          ) : (
            <>
              <Section
                title={snapshot.data ? "On this computer" : "Known apps"}
                description={snapshot.data ? "Supported apps detected on this computer." : undefined}
                variant="plain"
              >
                {installed.length > 0 ? (
                  <List label="Installed apps">
                    {installed.map((entry) => (
                  <ClientRow
                    key={entry.id}
                    entry={entry}
                    statusReadFailed={statusReadFailed}
                    onPreview={() => void openSyncPreview(entry.harnessId ? [entry.harnessId] : undefined)}
                    onScan={() => void reviewAdoption(entry.harnessId ? [entry.harnessId] : undefined)}
                  />
                ))}
                  </List>
                ) : (
                  <p className="text-muted">
                    {snapshot.data
                      ? "No supported apps found yet. Install one, then choose Sync now."
                      : missing.length > 0 ? "No installed clients in the last status report" : "No clients in the last status report"}
                  </p>
                )}
              </Section>
              {snapshot.data && <ActivitySection operations={snapshot.data.operations} />}
              {missing.length > 0 && (
                <details className="client-missing">
                  <summary>Not installed ({missing.length})</summary>
                  <List label="Apps not installed">{missing.map((entry) => <ClientRow key={entry.id} entry={entry} />)}</List>
                </details>
              )}
            </>
          )}
        </div>
      </PageBody>
      {plan && <AdoptionDialog key={plan.id} plan={plan} onClose={closeAdoptionReview} />}
      {syncPreview && (
        <SyncPreviewDialog
          plan={syncPreview.plan}
          targets={syncPreview.targets}
          onApply={executeSync}
          onClose={closeSyncPreview}
        />
      )}
    </>
  );
}

function ClientRow({
  entry,
  statusReadFailed,
  onPreview,
  onScan
}: {
  entry: ClientEntry;
  statusReadFailed?: boolean;
  onPreview?: () => void;
  onScan?: () => void;
}) {
  const toast = useToast();
  const syncTime = relativeTime(entry.lastSyncAt);
  const setMode = useMutation(async (mode: SyncMode) => {
    if (!entry.harnessId) return;
    await api().management.setHarnessMode(entry.harnessId, mode);
    await invalidate(MANAGEMENT_KEY);
    toast.success(`${entry.name}: ${MODE_LABEL[mode].toLowerCase()}`);
  });

  const location = entry.projectPath ? tildify(entry.projectPath) : entry.configPath ? tildify(entry.configPath) : null;
  const syncLabel = entry.lastSyncFailed ? "sync attempted" : entry.mode === "observe" ? "previously synced" : "synced";
  const countLabel = entry.serverCount === undefined
    ? (statusReadFailed ? "Server count unavailable" : "Loading server count…")
    : entry.serverCount === 0 && !statusReadFailed
      ? "No servers yet"
      : `${plural(entry.serverCount, "server")}${statusReadFailed ? " (last loaded)" : ""}`;
  const subtitle = entry.detected
    ? [countLabel, syncTime ? `${syncLabel} ${syncTime}` : null, location].filter(Boolean).join(" · ")
    : entry.state.detail;

  const menuItems: MenuItem[] = [
    ...(onPreview ? [{ label: "Preview changes", icon: FileDiff, onSelect: onPreview }] : []),
    ...(onScan ? [{ label: "Find existing setup", icon: ScanSearch, onSelect: onScan }] : [])
  ];

  return (
    <ListRow
      tone={entry.detected ? "default" : "muted"}
      leading={<span className="row-icon"><AppWindow size={15} strokeWidth={1.75} /></span>}
      title={<>{entry.name}{entry.scope === "project" && <Badge>Project</Badge>}</>}
      subtitle={subtitle}
      meta={<StatusLabel tone={entry.state.tone}>{entry.state.label}</StatusLabel>}
      trailing={entry.detected && entry.harnessId ? (
        <>
          <label className="client-mode">
            <span className="visually-hidden">How mcpx manages {entry.name}</span>
            <select value={entry.mode} disabled={setMode.pending} onChange={(event) => void setMode.run(event.target.value as SyncMode)}>
              {(Object.keys(MODE_LABEL) as SyncMode[]).map((mode) => <option key={mode} value={mode}>{MODE_LABEL[mode]}</option>)}
            </select>
          </label>
          {menuItems.length > 0 && <Menu label={`More actions for ${entry.name}`} size="sm" items={menuItems} />}
        </>
      ) : undefined}
    >
      {setMode.error && <InlineAlert tone="danger" onDismiss={setMode.reset}>{setMode.error}</InlineAlert>}
      {entry.state.tone === "danger" && entry.state.detail && <p className="row-note row-note--danger">{entry.state.detail}</p>}
      {entry.state.tone === "warning" && <p className="row-note">This app can't connect to URL-based servers, so mcpx can't manage it.</p>}
    </ListRow>
  );
}
