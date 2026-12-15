# OpenLeaf 0.3.2

LaTeX Studio pasa a llamarse **OpenLeaf**. Instalador para Windows (por usuario, sin UAC) del IDE
LaTeX nativo y portable. El motor LaTeX (TinyTeX-1) se descarga al instalar.

## Lo nuevo

- **Actualizaciones desde la app**: al arrancar, OpenLeaf mira si hay una versión nueva en GitHub
  y te avisa en la barra inferior. Con un clic la descarga, comprueba que está íntegra, la instala
  y vuelve a abrirse. También en Ayuda → «Buscar actualizaciones…».
- Se puede desactivar en Ajustes → Avanzado. Nada se instala sin tu confirmación.
- **Nuevo nombre** en el programa, el instalador y los accesos directos.

## Actualizar desde LaTeX Studio

- Ejecuta este instalador encima: reconoce la versión anterior y la actualiza en la misma carpeta.
  A partir de aquí, las siguientes se instalan desde la propia app.
- Tus proyectos (`workspace\`), ajustes (`config\`) y motor LaTeX (`tex\`) no se tocan.

## Requisitos

- Windows 10/11 x64.
- Conexión a internet en la instalación si no tienes un TeX Live en `tex\`.
- Para el chat: al menos un proveedor con clave, la suscripción de Claude con el CLI `claude`
  autenticado, o tu cuenta de ChatGPT.

## Verificación

- SHA-256 del instalador en `OpenLeaf-Setup.exe.sha256`.

## Limitaciones conocidas

- El instalador no está firmado: SmartScreen puede avisar al ejecutarlo a mano.
- El inicio de sesión de ChatGPT usa el puerto local 1455. Si otra app lo ocupa, ciérrala y
  vuelve a intentarlo.
