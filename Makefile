# OpenLeaf — atajos de desarrollo y release (Windows + PowerShell)
#
#   make help          lista los comandos
#   make agent         monta agent/ (Python embebido + nas-adk + lsx_agent)
#   make build         compila la app en release
#   make dist          monta dist/openleaf (sin tex; el instalador baja TinyTeX)
#   make installer     compila dist/OpenLeaf-Setup.exe
#   make release       installer + SHA-256
#   make gates         fmt + clippy + tests + OKF
#   make publish       crea la release en GitHub (requiere gh autenticado)
#
# Requisitos: Rust/MSVC, Inno Setup 6, PowerShell 7, uv y `make` (GnuWin32 o similar).

PWSH          ?= pwsh
CARGO         ?= cargo
TAG           ?= v0.4.0
SETUP         := dist/OpenLeaf-Setup.exe

.PHONY: help agent agent-dev build dist installer checksum release test test-agent fmt clippy kb gates clean run publish

help:
	@echo OpenLeaf - comandos:
	@echo   make agent       monta agent/ (Python embebido + nas-adk + lsx_agent)
	@echo   make agent-dev   entorno de desarrollo del agente (python/.venv con uv)
	@echo   make build       compila openleaf en release
	@echo   make dist        monta dist/openleaf (sin tex/)
	@echo   make installer   compila $(SETUP)
	@echo   make release     installer + SHA-256
	@echo   make gates       fmt + clippy + tests + OKF
	@echo   make test        cargo test --workspace + tests del agente
	@echo   make run         abre la app en desarrollo (antes, npm ci en apps/desktop)
	@echo   make clean       limpia target/ y dist/
	@echo   make publish     publica $(TAG) con gh (requiere auth)

agent:
	@$(PWSH) -NoProfile -File scripts/get-agent.ps1

agent-dev:
	@cd python && uv sync

build:
	@cd apps/desktop && npm ci && npm run build
	@$(CARGO) build --release -p openleaf-desktop --features custom-protocol

dist: build agent
	@$(CARGO) run -q -p xtask -- dist --no-tex --no-zip --clean

installer: dist
	@$(PWSH) -NoProfile -File installer/build.ps1 -SkipBuild

checksum: installer
	@$(PWSH) -NoProfile -Command "$$h=(Get-FileHash '$(SETUP)' -Algorithm SHA256).Hash.ToLower(); \"$$h  OpenLeaf-Setup.exe\" | Set-Content '$(SETUP).sha256'; Write-Host \"SHA-256: $$h\""

release: checksum
	@$(PWSH) -NoProfile -Command "Write-Host 'Listo: $(SETUP)' -ForegroundColor Green; Get-Item '$(SETUP)' | Select-Object FullName,Length,LastWriteTime"

test: test-agent
	@$(CARGO) test --workspace

test-agent:
	@cd python && uv run ruff check lsx_agent tests && uv run pytest -q

fmt:
	@$(CARGO) fmt --check

clippy:
	@$(CARGO) clippy --workspace --all-targets -- -D warnings

kb:
	@$(CARGO) run -q -p xtask -- kb check

gates: fmt clippy test kb
	@$(PWSH) -NoProfile -Command "Write-Host 'Gates verdes.' -ForegroundColor Green"

run:
	@cd apps/desktop && npm run tauri dev

clean:
	@$(CARGO) clean
	@$(PWSH) -NoProfile -Command "if (Test-Path dist) { Remove-Item -Recurse -Force dist }"

publish: release
	@gh release create $(TAG) "$(SETUP)" "$(SETUP).sha256" --title "OpenLeaf $(TAG)" --notes-file docs/release-notes.md
