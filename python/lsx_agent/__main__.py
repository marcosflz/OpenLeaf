"""Punto de entrada del agente.

    python -P -s -m lsx_agent --data-dir <dir> [--secrets <json>] [--skills <dir>] [--log <file>]
    python -P -s -m lsx_agent --probe <proveedor/modelo> --data-dir <dir> [--secrets <json>]
    python -P -s -m lsx_agent --list-models <proveedor> --data-dir <dir> [--secrets <json>]
    python -P -s -m lsx_agent --mcp <carpeta> --data-dir <dir> [--skills <dir>]

Sin ``--probe`` sirve el protocolo NDJSON por stdio. Con ``--probe`` hace una
petición mínima al modelo e imprime ``{"ok": true, "text": ...}`` o
``{"ok": false, "error": ...}`` (botón «Probar» de Ajustes › IA). Con
``--list-models`` imprime el catálogo del proveedor, ``{"ok": true, "models":
[{"id", "name"}]}``, para elegir los modelos activos. Con ``--mcp`` ofrece las herramientas
sobre esa carpeta a otros agentes (ver ``mcp_server``).
"""

from __future__ import annotations

import argparse
import asyncio
import importlib.util
import json
import site
import sys
from pathlib import Path

from .protocol import Transport
from .providers import Secrets, build_model, list_models
from .server import AgentServer, configure_logging


async def probe(target: str, secrets: Secrets) -> dict[str, object]:
    from nas.adk.models.base_llm import LlmRequest

    provider, _, model_id = target.partition("/")
    try:
        model = build_model(provider, model_id, secrets)
    except Exception as error:  # noqa: BLE001 — se informa a la UI
        return {"ok": False, "error": str(error)}
    try:
        response = await asyncio.wait_for(
            model.generate_content_async(
                LlmRequest(
                    model=model.model,
                    messages=[{"role": "user", "content": "Responde solo con la palabra: OK"}],
                    max_tokens=16,
                )
            ),
            timeout=80,
        )
        return {"ok": True, "text": (response.content or "").strip()[:200]}
    except Exception as error:  # noqa: BLE001
        return {"ok": False, "error": f"{type(error).__name__}: {error}"[:400]}
    finally:
        await model.aclose()


def _load_pywin32() -> None:
    """``mcp`` usa pywin32, que se activa con un ``.pth``. Python solo los lee en sus propias
    carpetas, y en la aplicación empaquetada las librerías llegan por ``PYTHONPATH``."""
    if sys.platform != "win32" or importlib.util.find_spec("pywintypes"):
        return
    for folder in list(sys.path):
        if (Path(folder) / "pywin32.pth").is_file():
            site.addsitedir(folder)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="lsx_agent", description="Agente LaTeX de OpenLeaf")
    parser.add_argument("--data-dir", type=Path, required=True, help="sesiones y checkpoints")
    parser.add_argument("--secrets", type=Path, default=None, help="config/secrets/ai.json")
    parser.add_argument("--skills", type=Path, default=None, help="assets/skills")
    parser.add_argument("--log", type=Path, default=None, help="archivo de log (o stderr)")
    parser.add_argument("--probe", default=None, help="prueba proveedor/modelo y termina")
    parser.add_argument("--list-models", default=None, help="lista los modelos de un proveedor")
    parser.add_argument(
        "--chatgpt-login", action="store_true", help="vincula el plan de ChatGPT (navegador)"
    )
    parser.add_argument("--chatgpt-logout", action="store_true", help="desvincula ChatGPT")
    parser.add_argument("--mcp", type=Path, default=None, help="sirve MCP sobre esa carpeta")
    args = parser.parse_args(argv)

    if args.mcp:
        _load_pywin32()
        from .mcp_server import serve

        serve(args.mcp, args.skills, args.data_dir)
        return 0

    if args.list_models:
        result = list_models(args.list_models, Secrets(args.secrets))
        sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
        return 0

    if args.chatgpt_login or args.chatgpt_logout:
        from . import chatgpt

        secrets = Secrets(args.secrets)
        try:
            result = chatgpt.login(secrets) if args.chatgpt_login else chatgpt.logout(secrets)
        except chatgpt.ChatGptError as error:
            result = {"ok": False, "error": str(error)}
        sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
        return 0

    if args.probe:
        result = asyncio.run(probe(args.probe, Secrets(args.secrets)))
        sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
        return 0  # el resultado viaja en el JSON; un código ≠ 0 sería un fallo del proceso

    configure_logging(args.log)
    if sys.platform == "win32":
        # stdout binario sin traducción de saltos: el protocolo es NDJSON con \n.
        import msvcrt
        import os

        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    server = AgentServer(
        Transport(),
        data_dir=args.data_dir,
        secrets=Secrets(args.secrets),
        skills_dir=args.skills,
    )
    try:
        asyncio.run(server.serve())
    except KeyboardInterrupt:
        return 130
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
