import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { Copy, Download, RotateCw } from "lucide-react";
import type { TelemetryStatus } from "@mcpx/core";
import { Button, IconButton, InlineAlert, Section, SettingRow, SkeletonList, StatusLabel, Switch, useToast } from "../../components/ui";
import type { DesktopSettings } from "../../../shared/desktop-settings";
import type { SecretBackendKind, UpdateCheckResult } from "../../../shared/ipc-contract";
import { DESKTOP_PRODUCT_NAME } from "../../../shared/build-constants";
import { api } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { getQueryData, setQueryData, useCachedQueryData, useMutation, useQuery, invalidate, type QueryState } from "../../lib/query";
import { PageBody, PageHeader } from "../../shell/PageHeader";
import { TELEMETRY_KEY, useTelemetryStatus } from "../../shell/FirstRunNotice";
import { refreshStatus, useStatus } from "../../hooks/useServers";
import "./SettingsView.css";

const SETTINGS_KEY = "desktop-settings";
const SETTINGS_SAVES_KEY = "desktop-settings-saves";

type PreferenceKey = "startOnLoginEnabled" | "errorNotificationsEnabled" | "autoUpdateEnabled";
type PreferenceSave = { value: boolean } | { error: string };
interface SettingsSaves {
  lastStarted: number;
  lastConfirmed: number;
  byKey: Partial<Record<PreferenceKey, PreferenceSave>>;
}

const INITIAL_SAVES: SettingsSaves = { lastStarted: 0, lastConfirmed: 0, byKey: {} };

export function SettingsView() {
  const settings = useQuery<DesktopSettings>(SETTINGS_KEY, () => api().settings.get());
  const telemetry = useTelemetryStatus();

  return (
    <>
      <PageHeader title="Settings" />
      <PageBody>
        {settings.error != null && (
          <InlineAlert
            tone={settings.data ? "warning" : "danger"}
            title={settings.data ? "Couldn't refresh settings" : "Couldn't load settings"}
            action={
              <Button size="sm" icon={RotateCw} loading={settings.fetching} onClick={() => void settings.refetch()}>
                {settings.fetching ? "Trying again…" : "Try again"}
              </Button>
            }
          >
            {settings.data ? "Showing the last known settings." : errorMessage(settings.error)}
          </InlineAlert>
        )}
        {settings.loading ? <SkeletonList rows={3} label="Loading settings" /> : settings.data && (
          <>
            <GeneralSection settings={settings.data} />
            <SecretsSection />
            <PrivacySection telemetry={telemetry} />
            <UpdatesSection settings={settings.data} />
            <AdvancedSection />
          </>
        )}
      </PageBody>
    </>
  );
}

function useSettingToggle(settings: DesktopSettings, key: PreferenceKey) {
  const save = useCachedQueryData<SettingsSaves>(SETTINGS_SAVES_KEY)?.byKey[key];
  const pending = save !== undefined && "value" in save;

  async function run(value: boolean) {
    const current = getQueryData<SettingsSaves>(SETTINGS_SAVES_KEY) ?? INITIAL_SAVES;
    const previous = current.byKey[key];
    if (previous && "value" in previous) return;

    const order = current.lastStarted + 1;
    const request = { value };
    setQueryData<SettingsSaves>(SETTINGS_SAVES_KEY, () => ({
      ...current,
      lastStarted: order,
      byKey: { ...current.byKey, [key]: request }
    }));

    let result: { settings: DesktopSettings } | { error: string };
    try {
      result = { settings: await api().settings.update({ [key]: value }) };
    } catch (error) {
      result = { error: errorMessage(error) };
    }

    const latest = getQueryData<SettingsSaves>(SETTINGS_SAVES_KEY);
    if (latest?.byKey[key] !== request) return;

    // The store merges patches in request order and returns the full snapshot.
    let lastConfirmed = latest.lastConfirmed;
    if ("settings" in result && order > lastConfirmed) {
      lastConfirmed = order;
      setQueryData<DesktopSettings>(SETTINGS_KEY, () => result.settings);
    }
    setQueryData<SettingsSaves>(SETTINGS_SAVES_KEY, () => ({
      ...latest,
      lastConfirmed,
      byKey: { ...latest.byKey, [key]: "error" in result ? result : undefined }
    }));
  }

  return {
    run,
    pending,
    checked: pending ? save.value : settings[key],
    error: save && "error" in save ? save.error : null,
    reset: () => setQueryData<SettingsSaves>(SETTINGS_SAVES_KEY, (current) =>
      current && current.byKey[key] === save ? { ...current, byKey: { ...current.byKey, [key]: undefined } } : current
    )
  };
}

