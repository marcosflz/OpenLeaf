"""Lo que ve el modelo: PDF, páginas que muestran las tools, Python con uv y la CLI de Claude."""

from __future__ import annotations

import base64
import json
import shutil
from pathlib import Path
from typing import Any

import pytest
from conftest import Harness, ScriptedLlm, call, say
from nas.adk.models.base_llm import LlmRequest, ModelCapabilities

from lsx_agent import pyrun, vision
from lsx_agent.tools import Workspace, build_tools


def make_pdf(path: Path, pages: list[str]) -> None:
    """PDF mínimo con una línea de texto (Helvetica) por página."""
    objects: list[str] = ["<< /Type /Catalog /Pages 2 0 R >>"]
    kids = " ".join(f"{4 + 2 * i} 0 R" for i in range(len(pages)))
    objects.append(f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>")
    objects.append("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    for i, text in enumerate(pages):
        stream = f"BT /F1 24 Tf 72 700 Td ({text}) Tj ET"
        objects.append(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {5 + 2 * i} 0 R >>"
        )
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream")
    out = "%PDF-1.4\n"
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out.encode("latin-1")))
        out += f"{number} 0 obj\n{body}\nendobj\n"
    xref = len(out.encode("latin-1"))
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n"
    out += "".join(f"{offset:010d} 00000 n \n" for offset in offsets)
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    path.write_bytes(out.encode("latin-1"))


def test_pdf_text_and_pages(tmp_path: Path) -> None:
    pdf = tmp_path / "cv.pdf"
    make_pdf(pdf, ["Andrea Experiencia", "Idiomas"])
    text, total = vision.pdf_text(pdf)
    assert total == 2
    assert "--- Página 1 ---\nAndrea Experiencia" in text and "Idiomas" in text
    images, total = vision.pdf_pages(pdf, 2, 3)
    assert total == 2 and len(images) == 1
    assert images[0]["media_type"] in ("image/png", "image/jpeg")
    assert base64.b64decode(images[0]["data"])[:4] in (b"\x89PNG", b"\xff\xd8\xff\xe0")


def test_big_images_are_reduced(tmp_path: Path) -> None:
    from PIL import Image

    big = tmp_path / "foto.png"
    Image.new("RGB", (4000, 3000), "white").save(big)
    image = vision.image_file(big)
    assert image is not None
    from io import BytesIO

    with Image.open(BytesIO(base64.b64decode(image["data"]))) as reduced:
        assert max(reduced.size) == vision.MAX_SIDE


def test_pdf_attachment_sends_its_first_pages(tmp_path: Path) -> None:
    (tmp_path / "adjuntos").mkdir()
    make_pdf(tmp_path / "adjuntos" / "cv.pdf", ["1", "2", "3", "4", "5", "6"])
    images = vision.load_attachments(tmp_path, ["adjuntos/cv.pdf", "../fuera.pdf"])
    assert len(images) == vision.PDF_PAGES


def test_read_and_view_pdf_tools(tmp_path: Path) -> None:
    make_pdf(tmp_path / "modelo.pdf", ["Titulo grande"])
    shown: list[list[dict[str, str]]] = []

    def show(images: list[dict[str, str]]) -> str:
        shown.append(images)
        return "[imagen:x]"

    tools = {t.name: t for t in build_tools(Workspace(tmp_path), show=show)}
    assert "Titulo grande" in tools["read"].fn(path="modelo.pdf")
    result = tools["view_pdf"].fn(path="modelo.pdf")
    assert "modelo.pdf, página 1 de 1: [imagen:x]" in result
    assert len(shown) == 1 and len(shown[0]) == 1


async def test_tool_images_go_with_the_tool_result() -> None:
    inner = ScriptedLlm(model="fake")
    inner.script, inner.requests = [say("ok")], []
    model = vision.TurnImages(inner=inner, text="Hola")
    token = model.show([{"media_type": "image/png", "data": "QUJD"}])
    request = LlmRequest(
        messages=[
            {"role": "user", "content": "Hola"},
            {"role": "assistant", "content": "", "tool_calls": []},
            {"role": "tool", "tool_call_id": "c1", "content": f"Página 1 de 1: {token}"},
        ]
    )
    await model.generate_content_async(request)
    sent = inner.requests[0].messages
    assert sent[2]["images"] == [{"media_type": "image/png", "data": "QUJD"}]
    assert "images" not in sent[0]


async def test_blind_models_are_told_instead() -> None:
    class Blind(ScriptedLlm):
        def get_capabilities(self) -> ModelCapabilities | None:
            return ModelCapabilities()

    inner = Blind(model="fake")
    inner.script, inner.requests = [say("ok")], []
    model = vision.TurnImages(
        inner=inner, text="Mira", images=[{"media_type": "image/png", "data": "QUJD"}]
    )
    await model.generate_content_async(LlmRequest(messages=[{"role": "user", "content": "Mira"}]))
    user = inner.requests[0].messages[0]
    assert "images" not in user and "no puede ver imágenes" in user["content"]


