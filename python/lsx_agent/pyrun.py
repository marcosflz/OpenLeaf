"""Scripts de Python que escribe el agente, ejecutados con uv.

El agente no comparte su intérprete con estos scripts: uv instala su propio Python y los
paquetes que pida el script en la carpeta de datos del agente (la primera vez descarga).
El script corre con la carpeta del proyecto como directorio de trabajo, así que lo que
genere (figuras, tablas) queda en la copia y pasa por la revisión de cambios.

No es un sandbox: tiene los permisos de la persona y acceso a la red. Por eso cada ejecución
la aprueba la persona viendo el script (``PermissionPolicy``), salvo que la haya permitido
para toda la conversación. El entorno del proceso no lleva las variables del agente (claves).
"""

from __future__ import annotations

import asyncio
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

PYTHON_VERSION = "3.12"
TIMEOUT = 300.0
MAX_OUTPUT_CHARS = 8000
MAX_PACKAGES = 12
# `paquete`, `paquete[extra]` y una restricción de versión sencilla.
PACKAGE = re.compile(
    r"^[A-Za-z0-9][A-Za-z0-9._-]{0,60}(\[[A-Za-z0-9,._-]{1,60}\])?"
    r"((==|>=|<=|~=|!=|<|>)[A-Za-z0-9.*+!-]{1,30})?$"
)
# Variables del sistema que necesitan Python y Windows; el resto (claves incluidas) no pasa.
KEEP_ENV = {
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "PATH",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "APPDATA",
    "PROGRAMDATA",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "OS",
    "HOME",
    "LANG",
}


def find_uv() -> str | None:
    """``LSX_UV``, el uv empaquetado (``agent/uv/uv.exe``) o el del PATH."""
    configured = os.environ.get("LSX_UV")
    if configured and Path(configured).is_file():
        return configured
    name = "uv.exe" if os.name == "nt" else "uv"
    bundled = Path(__file__).resolve().parent.parent / "uv" / name
    if bundled.is_file():
        return str(bundled)
    return shutil.which("uv")


def check_packages(packages: list[str]) -> list[str]:
    if len(packages) > MAX_PACKAGES:
        raise ValueError(f"como mucho {MAX_PACKAGES} paquetes")
    cleaned = [package.strip() for package in packages if package.strip()]
    for package in cleaned:
        if not PACKAGE.match(package):
            raise ValueError(f"nombre de paquete no válido: {package!r}")
    return cleaned


def environment(data_dir: Path) -> dict[str, str]:
    env = {key: value for key, value in os.environ.items() if key.upper() in KEEP_ENV}
    env.update(
        {
            "UV_CACHE_DIR": str(data_dir / "cache"),
            "UV_PYTHON_INSTALL_DIR": str(data_dir / "python"),
            "UV_PYTHON_PREFERENCE": "only-managed",
            "UV_NO_CONFIG": "1",
            "UV_NO_PROGRESS": "1",
            "PYTHONUTF8": "1",
            "PYTHONIOENCODING": "utf-8",
            "PYTHONDONTWRITEBYTECODE": "1",
            # Gráficas a archivo: no hay ventana que abrir.
            "MPLBACKEND": "Agg",
        }
    )
    return env


def _snapshot(root: Path) -> dict[str, tuple[int, int]]:
    files: dict[str, tuple[int, int]] = {}
    for path in root.rglob("*"):
        if path.is_file() and "__pycache__" not in path.parts:
            stat = path.stat()
            files[path.relative_to(root).as_posix()] = (stat.st_size, stat.st_mtime_ns)
    return files


def _kill_tree(pid: int) -> None:
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(pid)],
            capture_output=True,
            creationflags=0x08000000,
            check=False,
        )


async def run_script(
    root: Path, script: str, packages: list[str], data_dir: Path, timeout: float = TIMEOUT
) -> str:
    """Ejecuta ``script`` con ``uv run`` en ``root``. Devuelve código, salida y archivos nuevos."""
    uv = find_uv()
    if uv is None:
        raise FileNotFoundError("no está uv: OpenLeaf no puede ejecutar Python en este equipo")
    packages = check_packages(packages)
    data_dir.mkdir(parents=True, exist_ok=True)
    before = _snapshot(root)
    with tempfile.TemporaryDirectory(prefix="script-", dir=data_dir) as folder:
        path = Path(folder) / "script.py"
        path.write_text(script, encoding="utf-8")
        args = [uv, "run", "--no-project", "--quiet", "--python", PYTHON_VERSION]
        for package in packages:
            args += ["--with", package]
        args.append(str(path))
        kwargs: dict[str, object] = {}
        if os.name == "nt":
            kwargs["creationflags"] = 0x08000000  # CREATE_NO_WINDOW
        process = await asyncio.create_subprocess_exec(
            *args,
            cwd=str(root),
            env=environment(data_dir),
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
            **kwargs,  # type: ignore[arg-type]
        )
        try:
            output, _ = await asyncio.wait_for(process.communicate(), timeout)
        except (TimeoutError, asyncio.CancelledError) as error:
            _kill_tree(process.pid)
            process.kill()
            await process.wait()
            if isinstance(error, asyncio.CancelledError):
                raise
            return f"El script superó {timeout:g} s y se detuvo."
    text = output.decode("utf-8", errors="replace").replace("\r\n", "\n")
    if len(text) > MAX_OUTPUT_CHARS:
        text = "[…]\n" + text[-MAX_OUTPUT_CHARS:]
    after = _snapshot(root)
    created = sorted(name for name in after if name not in before)
    changed = sorted(name for name in after if name in before and after[name] != before[name])
    report = [f"exit {process.returncode}", text.strip() or "(sin salida)"]
    if created:
        report.append("Archivos nuevos: " + ", ".join(created))
    if changed:
        report.append("Archivos cambiados: " + ", ".join(changed))
    return "\n".join(report)
