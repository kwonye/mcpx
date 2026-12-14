import { useEffect, useState } from "react";
import { Blocks, FolderGit2, Laptop, Search, Server, Settings, type LucideIcon } from "lucide-react";
import type { Platform } from "../lib/api";
import { needsAttention } from "../lib/domain";
import { useServers } from "../hooks/useServers";
import { useNavigation, type Route } from "./navigation";
import { GatewayControl } from "./GatewayControl";
import { Wordmark } from "./LogoMark";
import { QuickOpen } from "./QuickOpen";

interface NavItem {
  route: Route;
  label: string;
  icon: LucideIcon;
  key: string;
}

const PRIMARY: NavItem[] = [
  { route: "servers", label: "Servers", icon: Server, key: "1" },
  { route: "clients", label: "Clients", icon: Laptop, key: "2" },
  { route: "addons", label: "Add-ons", icon: Blocks, key: "3" },
  { route: "projects", label: "Projects", icon: FolderGit2, key: "4" }
];
const SETTINGS: NavItem = { route: "settings", label: "Settings", icon: Settings, key: "," };

export function Sidebar({ platform }: { platform: Platform }) {
  const { route, serverName, go } = useNavigation();
  const { servers } = useServers();
  const attention = servers.filter((server) => needsAttention(server.state)).length;
  const [quickOpen, setQuickOpen] = useState(false);
  const modifier = platform === "darwin" ? "⌘" : "Ctrl+";

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || event.repeat) return;
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;
      if (event.key === "Escape" && serverName) {
        go("servers");
        return;
      }
      if (!(platform === "darwin" ? event.metaKey : event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      const section = PRIMARY.find((item) => item.key === key);
      if (section) go(section.route);
      else if (key === "k") setQuickOpen(true);
      else if (key === "n") go("servers", { intent: { type: "add-server" } });
      else if (key === "f") {
        const search = document.querySelector<HTMLInputElement>('main input[type="search"]');
        if (!search) return;
        search.focus();
        search.select();
      } else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, platform, serverName]);

  function link({ route: target, icon: Icon, label, key }: NavItem) {
    return (
      <li key={target}>
        <button
          type="button"
          className="sidebar__link"
          aria-current={route === target ? "page" : undefined}
          onClick={() => go(target)}
        >
          <Icon size={16} strokeWidth={1.75} aria-hidden />
          <span className="sidebar__label">{label}</span>
          {target === "servers" && attention > 0 ? (
            <span className="sidebar__badge" aria-label={`${attention} need${attention === 1 ? "s" : ""} attention`}>{attention}</span>
          ) : <kbd aria-hidden>{modifier}{key}</kbd>}
        </button>
      </li>
    );
  }

  return (
    <nav className="sidebar" aria-label="Main">
      {platform !== "win32" && (
        <div className="sidebar__brand drag-region">
          <Wordmark />
        </div>
      )}
      <ul className="sidebar__nav">{PRIMARY.map(link)}</ul>
      <div className="sidebar__spacer drag-region" />
      <ul className="sidebar__nav">
        <li>
          <button type="button" className="sidebar__link sidebar__search" onClick={() => setQuickOpen(true)} aria-haspopup="dialog">
            <Search size={16} strokeWidth={1.75} aria-hidden />
            <span className="sidebar__label">Quick open</span>
            <kbd aria-hidden>{modifier}K</kbd>
          </button>
        </li>
        {link(SETTINGS)}
      </ul>
      <div className="sidebar__footer">
        <GatewayControl />
      </div>
      {quickOpen && <QuickOpen sections={[...PRIMARY, SETTINGS]} modifier={modifier} onClose={() => setQuickOpen(false)} />}
    </nav>
  );
}
