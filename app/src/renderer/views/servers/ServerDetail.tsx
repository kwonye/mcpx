import type { ReactNode } from "react";
import type { StatusReport } from "@mcpx/core";
import { LogIn, Pencil, Trash2 } from "lucide-react";
import { Badge, Button, EmptyState, InlineAlert, Section, SkeletonList, StatusLabel, Switch } from "../../components/ui";
import { isOAuthServer, syncedClients, transportLabel } from "../../lib/domain";
import { plural } from "../../lib/format";
import { PageBody, PageHeader } from "../../shell/PageHeader";
import { useNavigation } from "../../shell/navigation";
import type { ServerView } from "../../hooks/useServers";
import { useServerToggle } from "./useServerActions";

interface ServerDetailProps {
  server: ServerView | undefined;
  projects: StatusReport["projects"];
  loading: boolean;
  loadError: ReactNode;
  tokensLoadFailed: boolean;
  onEdit: (server: ServerView) => void;
  onRemove: (server: ServerView) => void;
}

export function ServerDetail({ server, projects, loading, loadError, tokensLoadFailed, onEdit, onRemove }: ServerDetailProps) {
  const { go, openServer, request } = useNavigation();
  const toggle = useServerToggle(server?.name ?? "");

  if (!server) {
    return (
      <>
        <PageHeader title="Server" onBack={() => openServer(null)} backLabel="Back to servers" />
        <PageBody>
          {loadError ?? (loading ? (
            <SkeletonList rows={2} label="Loading server details" />
          ) : (
            <EmptyState title="This server no longer exists" description="It may have been removed from another window or the command line." actions={<Button onClick={() => openServer(null)}>Back to servers</Button>} />
          ))}
        </PageBody>
      </>
    );
  }

  const isHttp = server.transport === "http";
  const spec = server.spec;
  const bindings = server.authBindings;
  const apps = syncedClients(server, Object.values(projects ?? {}));
  const failedAppCount = new Set(server.clients
    .filter((client) => client.managed && client.status === "ERROR")
    .map((client) => client.clientId)).size;
  const { tokens } = server;
  const oauth = isOAuthServer(server);
  const tokenSecret = bindings.find((binding) => binding.kind === "header" && binding.value.startsWith("secret://") && binding.key.toLowerCase() === "authorization");
  const signInSummary = oauth ? "Signed in with your browser." : tokenSecret ? `Uses a saved token (${tokenSecret.key} header).` : "No sign-in saved.";

  return (
    <>
      <PageHeader
        onBack={() => openServer(null)}
        backLabel="Back to servers"
        title={server.name}
        titleAccessory={<StatusLabel tone={server.state.tone}>{server.state.label}</StatusLabel>}
        actions={
          <>
            <label className="inline-switch">
              <span>{server.enabled ? "On" : "Off"}</span>
              <Switch checked={server.enabled} busy={toggle.pending} label={`${server.name} enabled`} onCheckedChange={(enabled) => void toggle.run(enabled)} />
            </label>
            <Button icon={Pencil} onClick={() => onEdit(server)}>Edit</Button>
          </>
        }
      />
      <PageBody>
        <div className="view-stack">
          {loadError}
          {toggle.error && <InlineAlert tone="danger" onDismiss={toggle.reset}>{toggle.error}</InlineAlert>}
          {server.enabled && server.state.detail && (server.state.kind === "needs-sign-in" || server.state.kind === "error" || server.state.kind === "gateway-stopped") && (
            <InlineAlert
              tone={server.state.kind === "error" ? "danger" : server.state.kind === "needs-sign-in" ? "warning" : "info"}
              title={server.state.label}
              action={server.state.signIn ? <Button size="sm" variant="primary" icon={LogIn} onClick={() => request({ type: "sign-in", serverName: server.name })}>Sign in</Button> : undefined}
            >
              {server.state.detail}
            </InlineAlert>
          )}

          <Section title="Connection">
            <dl className="detail-grid">
              <dt>Type</dt>
              <dd>{transportLabel(server.transport)}</dd>
              {isHttp ? (
                <>
                  <dt>URL</dt>
                  <dd className="mono">{spec?.transport === "http" ? spec.url : server.target}</dd>
                </>
              ) : (
                <>
                  <dt>Command</dt>
                  <dd className="mono">{spec?.transport === "stdio" ? spec.command : server.target}</dd>
                  {spec?.transport === "stdio" && (
                    <>
                      <dt>Arguments</dt>
                      <dd>
                        {spec.args?.length ? (
                          <ol className="mono" role="list">
                            {spec.args.map((arg, index) => <li key={index}>{JSON.stringify(arg)}</li>)}
                          </ol>
                        ) : <span className="text-muted">No arguments</span>}
                      </dd>
                    </>
                  )}
                  {spec?.transport === "stdio" && spec.cwd && (
                    <>
                      <dt>Working folder</dt>
                      <dd className="mono">{spec.cwd}</dd>
                    </>
                  )}
                </>
              )}
              <dt>Context cost</dt>
              <dd>
                {tokens && !tokens.error && Number.isSafeInteger(tokens.total) && tokens.total >= 0
                  ? `${tokens.total.toLocaleString()} tokens · ${plural(tokens.tools, "tool")}, ${plural(tokens.resources, "resource")}, ${plural(tokens.prompts, "prompt")}${tokensLoadFailed ? " · Last loaded" : ""}`
                  : <span className="text-muted">{!server.enabled ? "Not counted while off." : tokensLoadFailed ? "Context cost unavailable." : server.state.kind === "error" || server.state.kind === "needs-sign-in" ? "Available once the server connects." : "Shown once the gateway has connected."}</span>}
              </dd>
            </dl>
          </Section>

          {isHttp && (
            <Section
              title="Sign-in"
              actions={<Button size="sm" icon={LogIn} onClick={() => request({ type: "sign-in", serverName: server.name })}>{oauth || tokenSecret ? "Sign in again" : "Sign in"}</Button>}
            >
              <p className="section-text">{signInSummary}</p>
            </Section>
          )}

          <Section
            title={isHttp ? "Headers" : "Environment variables"}
            description="Secret values are stored encrypted and never shown."
            actions={<Button size="sm" variant="ghost" icon={Pencil} onClick={() => onEdit(server)}>Edit</Button>}
          >
            {bindings.length === 0 ? (
              <p className="section-text text-muted">{isHttp ? "No custom headers." : "No environment variables."}</p>
            ) : (
              <dl className="detail-grid">
                {bindings.map((binding) => (
                  <BindingRow key={`${binding.kind}:${binding.key}`} name={binding.key} value={binding.value} />
                ))}
              </dl>
            )}
          </Section>

          <Section
            title="Used by"
            description="Apps that mcpx has connected to this server."
            actions={server.enabled && apps.length === 0 ? <Button size="sm" onClick={() => go("clients")}>Open Clients</Button> : undefined}
          >
            <div className="section-text">
              {apps.length > 0 ? (
                <div className="chip-list">{apps.map((app) => <Badge key={app.id}>{app.label}</Badge>)}</div>
              ) : (!server.enabled || failedAppCount === 0) && (
                <span className="text-muted">{server.enabled ? "No apps yet. Sync from Clients to connect your apps." : "Turn the server on to make it available to your apps."}</span>
              )}
              {failedAppCount > 0 && <p>{plural(failedAppCount, "app")} failed to sync.</p>}
            </div>
          </Section>

          <Section title="Remove server">
            <div className="danger-zone">
              <p>Removes {server.name} from mcpx and from every app it was synced to.</p>
              <Button icon={Trash2} onClick={() => onRemove(server)}>Remove…</Button>
            </div>
          </Section>
        </div>
      </PageBody>
    </>
  );
}

function BindingRow({ name, value }: { name: string; value: string }) {
  const kind = value.startsWith("oauth://") ? "sign-in" : value.startsWith("secret://") ? "secret" : "plain";
  return (
    <>
      <dt className="mono">{name}</dt>
      <dd>
        {kind === "plain" ? <Badge>Plain text</Badge> : kind === "secret" ? <Badge>Secret</Badge> : <Badge tone="accent">Browser sign-in</Badge>}
      </dd>
    </>
  );
}
