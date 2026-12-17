import {
  Menu,
  MenuDivider,
  MenuItem,
  MenuList,
  MenuPopover,
  type PositioningVirtualElement,
} from "@fluentui/react-components";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { MistakeMenu } from "../editor/editor";

interface Props {
  menu: MistakeMenu;
  language: string;
  /** Sustituye la falta; vacío la borra. */
  onPick(text: string): void;
  onIgnore(): void;
  onLearn(): void;
  onClose(): void;
}

/** Sugerencias para una falta de ortografía, como el menú contextual de Word. */
export function MistakeMenuView({ menu, language, onPick, onIgnore, onLearn, onClose }: Props) {
  const [suggestions, setSuggestions] = useState<string[] | null>(null);
  useEffect(() => {
    if (menu.repeated) return;
    let current = true;
    api
      .spellSuggest(language, menu.word)
      .then((found) => current && setSuggestions(found))
      .catch(() => current && setSuggestions([]));
    return () => {
      current = false;
    };
  }, [menu, language]);
  const target = useMemo<PositioningVirtualElement>(
    () => ({ getBoundingClientRect: () => new DOMRect(menu.x, menu.y, 0, 0) }),
    [menu],
  );
  const pick = (action: () => void) => () => {
    action();
    onClose();
  };
  return (
    <Menu
      open
      positioning={{ target, position: "below", align: "start" }}
      onOpenChange={(_, data) => !data.open && onClose()}
    >
      <MenuPopover className="mistake-menu">
        <MenuList aria-label={`Ortografía: ${menu.word}`}>
          {menu.repeated ? (
            <MenuItem onClick={pick(() => onPick(""))}>Eliminar la palabra repetida</MenuItem>
          ) : suggestions === null ? (
            <MenuItem disabled>Buscando sugerencias…</MenuItem>
          ) : suggestions.length ? (
            suggestions.map((word) => (
              <MenuItem key={word} className="suggestion" onClick={pick(() => onPick(word))}>
                {word}
              </MenuItem>
            ))
          ) : (
            <MenuItem disabled>Sin sugerencias</MenuItem>
          )}
          <MenuDivider />
          <MenuItem onClick={pick(onIgnore)}>Omitir todo</MenuItem>
          {!menu.repeated && <MenuItem onClick={pick(onLearn)}>Agregar al diccionario</MenuItem>}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}
