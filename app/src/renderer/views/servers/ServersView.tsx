import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, RotateCw, ScanSearch, Search, Server } from "lucide-react";
import { Button, ConfirmDialog, EmptyState, InlineAlert, Input, List, SkeletonList, useToast } from "../../components/ui";
import { api } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { formatTokens, plural } from "../../lib/format";
import { PageBody, PageHeader } from "../../shell/PageHeader";
import { useNavigation } from "../../shell/navigation";
import { refreshStatus, sortByAttention, useServers, type ServerView } from "../../hooks/useServers";
import { AddServerDialog } from "./AddServerDialog";
import { EditServerDialog } from "./EditServerDialog";
import { ServerDetail } from "./ServerDetail";
import { ServerRow } from "./ServerRow";

export function ServersView() {
  const { serverName, openServer, intent, clearIntent, go, request } = useNavigation();
  const { status, servers, tokens, gatewayRunning } = useServers();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ServerView | null>(null);
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (intent?.type === "add-server") {
      setAdding(true);
      clearIntent();
    }
  }, [intent, clearIntent]);

  const sorted = useMemo(() => sortByAttention(servers), [servers]);
  const needle = query.trim().toLowerCase();
  const visible = needle ? sorted.filter((server) => server.name.toLowerCase().includes(needle)) : sorted;
  const names = servers.map((server) => server.name);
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
      <AddServerDialog open={adding} onClose={() => setAdding(false)} existingNames={names} />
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

  const enabled = servers.filter((server) => server.enabled);
  const connected = servers.filter((server) => server.state.kind === "connected").length;
  const total = tokens.data?.gatewayRunning && gatewayRunning ? tokens.data.totalGlobalTokens : undefined;

  return (
    <>
      <PageHeader
        title="Servers"
        description="Add an MCP server once and every AI app on this computer can use it."
        actions={servers.length > 0 ? <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>Add server</Button> : undefined}
      />
      <PageBody>
        {loadError}
        {status.loading ? (
          <SkeletonList rows={4} label="Loading servers" />
        ) : servers.length === 0 ? (
          !loadError && <EmptyState
            icon={Server}
            title="Add your first server"
            description="Servers give your AI apps new tools, like your issue tracker, files or database. Add one here and mcpx connects it to Claude, Cursor, VS Code and the rest."
            actions={
              <>
                <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>Add server</Button>
                <Button icon={ScanSearch} onClick={() => { go("clients"); request({ type: "find-existing" }); }}>Find servers your apps already use</Button>
              </>
            }
          />
        ) : (
          <div className="view-stack">
            <p className="summary-line" aria-live="polite">
              <span><strong>{plural(servers.length, "server")}</strong>{enabled.length !== servers.length ? ` · ${enabled.length} on` : ""}</span>
              {gatewayRunning && <span>{connected} connected</span>}
              {total !== undefined && total > 0 && <span>{formatTokens(total)} tokens of context in total</span>}
            </p>
            <div className="toolbar">
              <Input
                ref={searchInput}
                label="Search servers"
                hideLabel
                type="search"
                placeholder="Search servers by name"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                leading={<Search size={14} />}
              />
            </div>
            <p className="visually-hidden" role="status">
              {needle ? plural(visible.length, "matching server") : "Showing all servers"}
            </p>
            {visible.length === 0 ? (
              <EmptyState
                size="sm"
                title="No matching servers"
                description="Try a different name or clear the search."
                actions={
                  <Button size="sm" onClick={() => {
                    setQuery("");
                    searchInput.current?.focus();
                  }}>Clear search</Button>
                }
              />
            ) : (
              <List label="Servers">
                {visible.map((server) => (
                  <ServerRow key={server.name} server={server} onEdit={() => setEditing(server.name)} onRemove={() => setRemoving(server)} />
                ))}
              </List>
            )}
          </div>
        )}
      </PageBody>
      {dialogs}
    </>
  );
}
