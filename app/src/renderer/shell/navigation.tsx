import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isDashboardIntent, isDashboardRoute, type DashboardRoute } from "../../shared/ipc-channels";
import type { DesktopTab } from "../../shared/desktop-settings";
import type { TelemetryTab } from "../../shared/ipc-contract";
import { ConfirmDialog } from "../components/ui";
import { api } from "../lib/api";

export type Route = DashboardRoute;

export type Intent =
  | { type: "add-server" }
  | { type: "find-existing" }
  | { type: "sign-in"; serverName: string };

interface ProjectSelection {
  path: string;
  pendingName?: string;
}

interface Destination {
  serverName?: string;
  projectPath?: string;
  intent?: Intent | null;
}

interface NavigationState {
  route: Route;
  /** Selected server (Servers detail page), if any. */
  serverName: string | null;
  /** Selected project (Projects detail), if any. */
  projectSelection: ProjectSelection | null;
  focusInstalledAddons: boolean;
  intent: Intent | null;
  go: (route: Route, destination?: Destination) => void;
  setSkillDirty: (dirty: boolean) => void;
  leaveSkill: (proceed: () => void) => void;
  openServer: (name: string | null) => void;
  openProject: (path: string | null, pendingName?: string) => void;
  confirmProject: (path: string) => void;
  openInstalledAddons: () => void;
  request: (intent: Intent) => void;
  clearIntent: () => void;
}

const NavigationContext = createContext<NavigationState | null>(null);

/** Desktop settings persist the last tab; it predates Clients/Add-ons naming. */
const ROUTE_TO_TAB: Record<Route, DesktopTab> = { servers: "servers", clients: "harnesses", projects: "projects", addons: "plugins", settings: "settings" };
const TAB_TO_ROUTE: Record<string, Route> = { overview: "servers", servers: "servers", harnesses: "clients", activity: "clients", projects: "projects", plugins: "addons", skills: "addons", settings: "settings" };
const TELEMETRY_TABS: Partial<Record<Route, TelemetryTab>> = { servers: "servers", projects: "projects", addons: "plugins", settings: "settings" };

/**
 * Parses internal dashboard navigation, including a Servers detail selection.
 */
export function parseNavigation(value: unknown): { route: Route; intent: Intent | null; serverName?: string } | null {
  if (!isDashboardIntent(value)) return null;
  if (typeof value !== "string") return { ...value, intent: null };
  if (isDashboardRoute(value)) return { route: value, intent: null };
  if (value === "servers:add") return { route: "servers", intent: { type: "add-server" } };
  return { route: "servers", intent: { type: "sign-in", serverName: value.slice("servers:auth:".length) } };
}

export function NavigationProvider({ children, initialRoute = "servers" }: { children: ReactNode; initialRoute?: Route }) {
  const [route, setRoute] = useState<Route>(initialRoute);
  const [serverName, setServerName] = useState<string | null>(null);
  const [projectSelection, setProjectSelection] = useState<ProjectSelection | null>(null);
  const [focusInstalledAddons, setFocusInstalledAddons] = useState(false);
  const [intent, setIntent] = useState<Intent | null>(null);
  const navigated = useRef(false);
  const [skillDirty, setSkillDirty] = useState(false);
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);

  const leaveSkill = useCallback((proceed: () => void) => {
    if (skillDirty) setPendingLeave(() => proceed);
    else proceed();
  }, [skillDirty]);

  const go = useCallback((next: Route, destination: Destination = {}) => {
    navigated.current = true;
    const navigate = () => {
      setServerName(destination.serverName ?? null);
      setFocusInstalledAddons(false);
      if (destination.projectPath) setProjectSelection({ path: destination.projectPath });
      setIntent(destination.intent ?? null);
      setRoute(next);
      const telemetryTab = TELEMETRY_TABS[next];
      if (telemetryTab) void api().telemetry.captureTabViewed(telemetryTab).catch(() => {});
      void api().settings.update({ activeTab: ROUTE_TO_TAB[next] }).catch(() => {});
    };
    if (route === "addons" && next !== route) leaveSkill(navigate);
    else navigate();
  }, [route, leaveSkill]);

  // Restore the last tab once.
  useEffect(() => {
    let cancelled = false;
    void api().settings.get().then((settings) => {
      const restored = settings.activeTab ? TAB_TO_ROUTE[settings.activeTab] : undefined;
      if (!cancelled && !navigated.current && restored) setRoute(restored);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Main-process navigation (menu items, tray, popover hand-offs).
  useEffect(() => api().app.onNavigate((raw) => {
    const parsed = parseNavigation(raw);
    if (!parsed) return;
    go(parsed.route, parsed);
  }), [go]);

  const value = useMemo<NavigationState>(() => ({
    route,
    serverName,
    projectSelection,
    focusInstalledAddons,
    intent,
    go,
    setSkillDirty,
    leaveSkill,
    openServer: (name) => {
      navigated.current = true;
      if (route !== "servers") go("servers", { serverName: name ?? undefined });
      else setServerName(name);
    },
    openProject: (path, pendingName) => setProjectSelection(path === null ? null : { path, pendingName }),
    confirmProject: (path) => setProjectSelection((current) =>
      current?.path === path && current.pendingName !== undefined ? { path } : current
    ),
    openInstalledAddons: () => {
      navigated.current = true;
      setRoute("addons");
      setServerName(null);
      setFocusInstalledAddons(true);
    },
    request: (next) => setIntent(next),
    clearIntent: () => setIntent(null)
  }), [route, serverName, projectSelection, focusInstalledAddons, intent, go, leaveSkill]);

  return (
    <NavigationContext.Provider value={value}>
      {children}
      <ConfirmDialog
        open={pendingLeave !== null}
        title="Discard unsaved changes?"
        message="Your edits to this skill haven't been saved."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        destructive
        onConfirm={() => {
          setSkillDirty(false);
          pendingLeave?.();
          setPendingLeave(null);
        }}
        onCancel={() => setPendingLeave(null)}
      />
    </NavigationContext.Provider>
  );
}

export function useNavigation(): NavigationState {
  const context = useContext(NavigationContext);
  if (!context) throw new Error("useNavigation must be used inside <NavigationProvider>");
  return context;
}