function GeneralSection({ settings }: { settings: DesktopSettings }) {
  const login = useSettingToggle(settings, "startOnLoginEnabled");
  const notify = useSettingToggle(settings, "errorNotificationsEnabled");
  return (
    <Section title="General">
      <SettingRow
        label="Start at login"
        description={`Open ${DESKTOP_PRODUCT_NAME} in the background when you sign in, so your servers are always available.`}
        control={<Switch checked={login.checked} busy={login.pending} label="Start at login" onCheckedChange={(value) => void login.run(value)} />}
      >
        {login.error && <InlineAlert tone="danger" onDismiss={login.reset}>{login.error}</InlineAlert>}
      </SettingRow>
      <SettingRow
        label="Notifications"
        description="Tell me when a server stops working or needs me to sign in again."
        control={<Switch checked={notify.checked} busy={notify.pending} label="Notifications" onCheckedChange={(value) => void notify.run(value)} />}
      >
        {notify.error && <InlineAlert tone="danger" onDismiss={notify.reset}>{notify.error}</InlineAlert>}
      </SettingRow>
    </Section>
  );
}

const SECRET_BACKEND_KEY = "secret-backend";

function SecretsSection() {
  const toast = useToast();
  const backend = useQuery<SecretBackendKind>(SECRET_BACKEND_KEY, () => api().secrets.backend());
  const change = useMutation(async (useKeychain: boolean) => {
    const result = await api().secrets.setBackend(useKeychain ? "keychain" : "file");
    setQueryData<SecretBackendKind>(SECRET_BACKEND_KEY, () => result.backend);
    if (result.changed) {
      toast.success(
        result.backend === "keychain" ? "Secrets moved to the system keychain" : "Secrets moved to the encrypted file",
        result.migrated.length > 0 ? `${result.migrated.length} moved.` : undefined
      );
    }
  });
  const store = platformStoreName();
  const failed = backend.error != null;

  return (
    <Section title="Secrets">
      <SettingRow
        label={`Use ${store}`}
        description={`Keep tokens and API keys in ${store}, which protects them with your login and may ask for permission. Off keeps them in an encrypted file on this computer that needs no prompts.`}
        control={backend.data === undefined ? (
          <StatusLabel tone={failed ? "warning" : "neutral"} pulse={!failed}>{failed ? "Unavailable" : "Loading"}</StatusLabel>
        ) : (
          <Switch
            checked={backend.data === "keychain"}
            busy={change.pending}
            label={`Use ${store}`}
            onCheckedChange={(value) => void change.run(value)}
          />
        )}
      >
        {failed && (
          <InlineAlert
            tone="warning"
            action={
              <Button size="sm" icon={RotateCw} loading={backend.fetching} onClick={() => void backend.refetch()}>
                {backend.fetching ? "Trying again…" : "Try again"}
              </Button>
            }
          >
            Couldn't read where secrets are stored.
          </InlineAlert>
        )}
        {change.error && <InlineAlert tone="danger" onDismiss={change.reset}>{change.error}</InlineAlert>}
      </SettingRow>
    </Section>
  );
}

function platformStoreName(): string {
  const value = window.mcpx?.platform;
  if (value === "darwin") return "the macOS Keychain";
  if (value === "win32") return "the system credential store";
  return "the system keyring";
}

const privacyOwners = {
  usageAnalyticsEnabled: Symbol(),
  errorReportingEnabled: Symbol()
};
type PrivacyPreference = keyof typeof privacyOwners;
interface PrivacyEdit {
  value: boolean;
  previous: boolean;
  prior?: PrivacyEdit;
  saved?: boolean;
}
type OptimisticPrivacyStatus = TelemetryStatus & {
  [key: symbol]: { head: PrivacyEdit; displayed: boolean } | undefined;
};

