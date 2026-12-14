import { useEffect, useId, useRef, useState } from "react";
import { FolderGit2, Globe, Plus, Search, TerminalSquare, type LucideIcon } from "lucide-react";
import { Dialog, Input } from "../components/ui";
import { useStatus } from "../hooks/useServers";
import { tildify } from "../lib/format";
import { useNavigation, type Route } from "./navigation";

interface Item {
  label: string;
  icon: LucideIcon;
  detail: string;
  open: () => void;
}

/** Search the current status snapshot locally, without another trip to the gateway. */
export function QuickOpen({ sections, modifier, onClose }: {
  sections: { label: string; icon: LucideIcon; route: Route; key: string }[];
  modifier: string;
  onClose: () => void;
}) {
  const { data } = useStatus();
  const { go, openServer } = useNavigation();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listId = useId();
  const active = useRef<HTMLLIElement>(null);

  const items: Item[] = [
    ...sections.map(({ label, icon, route, key }) => ({ label, icon, detail: modifier + key, open: () => go(route) })),
    { label: "Add server", icon: Plus, detail: modifier + "N", open: () => go("servers", { intent: { type: "add-server" } }) },
    ...(data?.servers ?? []).map((server) => ({
      label: server.name,
      icon: server.transport === "http" ? Globe : TerminalSquare,
      detail: "Server",
      open: () => openServer(server.name)
    })),
    ...Object.values(data?.projects ?? {}).map((project) => ({
      label: project.name,
      icon: FolderGit2,
      detail: tildify(project.path),
      open: () => go("projects", { projectPath: project.path })
    }))
  ];
  const needle = query.trim().toLowerCase();
  const matches = items.filter((item) => item.label.toLowerCase().includes(needle));
  const selected = Math.min(index, matches.length - 1);

  useEffect(() => {
    active.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected, query]);

  function choose(item: Item) {
    onClose();
    item.open();
  }

  return (
    <Dialog open title="Quick open" onClose={onClose}>
      <Input
        label="Search sections, servers and projects"
        hideLabel
        placeholder="Search sections, servers and projects"
        leading={<Search size={15} />}
        role="combobox"
        aria-expanded
        aria-autocomplete="list"
        aria-controls={listId}
        aria-activedescendant={selected >= 0 ? `${listId}-${selected}` : undefined}
        value={query}
        onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || !matches.length) return;
          if (event.key === "Enter") {
            event.preventDefault();
            choose(matches[selected]);
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
          }
        }}
      />
      <ul role="listbox" aria-label="Destinations" id={listId} className="quick-open">
        {matches.map(({ label, icon: Icon, detail }, i) => (
          <li
            key={`${detail}:${label}`}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === selected}
            ref={i === selected ? active : null}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(matches[i])}
          >
            <Icon size={16} strokeWidth={1.75} aria-hidden />
            <span>{label}</span>
            <small>{detail}</small>
          </li>
        ))}
      </ul>
      {!matches.length && <p role="status" className="section-text text-muted">No matches found</p>}
    </Dialog>
  );
}
