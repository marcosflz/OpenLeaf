// Lanza la app real con datos aislados y se conecta a su WebView2.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const root = resolve(import.meta.dirname, "../../..");

export function sandbox() {
  const home = mkdtempSync(join(tmpdir(), "openleaf-e2e-"));
  const documents = join(home, "Mis documentos ñ");
  mkdirSync(documents);
  const clean = async () => {
    // WebView2 tarda unos segundos en soltar su perfil tras cerrar la ventana.
    for (let i = 0; i < 40; i++) {
      try {
        return rmSync(home, { recursive: true, force: true });
      } catch {
        await new Promise((done) => setTimeout(done, 250));
      }
    }
    console.warn("Queda una carpeta temporal:", home);
  };
  return { home, documents, clean };
}

/** `file` se pasa como argumento, igual que «Abrir con» en el Explorador. */
export async function launch({ home, documents }, { theme = "light", port = 9333, file } = {}) {
  const exe = process.env.OPENLEAF_EXE ?? join(root, "target/debug/openleaf-desktop.exe");
  const child = spawn(exe, file ? [file] : [], {
    stdio: "inherit",
    env: {
      ...process.env,
      OPENLEAF_DATA: join(home, "datos"),
      OPENLEAF_DOCUMENTS: documents,
      WEBVIEW2_USER_DATA_FOLDER: join(home, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    },
  });
  const exited = new Promise((done) => child.once("exit", done));
  let browser;
  for (let i = 0; !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
        noDefaults: true, // Sin esto Playwright fuerza el tema claro en la página.
      });
    } catch (error) {
      if (i > 60 || child.exitCode !== null) throw error;
      await new Promise((done) => setTimeout(done, 250));
    }
  }
  const page = browser.contexts()[0].pages()[0];
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  const ready = () => page.locator(".home-main, .page-text").first().waitFor();
  await ready();
  // `theme: null` deja el tema que elija la app (p. ej. el importado de 0.3).
  if (theme) {
    await page.evaluate((theme) => {
      const prefs = JSON.parse(localStorage.getItem("openleaf.prefs") ?? "{}");
      localStorage.setItem("openleaf.prefs", JSON.stringify({ ...prefs, theme }));
    }, theme);
    await page.reload();
    await ready();
  }
  const invoke = (target, command, args) =>
    target.evaluate(([command, args]) => window.__TAURI_INTERNALS__.invoke(command, args), [command, args]);
  return {
    page,
    context: browser.contexts()[0],
    invoke,
    /** Abre un archivo sin pasar por el cuadro de Windows. */
    async open(path) {
      await invoke(page, "open_path", { path });
      await page.reload();
      await page.locator(".page-text").waitFor();
    },
    errors,
    pid: child.pid,
    /** Cierra como una persona: con el botón de la ventana. */
    async close() {
      await page.getByRole("button", { name: "Cerrar", exact: true }).first().click();
      const ok = await Promise.race([
        exited.then(() => true),
        new Promise((done) => setTimeout(() => done(false), 8000)),
      ]);
      if (!ok) child.kill();
      return ok;
    },
    kill: () => (child.kill(), exited),
  };
}