function PrivacySection({ telemetry }: { telemetry: QueryState<TelemetryStatus> }) {
  const toast = useToast();
  const retryOwnsFocus = useRef(false);
  const focusTargetId = useId();
  const retryButtonRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    // Check ownership before the successful render removes the focused button.
    return () => {
      retryOwnsFocus.current &&= button.ownerDocument.activeElement === button;
    };
  }, []);
  const update = useMutation(async (field: PrivacyPreference, value: boolean) => {
    const ownerKey = privacyOwners[field];
    const current = getQueryData<OptimisticPrivacyStatus>(TELEMETRY_KEY);
    if (!current) return;
    const prior = current[ownerKey];
    const owner: PrivacyEdit = {
      value,
      previous: current[field],
      prior: prior?.displayed === current[field] ? prior.head : undefined
    };
    // Field ownership survives unrelated cache edits, and a fresh status read clears it.
    setQueryData<OptimisticPrivacyStatus>(TELEMETRY_KEY, () => ({
      ...current,
      [field]: value,
      [ownerKey]: { head: owner, displayed: value }
    }));
    let saved = false;
    try {
      await api().telemetry.updatePreferences({ [field]: value });
      saved = true;
    } finally {
      owner.saved = saved;
      setQueryData<OptimisticPrivacyStatus>(TELEMETRY_KEY, (latest) => {
        const ownership = latest?.[ownerKey];
        if (!latest || !ownership || latest[field] !== ownership.displayed) return latest;
        const { head } = ownership;
        if (head.saved === undefined) return latest;

        // Show the last confirmed value, retaining pending writes that could still confirm a newer one.
        let confirmed = head;
        let pending = false;
        while (!confirmed.saved && confirmed.prior) {
          confirmed = confirmed.prior;
          pending ||= confirmed.saved === undefined;
        }
        const displayed = confirmed.saved ? confirmed.value : confirmed.previous;
        if (pending) {
          return displayed === ownership.displayed ? latest : { ...latest, [field]: displayed, [ownerKey]: { head, displayed } };
        }

        const { [ownerKey]: _, ...status } = latest;
        return { ...status, [field]: displayed };
      });
      await invalidate(TELEMETRY_KEY);
    }
  });
  const reset = useMutation(async () => {
    await api().telemetry.resetId();
    await invalidate(TELEMETRY_KEY);
    toast.success("Anonymous ID reset");
  });
  const status = telemetry.data;
  const blocked = status?.blockedReason === "environment";

  useLayoutEffect(() => {
    if (!status || !retryOwnsFocus.current) return;
    retryOwnsFocus.current = false;
    document.getElementById(focusTargetId)?.focus();
  }, [status, focusTargetId]);

  return (
    <Section
      title="Privacy & diagnostics"
      description={<>Never includes server names, prompts, URLs, file paths or secrets. <a href="https://github.com/kwonye/mcpx/blob/main/PRIVACY.md" target="_blank" rel="noreferrer">Privacy policy</a></>}
    >
      {status ? (
        <>
          {blocked && <div className="settings__note"><InlineAlert>Diagnostics are turned off by an environment variable on this computer.</InlineAlert></div>}
          <SettingRow
            label="Anonymous usage analytics"
            description="Which features are used and how reliably they work."
            control={<Switch id={blocked ? undefined : focusTargetId} checked={status.usageAnalyticsEnabled} disabled={blocked} busy={update.pending} label="Anonymous usage analytics" onCheckedChange={(value) => void update.run("usageAnalyticsEnabled", value)} />}
          />
          <SettingRow
            label="Crash reports"
            description="Sanitized error stacks and native crash dumps. Crash dumps may contain fragments of memory."
            control={<Switch checked={status.errorReportingEnabled} disabled={blocked} busy={update.pending} label="Crash reports" onCheckedChange={(value) => void update.run("errorReportingEnabled", value)} />}
          >
            {update.error && <InlineAlert tone="danger" onDismiss={update.reset}>{update.error}</InlineAlert>}
          </SettingRow>
          <SettingRow
            label="Anonymous ID"
            description="Start over with a new random ID."
            control={<Button id={blocked ? focusTargetId : undefined} size="sm" loading={reset.pending} onClick={() => void reset.run()}>Reset ID</Button>}
          >
            {reset.error && <InlineAlert tone="danger" onDismiss={reset.reset}>{reset.error}</InlineAlert>}
          </SettingRow>
        </>
      ) : telemetry.loading ? (
        <SkeletonList rows={3} label="Loading privacy settings" />
      ) : (
        <div className="settings__note">
          <InlineAlert
            tone="danger"
            title="Couldn't load privacy settings"
            action={
              <Button
                ref={retryButtonRef}
                size="sm"
                icon={RotateCw}
                aria-label="Retry"
                aria-disabled={telemetry.fetching}
                aria-busy={telemetry.fetching}
                onBlur={() => { retryOwnsFocus.current = false; }}
                onClick={({ currentTarget }) => {
                  if (telemetry.fetching) return;
                  retryOwnsFocus.current = currentTarget.ownerDocument.activeElement === currentTarget;
                  void telemetry.refetch().then((result) => {
                    if (result === undefined) retryOwnsFocus.current = false;
                  });
                }}
              >
                {telemetry.fetching ? "Retrying…" : "Retry"}
              </Button>
            }
          />
        </div>
      )}
    </Section>
  );
}

