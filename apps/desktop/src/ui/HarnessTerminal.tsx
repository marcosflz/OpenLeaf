// Terminal del panel del asistente: Claude Code, Codex, OpenCode o una consola, sobre la copia
// del documento. El programa vive en Rust: al cerrar el panel sigue, y al abrirlo se repinta.
import { Button } from "@fluentui/react-components";
import { listen } from "@tauri-apps/api/event";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { api, type Program, type TerminalChunk } from "../api";
import { useDark } from "../prefs";
import { attachmentName } from "./AssistantPane";

interface Props {
  id: string;
  program: Program;
  onError(error: unknown): void;
}

const THEMES = {
  dark: { background: "#1e1e1e", foreground: "#e6e6e6", cursor: "#e6e6e6", selectionBackground: "#3a5f8a" },
  // Los colores claros de serie no se leen sobre blanco.
  light: {
    background: "#ffffff", foreground: "#1f1f1f", cursor: "#1f1f1f", selectionBackground: "#b5d5ff",
    black: "#1f1f1f", red: "#c50f1f", green: "#0e700e", yellow: "#8a6100", blue: "#0f5cb5", magenta: "#881798", cyan: "#0b6a78", white: "#5c5c5c",
    brightBlack: "#6b6b6b", brightRed: "#d13438", brightGreen: "#107c10", brightYellow: "#8f6a00", brightBlue: "#0f6cbd", brightMagenta: "#9a1fae", brightCyan: "#0d7685", brightWhite: "#3b3b3b",
  },
};

export function HarnessTerminal({ id, program, onError }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const [running, setRunning] = useState(true);
  const [turn, setTurn] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dark = useDark();
  const theme = THEMES[dark ? "dark" : "light"];

  useEffect(() => {
    const screen = new Terminal({
      fontFamily: '"Cascadia Mono", Consolas, monospace',
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      minimumContrastRatio: 4.5,
      theme,
    });
    const fit = new FitAddon();
    screen.loadAddon(fit);
    screen.open(host.current!);
    fit.fit();
    terminal.current = screen;
    let alive = true;
    /** Al repintar, el terminal contestaría otra vez a las preguntas que hizo el programa. */
    let muted = true;
    let end: number | null = null;
    const early: TerminalChunk[] = [];
    const paint = (chunk: TerminalChunk) => {
      const skip = Math.max(0, (end ?? 0) - chunk.at);
      if (skip < chunk.bytes.length) screen.write(new Uint8Array(chunk.bytes.slice(skip)));
      if (!chunk.running) setRunning(false);
    };

    // Las teclas van en fila: cada orden a Rust puede acabar antes que la anterior.
    let sending = Promise.resolve();
    const typed = screen.onData((text) => {
      if (muted) return;
      sending = sending.then(() => api.harnessWrite(id, program.id, text)).catch(onError);
    });
    const resized = screen.onResize(({ cols, rows }) => {
      if (end !== null) void api.harnessResize(id, program.id, cols, rows).catch(onError);
    });
    const watcher = new ResizeObserver(() => fit.fit());
    watcher.observe(host.current!);
    screen.attachCustomKeyEventHandler((event) => {
      const key = event.key.toLowerCase();
      if (!event.ctrlKey || event.altKey) return true;
      // Con algo seleccionado Ctrl+C copia; sin nada, interrumpe, como en Windows Terminal.
      if (key === "c" && screen.hasSelection()) {
        if (event.type === "keydown") {
          void navigator.clipboard.writeText(screen.getSelection());
          screen.clearSelection();
          event.preventDefault();
        }
        return false;
      }
      // El navegador pega: llega como evento `paste`.
      return key !== "v";
    });

    const listening = listen<TerminalChunk>("terminal", ({ payload }) => {
      if (!alive || payload.program !== program.id) return;
      if (end === null) early.push(payload);
      else paint(payload);
    });
    void listening
      .then(() => api.harnessOpen(id, program.id, screen.cols, screen.rows, turn > 0))
      .then((opened) => {
        if (!alive) return;
        end = opened.end;
        setRunning(opened.running);
        if (opened.fresh) muted = false;
        screen.write(new Uint8Array(opened.bytes), () => (muted = false));
        early.forEach(paint);
        screen.focus();
      })
      .catch((error) => {
        if (!alive) return;
        setRunning(false);
        onError(error);
      });
    return () => {
      alive = false;
      void listening.then((stop) => stop());
      watcher.disconnect();
      typed.dispose();
      resized.dispose();
      screen.dispose();
      terminal.current = null;
    };
  }, [id, program.id, turn]);

  useEffect(() => {
    if (terminal.current) terminal.current.options.theme = theme;
  }, [dark]);

  /** Guarda los archivos en la copia y escribe su ruta, como al soltarlos en una consola. */
  const attach = async (files: File[]) => {
    try {
      for (const file of files) {
        const name = await api.assistantAttach(id, file, attachmentName(file));
        terminal.current?.paste(`adjuntos/${name} `);
      }
      terminal.current?.focus();
    } catch (error) {
      onError(error);
    }
  };

  return (
    <section
      className={`terminal ${dragging ? "dropping" : ""}`}
      aria-label={program.name}
      onPasteCapture={(event) => {
        const files = [...event.clipboardData.files];
        if (!files.length) return;
        event.preventDefault();
        event.stopPropagation();
        void attach(files);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        void attach([...event.dataTransfer.files]);
      }}
    >
      <div className="terminal-screen" ref={host} style={{ ["--term" as string]: theme.background }} />
      {running ? (
        <p className="muted terminal-hint">
          Trabaja sobre una copia: sus cambios se revisan en la página. Arrastra o pega archivos para dárselos.
        </p>
      ) : (
        <div className="terminal-ended">
          <span className="muted">{program.name} ha terminado.</span>
          <Button size="small" onClick={() => setTurn(turn + 1)}>
            Abrir otra vez
          </Button>
        </div>
      )}
    </section>
  );
}
