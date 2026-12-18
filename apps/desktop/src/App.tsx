import {
  FluentProvider,
  Toast,
  Toaster,
  ToastTitle,
  useToastController,
} from "@fluentui/react-components";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { api, errorOf, type Opened } from "./api";
import { setPrefs, useDark, usePrefs } from "./prefs";
import { dark, light } from "./theme";
import { OptionsDialog } from "./ui/Dialogs";
import { DocumentScreen } from "./ui/DocumentScreen";
import { Home } from "./ui/Home";

export function App() {
  const isDark = useDark();
  const { darkPage, theme } = usePrefs();
  // Primera vez tras actualizar desde 0.3: se conserva su tema.
  useEffect(() => {
    void api.importedTheme().then((imported) => imported && setPrefs({ theme: imported }), () => undefined);
  }, []);
  useEffect(() => {
    const page = isDark && darkPage ? " dark-page" : "";
    document.documentElement.className = (isDark ? "dark" : "light") + page;
    // El fondo Mica sigue al tema de la ventana.
    void getCurrentWindow().setTheme(theme === "system" ? null : theme);
  }, [isDark, darkPage, theme]);
  return (
    <FluentProvider theme={isDark ? dark : light}>
      <Screens />
    </FluentProvider>
  );
}

function Screens() {
  const [opened, setOpened] = useState<{ key: number; data: Opened } | null>(null);
  const [starting, setStarting] = useState(true);
  const [options, setOptions] = useState(false);
  const { dispatchToast } = useToastController("app");

  useEffect(() => {
    void getCurrentWindow().setTitle(opened ? `${opened.data.info.name} - OpenLeaf` : "OpenLeaf");
  }, [opened]);

  const fail = (error: unknown) =>
    dispatchToast(
      <Toast>
        <ToastTitle>{errorOf(error).message}</ToastTitle>
      </Toast>,
      { intent: "error", timeout: 8000 },
    );
  // Sin datos, el documento ya estaba abierto en otra ventana, que pasa a primer plano.
  const show = (request: Promise<Opened | null>) =>
    request.then((data) => data && setOpened({ key: Date.now(), data }), fail);
  // La ventana nace oculta para no mostrar un destello sin estilos.
  useEffect(() => {
    void show(api.startup()).then(() => {
      setStarting(false);
      void getCurrentWindow().show();
    });
  }, []);
  const open = () =>
    api.pickDocument().then((path) => {
      if (path) void show(api.openPath(path));
    }, fail);

  return (
    <>
      {opened ? (
        <DocumentScreen
          key={opened.key}
          opened={opened.data}
          onClosed={() => setOpened(null)}
          onOptions={() => setOptions(true)}
        />
      ) : starting ? null : (
        <Home
          onCreate={(template) => void show(api.create(template))}
          onOpen={() => void open()}
          onRecent={(id) => void show(api.openRecent(id))}
          onOptions={() => setOptions(true)}
          onError={fail}
        />
      )}
      {options && <OptionsDialog onClose={() => setOptions(false)} />}
      <Toaster toasterId="app" position="bottom" />
    </>
  );
}