const UPDATE_TONE: Record<string, "info" | "success" | "warning" | "danger"> = {
  "up-to-date": "success",
  available: "info",
  downloaded: "success",
  error: "danger",
  unsupported: "warning"
};

function UpdatesSection({ settings }: { settings: DesktopSettings }) {
  const auto = useSettingToggle(settings, "autoUpdateEnabled");
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const check = useMutation(async () => {
    setResult(null);
    setResult(await api().app.checkForUpdates());
  });
  const fallback: Record<string, string> = {
    "up-to-date": "You're on the latest version.",
    available: "An update is downloading.",
    downloaded: `An update is ready. It installs the next time ${DESKTOP_PRODUCT_NAME} restarts.`,
    error: "Couldn't check for updates.",
    unsupported: "Updates aren't available for this build."
  };
  return (
    <Section title="Updates">
      <SettingRow
        label="Update automatically"
        description="Download new versions in the background and install them on restart."
        control={<Switch checked={auto.checked} busy={auto.pending} label="Update automatically" onCheckedChange={(value) => void auto.run(value)} />}
      >
        {auto.error && <InlineAlert tone="danger" onDismiss={auto.reset}>{auto.error}</InlineAlert>}
      </SettingRow>
      <SettingRow
        label="Check now"
        description="Look for a newer version right away."
        control={<Button size="sm" icon={Download} loading={check.pending} onClick={() => void check.run()}>Check for updates</Button>}
      >
        {check.error && <InlineAlert tone="danger" onDismiss={check.reset}>{check.error}</InlineAlert>}
        {result && (
          <InlineAlert tone={UPDATE_TONE[result.status] ?? "info"} onDismiss={() => setResult(null)}>
            {result.message || fallback[result.status] || result.status}
          </InlineAlert>
        )}
      </SettingRow>
    </Section>
  );
}

function AdvancedSection() {
  const status = useStatus();
  const toast = useToast();
  const daemon = status.data?.daemon;
  const gatewayUrl = status.data?.gatewayUrl;
  const restart = useMutation(async () => {
    try {
      await api().gateway.restart();
      toast.success("Gateway restarted");
    } finally {
      await refreshStatus();
    }
  });

  const failed = status.error != null;
  const unavailable = !daemon && (failed || !status.loading);
  const label = daemon
    ? `${failed ? "Last known: " : ""}${daemon.running ? "Running" : "Stopped"}`
    : unavailable ? "Unavailable" : "Loading";
  const tone = failed || unavailable ? "warning" : daemon?.running ? "success" : "neutral";
  // Recheck the state without starting, stopping, or restarting the gateway.
  const retry = (
    <Button size="sm" icon={RotateCw} loading={status.fetching} onClick={() => void status.refetch()}>
      {status.fetching ? "Trying again…" : "Try again"}
    </Button>
  );

  return (
    <Section title="Advanced" description="Details for troubleshooting the local gateway.">
      <SettingRow
        label="Gateway"
        description={
          !daemon
            ? unavailable ? "Couldn't check the gateway status." : "Checking gateway status…"
            : daemon.running ? `Listening on port ${daemon.port ?? "unknown"}${daemon.pid ? ` · process ${daemon.pid}` : ""}` : "Not running"
        }
        control={
          <>
            <span role="status"><StatusLabel tone={tone} pulse={!daemon && !unavailable}>{label}</StatusLabel></span>
            {unavailable && retry}
            {daemon && <Button size="sm" icon={RotateCw} loading={restart.pending} onClick={() => void restart.run()}>Restart</Button>}
          </>
        }
      >
        {failed && daemon && (
          <InlineAlert tone="warning" action={retry}>
            Couldn't refresh the gateway status. Showing the last known details.
          </InlineAlert>
        )}
        {!failed && daemon?.portMismatch && <InlineAlert tone="warning">The gateway is running on a different port than your settings. Restart it to apply.</InlineAlert>}
        {restart.error && <InlineAlert tone="danger" onDismiss={restart.reset}>{restart.error}</InlineAlert>}
      </SettingRow>
      {gatewayUrl && (
        <SettingRow
          label="Gateway address"
          description={<span className="mono selectable">{gatewayUrl}</span>}
          control={
            <IconButton
              icon={Copy}
              label="Copy gateway address"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(gatewayUrl);
                  toast.success("Copied");
                } catch {
                  toast.error("Couldn't copy", "Select the gateway address to copy it manually.");
                }
              }}
            />
          }
        />
      )}
      {daemon?.logFile && (
        <SettingRow label="Log file" description={<span className="mono selectable">{daemon.logFile}</span>} control={null} />
      )}
    </Section>
  );
}
