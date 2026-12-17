import {
  Dismiss16Regular,
  Maximize16Regular,
  SquareMultiple16Regular,
  Subtract16Regular,
} from "@fluentui/react-icons";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";

/** Minimizar, maximizar y cerrar. Windows gestiona el de maximizar (ver `snap.rs`). */
export function WindowButtons() {
  const [maximized, setMaximized] = useState(false);
  const [hover, setHover] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const current = getCurrentWebviewWindow();

  useEffect(() => {
    const place = () => {
      const rect = button.current?.getBoundingClientRect();
      if (rect) void api.placeMaximize([rect.x, rect.y, rect.width, rect.height]);
      void current.isMaximized().then(setMaximized);
    };
    place();
    window.addEventListener("resize", place);
    const stop = current.listen<boolean>("maximize-hover", (event) => setHover(event.payload));
    return () => {
      window.removeEventListener("resize", place);
      void stop.then((unlisten) => unlisten());
    };
  }, []);

  return (
    <div className="window-buttons">
      <button type="button" aria-label="Minimizar" onClick={() => void current.minimize()}>
        <Subtract16Regular />
      </button>
      <button
        ref={button}
        type="button"
        className={hover ? "hover" : ""}
        aria-label={maximized ? "Restaurar" : "Maximizar"}
        onClick={() => void current.toggleMaximize()}
      >
        {maximized ? <SquareMultiple16Regular /> : <Maximize16Regular />}
      </button>
      <button
        type="button"
        className="close"
        aria-label="Cerrar"
        onClick={() => void current.close()}
      >
        <Dismiss16Regular />
      </button>
    </div>
  );
}
