"""Las herramientas de OpenLeaf para otros agentes (Claude Code, Codex, OpenCode…) por MCP.

Es la misma ``build_tools`` que usa el agente propio, servida por stdio y limitada a una
carpeta. No se ofrecen las de leer, buscar y editar archivos: esos programas traen las suyas,
con sus propios permisos, y repetirlas solo los confunde. Quien aprueba cada llamada es el
programa que se conecta.

La aplicación lo arranca con ``openleaf-desktop --mcp <carpeta>``, que pone el LaTeX, las
guías y el análisis de la página.
"""

from __future__ import annotations

import json
from contextvars import ContextVar
from pathlib import Path
from typing import Any

import anyio
import jsonschema
from mcp.server.lowlevel import Server
from mcp.server.stdio import stdio_server
from mcp.types import ContentBlock, ImageContent, TextContent, Tool, ToolAnnotations

from .prompts import EDITABLE
from .tools import READ_ONLY_TOOLS, Workspace, build_tools

# Lo que estos programas ya hacen con sus propias herramientas.
OWN_TOOLS = {"list", "read", "search", "edit", "write"}

INSTRUCTIONS = f"""Herramientas de OpenLeaf, el procesador de textos sobre LaTeX donde la persona
tiene abierto el documento de esta carpeta.

La carpeta es una copia de trabajo. Edita los archivos con tus propias herramientas: OpenLeaf
detecta los cambios y la persona los revisa en la página antes de que entren en su documento.
No hace falta git ni guardar nada más. Si la persona cambia el documento, la copia se
actualiza sola: vuelve a leer un archivo antes de editarlo. Los archivos que adjunta están en
adjuntos/.

- check_page: qué podrá editar la persona sobre la página y qué verá como código. El PDF no lo
  muestra: llámala después de cada cambio en un .tex y corrige lo que señale de lo tuyo.
- view_page: compila y te enseña las páginas como imágenes. Úsala para comprobar el diseño.
- view_pdf: páginas de otro PDF de la carpeta (p. ej. un modelo que imitar).
- compile, log: errores con archivo:línea y registro. kpsewhich, tlmgr_install: paquetes.
- skill: guías de LaTeX. python: scripts con paquetes de PyPI, para gráficas o tablas.

Responde en el idioma de la persona. Cambios mínimos, salvo que pida un rediseño.

{EDITABLE}"""


def create_server(root: Path, skills_dir: Path | None, data_dir: Path) -> Server:
    """Servidor MCP con las herramientas limitadas a ``root``."""
    # Las imágenes que muestra una herramienta, por llamada: varias pueden ir a la vez.
    shown: ContextVar[list[dict[str, str]]] = ContextVar("shown")

    def show(images: list[dict[str, str]]) -> str:
        shown.get().extend(images)
        return ""

    tools = {
        tool.name: tool
        for tool in build_tools(
            Workspace(root, skills_dir=skills_dir), show=show, python_dir=data_dir / "python"
        )
        if tool.name not in OWN_TOOLS
    }
    server: Server = Server("openleaf", instructions=INSTRUCTIONS)

    def schema(name: str) -> dict[str, Any]:
        return tools[name].to_llm_tool()["function"]["parameters"]

    @server.list_tools()
    async def list_tools() -> list[Tool]:
        return [
            Tool(
                name=name,
                description=tool.description,
                inputSchema=schema(name),
                annotations=ToolAnnotations(readOnlyHint=name in READ_ONLY_TOOLS),
            )
            for name, tool in tools.items()
        ]

    # Un error (argumentos no válidos, una herramienta que falla) vuelve al modelo como texto.
    @server.call_tool(validate_input=False)
    async def call_tool(name: str, arguments: dict[str, Any]) -> list[ContentBlock]:
        if name not in tools:
            raise ValueError(f"herramienta desconocida: {name}")
        jsonschema.validate(arguments, schema(name))
        images: list[dict[str, str]] = []
        shown.set(images)
        result = await tools[name].run_async(**arguments)
        text = result if isinstance(result, str) else json.dumps(result, ensure_ascii=False)
        return [
            TextContent(type="text", text=text),
            *(
                ImageContent(type="image", data=image["data"], mimeType=image["media_type"])
                for image in images
            ),
        ]

    return server


def serve(root: Path, skills_dir: Path | None, data_dir: Path) -> None:
    server = create_server(root, skills_dir, data_dir)

    async def run() -> None:
        async with stdio_server() as (reader, writer):
            await server.run(reader, writer, server.create_initialization_options())

    anyio.run(run)
