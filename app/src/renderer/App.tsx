import { useEffect, useRef } from "react";
import { ToastProvider } from "./components/ui";
import { api, platform } from "./lib/api";
import { publishQueryData } from "./lib/query";
import { AppShell } from "./shell/AppShell";
import { FirstRunNotice, TELEMETRY_KEY, useTelemetryStatus } from "./shell/FirstRunNotice";
import { NavigationProvider, useNavigation } from "./shell/navigation";
import { Popover } from "./popover/Popover";
import { ServersView } from "./views/servers/ServersView";
import { SignInHost } from "./views/servers/SignInHost";
import { ClientsView } from "./views/clients/ClientsView";
import { AddonsView } from "./views/addons/AddonsView";
import { ProjectsView } from "./views/projects/ProjectsView";
import { SettingsView } from "./views/settings/SettingsView";
import { useManagementEvents } from "./hooks/useManagement";

function WindowEvents() {
  useManagementEvents();
  const { data: status } = useTelemetryStatus();
  const reporting = useRef<typeof import("./telemetry") | null>(null);
  useEffect(() => api().telemetry.onChanged((next) => publishQueryData(TELEMETRY_KEY, next)), []);
  useEffect(() => {
    if (!status || (!status.errorsActive && !reporting.current)) return;
    let cancelled = false;
    // Load the diagnostics SDK only after consent, which can change during import.
    void import("./telemetry").then((module) => {
      if (cancelled) return;
      reporting.current = module;
      return module.updateRendererErrorReporting(status);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [status]);
  return null;
}

export function isPopoverWindow(hash = window.location.hash): boolean {
  return hash.replace(/^#\/?/, "") === "popover";
}

/** Renderer entry: the tray popover at #popover, the dashboard everywhere else. */
export function App() {
  if (isPopoverWindow()) {
    return (
      <ToastProvider>
        <WindowEvents />
        <Popover />
      </ToastProvider>
    );
  }
  return (
    <ToastProvider>
      <NavigationProvider>
        <WindowEvents />
        <Dashboard />
      </NavigationProvider>
    </ToastProvider>
  );
}

export function Dashboard() {
  const { route, intent, focusInstalledAddons } = useNavigation();
  return (
    <AppShell platform={platform()} banner={<FirstRunNotice />}>
      {route === "servers" && <ServersView />}
      {route === "clients" && <ClientsView />}
      {route === "addons" && <AddonsView focusInstalled={focusInstalledAddons} />}
      {route === "projects" && <ProjectsView />}
      {route === "settings" && <SettingsView />}
      {intent?.type === "sign-in" && <SignInHost />}
    </AppShell>
  );
}
