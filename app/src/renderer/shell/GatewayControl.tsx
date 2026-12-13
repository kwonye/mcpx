import { Play, RotateCw, Square } from "lucide-react";
import { Button, IconButton, StatusDot, Tooltip, type Tone } from "../components/ui";
import { api } from "../lib/api";
import { invalidate, useMutation } from "../lib/query";
import { MANAGEMENT_KEY } from "../hooks/useManagement";
import { refreshStatus, useStatus } from "../hooks/useServers";

/** Shared start/stop logic so the sidebar footer and the popover behave identically. */
export function useGatewayToggle() {
  const status = useStatus();
  const running = status.data?.daemon.running;
  const known = status.data !== undefined;
  const failed = status.error != null;
  const tone: Tone = failed ? "warning" : running ? "success" : "neutral";
  const toggle = useMutation(async () => {
    try {
      if (running) await api().gateway.stop();
      else await api().gateway.start();
    } finally {
      // The daemon may have changed state even if the call failed (e.g. an
      // auto-start won the race); always reconcile with reality.
      await Promise.all([refreshStatus(), invalidate(MANAGEMENT_KEY)]);
    }
  });
  return {
    running,
    known,
    failed,
    checking: !known && !failed,
    fetching: status.fetching,
    lastKnown: failed && known ? `Last known: ${running ? "Running" : "Stopped"}` : null,
    tone,
    retry: status.refetch,
    toggle
  };
}

export function GatewayControl({ compact = false }: { compact?: boolean }) {
  const { running, known, failed, checking, fetching, lastKnown, tone, retry, toggle } = useGatewayToggle();
  const label = lastKnown ?? (failed ? "Gateway unavailable" : checking ? "Checking gateway" : running ? "Gateway running" : "Gateway stopped");

  return (
    <div className="gateway-control">
      <div className="gateway-control__line">
        <Tooltip content="The local gateway connects your AI apps to every server you add here." side="top" align="start">
          <span className="gateway-control__status" tabIndex={0}>
            <StatusDot tone={tone} pulse={checking} />
            <span role="status">{label}</span>
          </span>
        </Tooltip>
        {known && (compact ? (
          <IconButton
            icon={running ? Square : Play}
            label={running ? "Stop gateway" : "Start gateway"}
            size="sm"
            loading={toggle.pending}
            onClick={() => void toggle.run()}
          />
        ) : (
          <Button
            size="sm"
            variant="ghost"
            aria-label={running ? "Stop gateway" : "Start gateway"}
            loading={toggle.pending}
            onClick={() => void toggle.run()}
          >
            {running ? "Stop" : "Start"}
          </Button>
        ))}
      </div>
      {failed && (
        <Button size="sm" variant="ghost" icon={RotateCw} loading={fetching} onClick={() => void retry()}>
          Retry gateway status
        </Button>
      )}
      {toggle.error && (
        <p className="gateway-control__error" role="alert">
          {toggle.error}{" "}
          <button type="button" className="link-button" onClick={toggle.reset}>Dismiss</button>
        </p>
      )}
    </div>
  );
}
