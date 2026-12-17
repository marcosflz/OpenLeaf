import { Search16Regular } from "@fluentui/react-icons";
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from "react";

export interface Action {
  name: string;
  keys?: string;
  run(): void;
}

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

interface Props {
  actions: Action[];
  onText(text: string): void;
}

/** Cuadro central de Word: busca órdenes y texto del documento. */
export function CommandSearch({ actions, onText }: Props) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.altKey && event.key.toLowerCase() === "q") {
        event.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);

  const text = query.trim();
  const needle = plain(text);
  const found = actions.filter((action) => plain(action.name).includes(needle)).slice(0, 7);
  if (text) found.push({ name: `Buscar «${text}» en el documento`, run: () => onText(text) });

  const pick = (action: Action | undefined) => {
    if (!action) return;
    setQuery("");
    setOpen(false);
    input.current?.blur();
    action.run();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") setIndex((index + 1) % found.length);
    else if (event.key === "ArrowUp") setIndex((index + found.length - 1) % found.length);
    else if (event.key === "Enter") pick(found[index]);
    else if (event.key === "Escape") event.currentTarget.blur();
    else return;
    event.preventDefault();
  };

  return (
    <div className="command-search">
      <Search16Regular />
      <input
        ref={input}
        role="combobox"
        aria-expanded={open}
        aria-controls="command-list"
        aria-activedescendant={open ? `command-${index}` : undefined}
        aria-label="Buscar texto y comandos"
        placeholder="Buscar texto y comandos"
        value={query}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          setQuery(event.target.value);
          setIndex(0);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
      <kbd>Alt+Q</kbd>
      {open && (
        <div id="command-list" role="listbox" className="command-list">
          {found.map((action, i) => (
            <div
              id={`command-${i}`}
              key={action.name}
              role="option"
              aria-selected={i === index}
              className={i === index ? "on" : ""}
              onMouseEnter={() => setIndex(i)}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(action);
              }}
            >
              {action.name}
              {action.keys && <kbd>{action.keys}</kbd>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