async def test_claude_subscription_gets_images_as_stream_json() -> None:
    cls = vision.claude_code_class()
    llm = cls(model="haiku")
    assert "image" in llm.get_capabilities().input_modalities
    seen: dict[str, Any] = {}

    async def fake_execute(
        self: Any, argv: list[str], env: dict[str, str], data: bytes, intercept: Any = frozenset()
    ) -> dict[str, Any]:
        seen["argv"], seen["data"] = argv, data
        return {}

    base = cls.__mro__[1]
    original = base._execute
    base._execute = fake_execute  # type: ignore[method-assign]
    try:
        llm._pending = [{"media_type": "image/png", "data": "QUJD"}]
        await llm._execute(["claude", "-p", "--output-format", "stream-json"], {}, b"conversacion")
    finally:
        base._execute = original  # type: ignore[method-assign]
    assert seen["argv"][:4] == ["claude", "-p", "--input-format", "stream-json"]
    line = json.loads(seen["data"].decode())
    content = line["message"]["content"]
    assert content[0]["type"] == "text" and content[0]["text"].startswith("conversacion")
    assert content[1]["source"] == {"type": "base64", "media_type": "image/png", "data": "QUJD"}


def test_packages_are_validated() -> None:
    assert pyrun.check_packages(["matplotlib", "pandas>=2", "openpyxl[extra]"]) == [
        "matplotlib",
        "pandas>=2",
        "openpyxl[extra]",
    ]
    for bad in ["-e .", "git+https://x", "../paquete", "a; rm"]:
        with pytest.raises(ValueError):
            pyrun.check_packages([bad])


def test_script_environment_has_no_secrets(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "secreto")
    env = pyrun.environment(tmp_path)
    assert "ANTHROPIC_API_KEY" not in env
    assert env["UV_PYTHON_INSTALL_DIR"] == str(tmp_path / "python")


@pytest.mark.skipif(shutil.which("uv") is None, reason="sin uv")
async def test_python_runs_with_uv_in_the_project(tmp_path: Path) -> None:
    # Python de uv compartido entre ejecuciones de la prueba (dentro de .venv, ignorado).
    data = Path(__file__).resolve().parent.parent / ".venv" / "uv-test"
    project = tmp_path / "proyecto"
    project.mkdir()
    script = (
        "import sys\nopen('tabla.tex','w').write('a & b')\nprint('version', sys.version_info[:2])"
    )
    report = await pyrun.run_script(project, script, [], data, timeout=600)
    assert report.startswith("exit 0"), report
    assert "version (3, 12)" in report
    assert "Archivos nuevos: tabla.tex" in report
    assert (project / "tabla.tex").read_text() == "a & b"


async def test_python_asks_permission_with_the_script(harness: Harness) -> None:
    sid = await harness.session()
    harness.model.script = [
        call("python", script="print(1)", packages=["matplotlib"]),
        say("No lo ejecuto."),
        call("python", "call_2", script="print(2)"),
        say("ok"),
    ]
    await harness.prompt(sid, "Haz una gráfica")
    asked = await harness.transport.wait_event("permission.asked")
    assert asked["permission"] == "python"
    assert asked["metadata"]["diff"] == "print(1)"
    assert "matplotlib" in asked["patterns"][0]
    await harness.rpc("permission.reply", sessionID=sid, requestID=asked["id"], reply="reject")
    await harness.finish(sid)
    tool = [
        e["part"]
        for e in harness.transport.events("message.part.updated")
        if e["part"]["type"] == "tool"
    ][-1]
    assert tool["state"]["status"] == "error"


def test_argumentos_escritos_como_texto_toman_su_tipo():
    from lsx_agent.vision import coerce_calls

    registry = {
        "view_page": {
            "type": "object",
            "properties": {
                "page": {"type": "integer"},
                "scale": {"type": "number"},
                "all": {"type": "boolean"},
                "file": {"type": "string"},
            },
        }
    }
    calls = [
        {
            "name": "view_page",
            "arguments": {"page": "1", "scale": "1.5", "all": "true", "file": "12"},
        },
        {"name": "otra", "arguments": {"page": "1"}},
    ]
    coerce_calls(calls, registry)
    assert calls[0]["arguments"] == {"page": 1, "scale": 1.5, "all": True, "file": "12"}
    assert calls[1]["arguments"] == {"page": "1"}
    coerce_calls(None, registry)  # sin llamadas, nada que hacer
