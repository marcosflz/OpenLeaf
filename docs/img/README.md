# Capturas del README

Sin datos personales: usan el currículum inventado de `apps/desktop/e2e/cv.mjs` y el asistente
simulado.

| Archivo | Escena |
| --- | --- |
| `edicion.png` | Vista de edición |
| `codigo.png` | Vista Código: archivos, LaTeX y página |
| `asistente.png` | Cambios propuestos, en la página y en la lista |
| `hero-dark.png`, `problems.png` | Interfaz anterior (0.3); ya no salen en el README |

Se regeneran sobre la app compilada en release, desde `apps/desktop`:

```powershell
$env:OPENLEAF_EXE = "..\..\target\release\openleaf-desktop.exe"
node e2e/readme.mjs
```
