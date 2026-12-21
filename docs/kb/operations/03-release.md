---
id: kb/operations/release
title: Release: instalador, assets y verificación
status: stable
updated: 2026-12-21
source:
  - docs/release.md
  - installer/build.ps1
  - .github/workflows/installer.yml
  - docs/qa/reports/M3-instalador-local-2026-10-18.md
tags: [operaciones, release, instalador]
related: [kb/architecture/instalador, kb/operations/latex-bootstrap]
verified: true
---

# Release: instalador, assets y verificación

## Ruta rápida (instalador ligero en local)

Con `Makefile`:

```powershell
make agent     # descarga agent/opencode.exe v1.18.30 si falta
make release   # build release + dist + Setup.exe + SHA-256
make publish   # release $(TAG) en GitHub
```

Equivalente manual:

```powershell
Push-Location apps\desktop; npm ci; npm run build; Pop-Location
cargo build --release -p openleaf-desktop --features custom-protocol
cargo xtask dist --no-tex --no-zip --clean
pwsh installer\build.ps1 -SkipBuild
(Get-FileHash dist\OpenLeaf-Setup.exe -Algorithm SHA256).Hash.ToLower() |
  Set-Content dist\OpenLeaf-Setup.exe.sha256
```

Notas de release: `docs/release-notes.md`.

Publicar con `gh`:

```powershell
gh release create v0.4.0 dist\OpenLeaf-Setup.exe dist\OpenLeaf-Setup.exe.sha256 `
  --title "OpenLeaf 0.4.0" --notes-file docs\release-notes.md
```

## Contrato con el actualizador

Las versiones instaladas buscan la release nueva por sí solas. Para que la encuentren:

- tag `vX.Y.Z` exacto, mayor que el anterior y publicado como *latest* (ni borrador ni prerelease);
- asset con el nombre exacto `OpenLeaf-Setup.exe`;
- `version` de `Cargo.toml` igual al tag: si no, la app se ofrecería a sí misma sin parar.

La 0.3.1 y anteriores no tienen actualizador: pasan a la 0.4.0 ejecutando el instalador encima, sin desinstalar.

## Ruta CI

`.github/workflows/installer.yml` se dispara a mano o con un tag `v*`:

1. descarga `opencode-windows-x64.zip` de `OPENCODE_VERSION`;
2. compila release y monta `dist/openleaf` con `cargo xtask dist --no-tex --no-zip --clean`;
3. instala Inno Setup 6 con Chocolatey;
4. compila el `.iss` y publica `Setup.exe`, `.sha256`, `SHA256SUMS.txt` y `VERSION` como
   artifact.

## Verificación mínima de una release

- [ ] `Setup.exe` instala por usuario en `%LOCALAPPDATA%\OpenLeaf` sin UAC.
- [ ] Primer arranque: la app abre, crea `workspace/` y `config/`.
- [ ] Con el perfil nuevo: el instalador deja TeX o la app ofrece instalarlo (P2-INST-1).
- [ ] Un proyecto de plantilla compila y el PDF se ve.
- [ ] El chat responde y ve las 4 skills (`latex-beamer`, `latex-compilar-depurar`,
      `latex-matematicas`, `latex-tablas-figuras`).
- [ ] Reinstalar no toca `tex/`, `workspace/` ni `config/settings.json`.
- [ ] Desinstalar deja `workspace/` y `settings.json`; se lleva `logs/`.
- [ ] Ruta con espacios y acentos funciona.
- [ ] SHA-256 del asset descargado coincide con el local.

## Hechos de la release 0.1.0

- `LaTeX-Studio-Setup.exe`: 53,8 MB, SHA-256 `fe068434…5288c`, tag `v0.1.0`.
- Perfil ligero (sin `tex/`), probado con un *junction* a un TeX existente.
- El tag `v*` publica el artifact del workflow, no toca los assets de la release.
