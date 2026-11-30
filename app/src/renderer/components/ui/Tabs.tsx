import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import "./Tabs.css";

export interface TabItem<T extends string> {
  id: T;
  label: string;
  count?: number;
}

interface TabsProps<T extends string> {
  items: TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  autoFocusTab?: T;
  /** Extra controls aligned to the right of the tab strip. */
  trailing?: ReactNode;
  /** Content of the selected tab; rendered inside the matching role="tabpanel". */
  children?: ReactNode;
}

/** WAI-ARIA tabs with roving focus and manual activation (Enter/Space). */
export function Tabs<T extends string>({ items, value, onChange, label, autoFocusTab, trailing, children }: TabsProps<T>) {
  const baseId = useId();
  const refs = useRef(new Map<T, HTMLButtonElement>());
  const [focusedTab, setFocusedTab] = useState<T | null>(null);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % items.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else return;
    event.preventDefault();
    refs.current.get(items[next].id)?.focus();
  }

  return (
    <div className="ui-tabs">
      <div className="ui-tabs__bar">
        <div
          role="tablist"
          aria-label={label}
          className="ui-tabs__list"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusedTab(null);
          }}
        >
          {items.map((item, index) => {
            const selected = item.id === value;
            return (
              <button
                key={item.id}
                ref={(node) => {
                  if (node) refs.current.set(item.id, node);
                  else refs.current.delete(item.id);
                }}
                type="button"
                role="tab"
                id={`${baseId}-tab-${item.id}`}
                aria-selected={selected}
                aria-controls={`${baseId}-panel-${item.id}`}
                tabIndex={item.id === (focusedTab ?? value) ? 0 : -1}
                autoFocus={item.id === autoFocusTab}
                className="ui-tabs__tab"
                onFocus={() => setFocusedTab(item.id)}
                onKeyDown={(event) => onKeyDown(event, index)}
                onClick={() => onChange(item.id)}
              >
                {item.label}
                {item.count !== undefined && item.count > 0 && <span className="ui-tabs__count">{item.count}</span>}
              </button>
            );
          })}
        </div>
        {trailing && <div className="ui-tabs__trailing">{trailing}</div>}
      </div>
      {items.map((item) => (
        <div
          key={item.id}
          role="tabpanel"
          id={`${baseId}-panel-${item.id}`}
          aria-labelledby={`${baseId}-tab-${item.id}`}
          className="ui-tabs__panel"
          hidden={item.id !== value}
          tabIndex={item.id === value ? 0 : -1}
        >
          {item.id === value && children}
        </div>
      ))}
    </div>
  );
}
