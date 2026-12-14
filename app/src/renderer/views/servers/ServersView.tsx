import { useEffect, useMemo, useRef, useState } from "react";
import { Globe, Plus, RotateCw, ScanSearch, Search, SearchX, TerminalSquare } from "lucide-react";
import { Button, ConfirmDialog, EmptyState, IconButton, InlineAlert, Input, List, SkeletonList, useToast } from "../../components/ui";
import { api } from "../../lib/api";
import { needsAttention } from "../../lib/domain";
import { errorMessage } from "../../lib/errors";
import { formatTokens, plural } from "../../lib/format";
import { LogoMark } from "../../shell/LogoMark";
import { PageBody, PageHeader } from "../../shell/PageHeader";
import { useNavigation } from "../../shell/navigation";
import { refreshStatus, sortByAttention, useServers, type ServerView } from "../../hooks/useServers";
import { AddServerDialog } from "./AddServerDialog";
import { EditServerDialog } from "./EditServerDialog";
import { ServerDetail } from "./ServerDetail";
import { ServerRow } from "./ServerRow";
import "./ServersView.css";

type Filter = "All" | "Enabled" | "Needs attention" | "Off";

function matchesFilter(server: ServerView, filter: Filter) {
  switch (filter) {
    case "All": return true;
    case "Enabled": return server.enabled;
    case "Needs attention": return needsAttention(server.state);
    case "Off": return !server.enabled;
  }
}

