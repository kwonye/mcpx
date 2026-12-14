import { memo, useState } from "react";
import { BellOff, Globe, LogIn, Pencil, RefreshCw, TerminalSquare, Trash2 } from "lucide-react";
import { Button, InlineAlert, ListRow, Menu, StatusLabel, Switch, Tooltip } from "../../components/ui";
import { api } from "../../lib/api";
import { isOAuthServer } from "../../lib/domain";
import { formatTokens } from "../../lib/format";
import { useNavigation } from "../../shell/navigation";
import type { ServerView } from "../../hooks/useServers";
import { useServerToggle } from "./useServerActions";

interface ServerRowProps {
  server: ServerView;
  filtered: boolean;
  onEdit: (name: string) => void;
  onRemove: (server: ServerView) => void;
}

export const ServerRow = memo(function ServerRow({ server, filtered, onEdit, onRemove }: ServerRowProps) {
  const { openServer, request } = useNavigation();
  // Keep filtered rows mounted until the change succeeds so failures stay visible.
  const toggle = useServerToggle(server.name, { optimistic: !filtered });
  const [dismissError, setDismissError] = useState<string | null>(null);
  const isHttp = server.transport === "http";
  const Icon = isHttp ? Globe : TerminalSquare;
  const tokens = server.enabled ? server.tokens?.total : undefined;

  const status = <StatusLabel tone={server.state.tone} pulse={server.state.kind === "checking"}>{server.state.label}</StatusLabel>;

  return (
    <ListRow
      onOpen={() => openServer(server.name)}
      openLabel={`${server.name}, ${server.state.label}. Open details`}
      tone={server.enabled ? "default" : "muted"}
      leading={<span className={`row-icon ${isHttp ? "row-icon--remote" : "row-icon--local"}`}><Icon size={17} strokeWidth={1.75} /></span>}
      title={<span className="server-name">{server.name}</span>}
      subtitle={server.target}
      meta={server.state.kind !== "gateway-stopped" && (
        <span className="row-status">
          {server.state.detail && server.state.kind !== "off" ? (
            <Tooltip content={server.state.detail} align="end"><span>{status}</span></Tooltip>
          ) : status}
        </span>
      )}
      trailing={
        <>
          {server.state.signIn && server.enabled ? (
            <Button size="sm" icon={LogIn} className="row-signin" onClick={() => request({ type: "sign-in", serverName: server.name })}>Sign in</Button>
          ) : (
            <span className="cost">{tokens !== undefined && tokens > 0 ? `${formatTokens(tokens)} tokens` : ""}</span>
          )}
          <Switch
            checked={server.enabled}
            busy={toggle.pending}
            label={`${server.name} enabled`}
            onCheckedChange={(enabled) => void toggle.run(enabled)}
          />
          <Menu
            label={`More actions for ${server.name}`}
            size="sm"
            items={[
              { label: "Edit", icon: Pencil, onSelect: () => onEdit(server.name) },
              isHttp && !server.state.signIn && { label: isOAuthServer(server) ? "Sign in again" : "Sign in", icon: RefreshCw, onSelect: () => request({ type: "sign-in", serverName: server.name }) },
              server.pendingAuth && {
                label: "Hide sign-in reminder",
                icon: BellOff,
                onSelect: () => void api().auth.dismiss(server.name).catch((error: unknown) => setDismissError(String(error)))
              },
              { label: "Remove", icon: Trash2, danger: true, separated: true, onSelect: () => onRemove(server) }
            ]}
          />
        </>
      }
    >
      {(toggle.error || dismissError) && (
        <InlineAlert tone="danger" onDismiss={() => { toggle.reset(); setDismissError(null); }}>
          {toggle.error ?? dismissError}
        </InlineAlert>
      )}
    </ListRow>
  );
});
