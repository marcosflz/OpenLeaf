"""Cómo ve la persona el documento en la página de edición.

``view_page`` enseña el PDF, donde todo lo que compila se ve bien. La página de edición solo
deja escribir sobre lo que entiende; lo demás lo enseña como código. La aplicación hace ese
análisis (``openleaf-desktop --inspect``) y aquí se cuenta al modelo para que lo corrija.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from typing import Any

VARIABLE = "OPENLEAF_INSPECT"
MAX_ITEMS = 12


def available() -> bool:
    return Path(os.environ.get(VARIABLE, "")).is_file()


def inspect(file: Path) -> dict[str, Any] | None:
    """Análisis de un ``.tex`` completo; ``None`` si no se puede hacer o no es un documento."""
    if not available():
        return None
    try:
        done = subprocess.run(
            [os.environ[VARIABLE], "--inspect", str(file)],
            capture_output=True,
            timeout=20,
            check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        found = json.loads(done.stdout.decode("utf-8"))
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    return found if isinstance(found, dict) and "protected" in found else None


def describe(found: dict[str, Any]) -> str:
    """El análisis en palabras, con lo que hay que cambiar."""
    items = found["protected"]
    if not items:
        return (
            f"Página de edición: los {found['editable']} textos se editan; nada sale como código."
        )
    blocks = sum(not item["inline"] for item in items)
    head = (
        f"Página de edición: {found['editable']} textos se editan, pero la persona verá como "
        f"código {blocks} bloques y {len(items) - blocks} fragmentos dentro del texto:"
    )
    lines = [head]
    for item in items[:MAX_ITEMS]:
        where = (
            f"línea {item['line']}"
            if item["line"] == item["end"]
            else f"líneas {item['line']}–{item['end']}"
        )
        latex = " ".join(item["latex"].split())[:90]
        lines.append(f"- {where}: `{latex}` — {item['why']}")
    if len(items) > MAX_ITEMS:
        lines.append(f"- … y {len(items) - MAX_ITEMS} más")
    lines.append("Reescribe lo que hayas puesto tú para que se pueda editar (ver las reglas).")
    return "\n".join(lines)


def note(file: Path) -> str:
    """Aviso para el resultado de una escritura; vacío si no hay nada que decir."""
    if file.suffix.lower() != ".tex":
        return ""
    found = inspect(file)
    return describe(found) if found else ""
