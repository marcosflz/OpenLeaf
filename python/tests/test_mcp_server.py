from __future__ import annotations

from pathlib import Path

import pypdfium2
import pytest
from mcp.shared.memory import create_connected_server_and_client_session as connect

from lsx_agent.mcp_server import create_server


@pytest.fixture
def root(tmp_path: Path) -> Path:
    folder = tmp_path / "documento"
    folder.mkdir()
    (folder / "main.tex").write_text("\\documentclass{article}\n", encoding="utf-8")
    pdf = pypdfium2.PdfDocument.new()
    pdf.new_page(200, 300)
    pdf.save(folder / "modelo.pdf")
    return folder


async def test_offers_only_what_other_agents_lack(root: Path, tmp_path: Path) -> None:
    async with connect(create_server(root, None, tmp_path / "datos")) as client:
        started = await client.initialize()
        assert "check_page" in (started.instructions or "")
        names = {tool.name for tool in (await client.list_tools()).tools}
        assert {"compile", "view_page", "view_pdf", "skill", "python"} <= names
        assert not names & {"read", "edit", "write", "list", "search"}


async def test_images_and_errors_reach_the_client(root: Path, tmp_path: Path) -> None:
    async with connect(create_server(root, None, tmp_path / "datos")) as client:
        seen = await client.call_tool("view_pdf", {"path": "modelo.pdf"})
        assert [block.type for block in seen.content] == ["text", "image"]
        escape = await client.call_tool("view_pdf", {"path": "../otro.pdf"})
        assert escape.isError and "sale del proyecto" in escape.content[0].text
        assert (await client.call_tool("view_pdf", {"page": 1})).isError