export function ServersView() {
  const { serverName, openServer, intent, clearIntent, go } = useNavigation();
  const { status, servers, tokens, gatewayRunning } = useServers();
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("All");
  const search = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ServerView | null>(null);

  useEffect(() => {
    if (intent?.type === "add-server") {
      setAdding(true);
      clearIntent();
    }
  }, [intent, clearIntent]);

  const sorted = useMemo(() => sortByAttention(servers), [servers]);
  const needle = query.trim().toLowerCase();
  const visible = sorted.filter((server) => matchesFilter(server, filter)
    && (!needle || server.name.toLowerCase().includes(needle) || server.target.replace(/^https?:\/\//i, "").toLowerCase().includes(needle)));

  function resetFilters() {
    setQuery("");
    setFilter("All");
    if (!adding) search.current?.focus();
  }

  const editingServer = editing ? servers.find((server) => server.name === editing) ?? null : null;
  const selectedServer = serverName ? servers.find((server) => server.name === serverName) : undefined;

  async function remove(server: ServerView) {
    await api().servers.remove(server.name);
    setRemoving(null);
    if (serverName === server.name) openServer(null);
    toast.success(`Removed ${server.name}`);
    await refreshStatus();
  }

  const dialogs = (
    <>
      {adding && (
        <AddServerDialog open onClose={() => setAdding(false)} existingNames={servers.map((server) => server.name)} onAdded={resetFilters} />
      )}
      <EditServerDialog server={editingServer} onClose={() => setEditing(null)} />
      <ConfirmDialog
        open={removing !== null}
        title={`Remove ${removing?.name ?? "server"}?`}
        message="It will be removed from mcpx and from every app it was synced to. Saved sign-ins for it are deleted."
        confirmLabel="Remove"
        destructive
        onConfirm={() => (removing ? remove(removing) : undefined)}
        onCancel={() => setRemoving(null)}
      />
    </>
  );

  const staleInventory = !serverName && status.data !== undefined;
  const loadError = status.error != null ? (
    <InlineAlert
      tone={selectedServer || staleInventory ? "warning" : "danger"}
      title={selectedServer ? "Couldn't refresh this server" : staleInventory ? "Couldn't refresh your servers" : "Couldn't load your servers"}
      action={<Button size="sm" icon={RotateCw} onClick={() => void status.refetch()}>Try again</Button>}
    >
      {selectedServer
        ? "Showing the last loaded server details."
        : staleInventory
        ? (servers.length > 0 ? "Showing the last loaded inventory." : "The last loaded inventory was empty.")
        : errorMessage(status.error)}
    </InlineAlert>
  ) : null;

  if (serverName) {
    return (
      <>
        <ServerDetail
          server={selectedServer}
          projects={status.data?.projects}
          loading={status.loading || status.fetching}
          loadError={loadError}
          tokensLoadFailed={gatewayRunning && tokens.error != null}
          onEdit={(server) => setEditing(server.name)}
          onRemove={setRemoving}
        />
        {dialogs}
      </>
    );
  }

  const enabled = servers.filter((server) => server.enabled).length;
  const attention = servers.filter((server) => needsAttention(server.state)).length;
  const counts = { All: servers.length, Enabled: enabled, "Needs attention": attention, Off: servers.length - enabled };
  const connected = servers.filter((server) => server.state.kind === "connected").length;
  const total = tokens.data?.gatewayRunning && gatewayRunning ? tokens.data.totalGlobalTokens : undefined;

  return (
    <>
      <PageHeader
        title="Servers"
        description={servers.length > 0 && (
          <span className="server-summary" aria-live="polite">
            {gatewayRunning ? `${connected} of ${servers.length} connected` : `${plural(enabled, "server")} enabled · Gateway stopped`}
            {total !== undefined && total > 0 && ` · ${formatTokens(total)} context tokens`}
          </span>
        )}
        actions={servers.length > 0 && (
          <>
            <IconButton icon={RotateCw} label="Refresh servers" tooltipSide="bottom" loading={status.fetching || tokens.fetching} onClick={() => void refreshStatus()} />
            <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>Add server</Button>
          </>
        )}
      />
      <PageBody>
        {loadError}
        {status.loading ? (
          <SkeletonList rows={4} label="Loading servers" />
        ) : servers.length === 0 ? (
          !loadError && <div className="server-welcome">
            <div className="server-welcome__diagram" aria-hidden>
              <span><TerminalSquare size={21} /></span>
              <span className="server-welcome__mark"><LogoMark size={32} /></span>
              <span><Globe size={21} /></span>
            </div>
            <EmptyState
              title="Add your first server"
              description="Connect a URL or local command once. Share its tools with Claude, Cursor, VS Code and your other AI apps."
              actions={
                <>
                  <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>Add server</Button>
                  <Button icon={ScanSearch} onClick={() => go("clients", { intent: { type: "find-existing" } })}>Find existing servers</Button>
                </>
              }
            />
          </div>
        ) : (
          <div className="server-browser">
            <div className="server-toolbar">
              <Input
                type="search"
                label="Search servers"
                hideLabel
                placeholder="Search servers"
                leading={<Search size={15} />}
                ref={search}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter" && visible.length) openServer(visible[0].name);
                  if (event.key === "Escape") resetFilters();
                }}
              />
              <div role="group" aria-label="Filter servers" className="server-filters">
                {(Object.keys(counts) as Filter[]).map((item) => (
                  <button key={item} type="button" aria-label={`${item} ${counts[item]}`} aria-pressed={filter === item} onClick={() => setFilter(item)}>
                    {item}<span>{counts[item]}</span>
                  </button>
                ))}
              </div>
            </div>
            <span className="visually-hidden" role="status">{needle || filter !== "All" ? plural(visible.length, "matching server") : "Showing all servers"}</span>
            {visible.length ? (
              <List label="Servers" className="server-list">
                {visible.map((server) => (
                  <ServerRow key={server.name} server={server} filtered={filter !== "All"} onEdit={setEditing} onRemove={setRemoving} />
                ))}
              </List>
            ) : (
              <EmptyState icon={SearchX} title="No matching servers" actions={<Button onClick={resetFilters}>{filter === "All" ? "Clear search" : "Clear filters"}</Button>} />
            )}
          </div>
        )}
      </PageBody>
      {dialogs}
    </>
  );
}
