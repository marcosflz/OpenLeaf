import { Button, Input, ToggleButton, Tooltip } from "@fluentui/react-components";
import { ChevronDown20Regular, ChevronUp20Regular, Dismiss20Regular } from "@fluentui/react-icons";
import {
  findNext,
  findPrev,
  getMatchHighlights,
  replaceAll,
  replaceNext,
  SearchQuery,
  setSearchState,
} from "prosemirror-search";
import { type Command, TextSelection } from "prosemirror-state";
import { type ReactElement, useEffect, useState } from "react";
import type { PageEditor } from "../editor/editor";
import { plural } from "./format";

interface Props {
  editor: PageEditor;
  replace: boolean;
  initial: string;
  onClose(): void;
}

export function FindBar({ editor, replace, initial, onClose }: Props) {
  const [text, setText] = useState(initial);
  const [other, setOther] = useState("");
  const [count, setCount] = useState(0);
  const [current, setCurrent] = useState(0);
  const [caseSensitive, setCase] = useState(false);
  const [wholeWord, setWhole] = useState(false);

  const refresh = () => {
    const { state } = editor.view;
    const found = getMatchHighlights(state).find();
    setCount(found.length);
    const at = found.findIndex((match) => match.from === state.selection.from && match.to === state.selection.to);
    setCurrent(at + 1);
  };
  // Sin `editor.run`: el foco se queda en el cuadro de búsqueda.
  const run = (command: Command) => {
    command(editor.view.state, editor.view.dispatch, editor.view);
    refresh();
  };

  useEffect(() => {
    const query = new SearchQuery({ search: text, replace: other, literal: true, caseSensitive, wholeWord });
    editor.view.dispatch(setSearchState(editor.view.state.tr, query));
    refresh();
  }, [text, other, caseSensitive, wholeWord]);

  useEffect(
    () => () => {
      if (editor.view.isDestroyed) return;
      const { state } = editor.view;
      const tr = state.tr.setSelection(TextSelection.create(state.doc, state.selection.from));
      editor.view.dispatch(setSearchState(tr, new SearchQuery({ search: "" })));
      editor.view.focus();
    },
    [],
  );

  const button = (label: string, icon: ReactElement, onClick: () => void, disabled = false) => (
    <Tooltip content={label} relationship="label">
      <Button appearance="subtle" icon={icon} disabled={disabled} onClick={onClick} />
    </Tooltip>
  );

  return (
    <div
      className="find-bar"
      role="search"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <div>
        <Input
          autoFocus
          placeholder="Buscar en el documento"
          aria-label="Buscar en el documento"
          value={text}
          onChange={(_, data) => setText(data.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") run(event.shiftKey ? findPrev : findNext);
          }}
        />
        <span className="muted count">
          {text &&
            (current ? `${current} de ${count}` : count ? plural(count, "resultado", "resultados") : "Sin resultados")}
        </span>
        <Tooltip content="Coincidir mayúsculas y minúsculas" relationship="label">
          <ToggleButton
            appearance="subtle"
            className="find-option"
            checked={caseSensitive}
            onClick={() => setCase(!caseSensitive)}
          >
            Aa
          </ToggleButton>
        </Tooltip>
        <Tooltip content="Solo palabras completas" relationship="label">
          <ToggleButton
            appearance="subtle"
            className="find-option whole"
            checked={wholeWord}
            onClick={() => setWhole(!wholeWord)}
          >
            ab
          </ToggleButton>
        </Tooltip>
        {button("Anterior", <ChevronUp20Regular />, () => run(findPrev), !count)}
        {button("Siguiente", <ChevronDown20Regular />, () => run(findNext), !count)}
        {button("Cerrar", <Dismiss20Regular />, onClose)}
      </div>
      {replace && (
        <div>
          <Input
            placeholder="Reemplazar con"
            aria-label="Reemplazar con"
            value={other}
            onChange={(_, data) => setOther(data.value)}
          />
          <Button disabled={!count} onClick={() => run(replaceNext)}>
            Reemplazar
          </Button>
          <Button disabled={!count} onClick={() => run(replaceAll)}>
            Todo
          </Button>
        </div>
      )}
    </div>
  );
}
