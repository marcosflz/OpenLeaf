import { Menu, MenuDivider, MenuItem, MenuList, MenuPopover, type PositioningVirtualElement } from "@fluentui/react-components";
import { ClipboardPaste20Regular, Code20Regular, Copy20Regular, Cut20Regular } from "@fluentui/react-icons";
import { useMemo } from "react";
import type { PageEditor } from "../editor/editor";

interface Props {
  x: number;
  y: number;
  editor: PageEditor;
  onCode(): void;
  onError(error: unknown): void;
  onClose(): void;
}

/** Menú contextual de la página. */
export function PageMenu({ x, y, editor, onCode, onError, onClose }: Props) {
  const target = useMemo<PositioningVirtualElement>(
    () => ({ getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }),
    [x, y],
  );
  const empty = editor.view.state.selection.empty;
  const pick = (action: () => void) => () => {
    onClose();
    editor.view.focus();
    action();
  };
  return (
    <Menu
      open
      hasIcons
      positioning={{ target, position: "below", align: "start" }}
      onOpenChange={(_, data) => {
        if (data.open) return;
        onClose();
        editor.view.focus();
      }}
    >
      <MenuPopover className="page-menu">
        <MenuList aria-label="Página">
          <MenuItem icon={<Cut20Regular />} secondaryContent="Ctrl+X" disabled={empty} onClick={pick(() => document.execCommand("cut"))}>
            Cortar
          </MenuItem>
          <MenuItem icon={<Copy20Regular />} secondaryContent="Ctrl+C" disabled={empty} onClick={pick(() => document.execCommand("copy"))}>
            Copiar
          </MenuItem>
          <MenuItem icon={<ClipboardPaste20Regular />} secondaryContent="Ctrl+V" onClick={pick(() => void editor.paste(false).catch(onError))}>
            Pegar
          </MenuItem>
          <MenuDivider />
          <MenuItem icon={<Code20Regular />} onClick={pick(onCode)}>
            Ver en código
          </MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}
