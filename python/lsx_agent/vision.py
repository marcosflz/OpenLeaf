"""Lo que el modelo ve: adjuntos (imágenes y PDF) y páginas del documento compilado.

El historial del Runner de nas-adk solo guarda texto. ``TurnImages`` envuelve el modelo del
turno y, en cada llamada, añade las imágenes al mensaje de la persona y a los resultados de
herramientas que las mostraron (``ver_pagina``, PDF adjuntos). Los adaptadores de nas-adk
para Anthropic y los compatibles con OpenAI ya saben mandarlas; Claude por suscripción las
recibe con ``ClaudeCodeVision``.

Si el modelo no ve imágenes, o el proveedor las rechaza, se repite sin ellas y el modelo lo
sabe, para que se lo diga a la persona en vez de inventar.
"""

from __future__ import annotations

import base64
import io
import json
import logging
import re
import secrets
from collections.abc import AsyncGenerator
from pathlib import Path
from typing import Any, ClassVar

from nas.adk.models.base_llm import BaseLlm, LlmRequest, LlmResponse, ModelCapabilities
from nas.adk.models.errors import LlmError
from pydantic import Field, PrivateAttr

log = logging.getLogger("lsx_agent")

IMAGE_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
}
# Lado mayor con el que se manda una imagen: más no mejora lo que ve el modelo y encarece.
MAX_SIDE = 1568
# Los proveedores rechazan imágenes de más de 5 MB (en base64 crece un tercio).
MAX_IMAGE_BYTES = 3_700_000
# Páginas de un PDF adjunto que ve el modelo; el resto lo pide con ``ver_pdf``.
PDF_PAGES = 4
MAX_PDF_BYTES = 50 * 1024 * 1024

# Así rechazan los proveedores una imagen enviada a un modelo de solo texto.
_REJECTED_STATUS = frozenset({400, 404, 415, 422})


def _encode(image: Any) -> dict[str, str]:
    """Imagen de Pillow → ``{"media_type", "data"}``, con el lado mayor en ``MAX_SIDE``."""
    from PIL import Image

    image.thumbnail((MAX_SIDE, MAX_SIDE), Image.Resampling.LANCZOS)
    buffer = io.BytesIO()
    if image.mode in ("RGBA", "LA", "P"):
        image.save(buffer, "PNG", optimize=True)
        media_type = "image/png"
    else:
        image.convert("RGB").save(buffer, "JPEG", quality=88)
        media_type = "image/jpeg"
    return {"media_type": media_type, "data": base64.b64encode(buffer.getvalue()).decode()}


def image_file(path: Path) -> dict[str, str] | None:
    """Una imagen tal cual si cabe; si no, reducida. ``None`` si no se puede leer."""
    media_type = IMAGE_TYPES.get(path.suffix.lower())
    if media_type is None:
        return None
    data = path.read_bytes()
    try:
        from PIL import Image

        with Image.open(io.BytesIO(data)) as image:
            fits = max(image.size) <= MAX_SIDE and len(data) <= MAX_IMAGE_BYTES
            if not fits:
                image.load()
                return _encode(image.copy())
    except Exception:  # noqa: BLE001 — imagen dañada o formato raro
        if len(data) > MAX_IMAGE_BYTES:
            log.warning("imagen ilegible y demasiado grande: %s", path.name)
            return None
    return {"media_type": media_type, "data": base64.b64encode(data).decode()}


def pdf_pages(
    path: Path, first: int = 1, count: int = PDF_PAGES
) -> tuple[list[dict[str, str]], int]:
    """Páginas ``first``… (desde 1) como imágenes, y el total de páginas del PDF."""
    import pypdfium2 as pdfium

    if path.stat().st_size > MAX_PDF_BYTES:
        raise ValueError(f"{path.name} ocupa demasiado para dibujarlo")
    document = pdfium.PdfDocument(str(path))
    try:
        total = len(document)
        images = []
        for index in range(max(first, 1) - 1, min(total, first - 1 + count)):
            page = document[index]
            width, height = page.get_size()
            scale = MAX_SIDE / max(width, height, 1)
            images.append(_encode(page.render(scale=scale).to_pil()))
            page.close()
        return images, total
    finally:
        document.close()


def pdf_text(path: Path, first: int = 1, count: int = 20) -> tuple[str, int]:
    """Texto de las páginas ``first``… del PDF, con una cabecera por página."""
    import pypdfium2 as pdfium

    document = pdfium.PdfDocument(str(path))
    try:
        total = len(document)
        parts = []
        for index in range(max(first, 1) - 1, min(total, first - 1 + count)):
            page = document[index]
            text = page.get_textpage().get_text_range().replace("\r\n", "\n").strip()
            parts.append(
                f"--- Página {index + 1} ---\n{text or '(sin texto: escaneada o solo imagen)'}"
            )
            page.close()
        return "\n\n".join(parts), total
    finally:
        document.close()


def load_attachments(root: Path, paths: list[str]) -> list[dict[str, str]]:
    """Imágenes y primeras páginas de los PDF adjuntos. Descarta lo que sale de ``root``."""
    base = root.resolve()
    images: list[dict[str, str]] = []
    for relative in paths:
        path = (base / relative).resolve()
        if not path.is_relative_to(base) or not path.is_file():
            continue
        try:
            if path.suffix.lower() == ".pdf":
                images.extend(pdf_pages(path)[0])
            elif (image := image_file(path)) is not None:
                images.append(image)
        except Exception as error:  # noqa: BLE001 — un adjunto roto no para el turno
            log.warning("adjunto ilegible %s: %s", relative, error)
    return images


# Cuántas de las últimas vistas (view_page, view_pdf) siguen yendo al modelo como imagen.
KEEP_SHOWN = 3


def blind_note(count: int) -> str:
    plural = "imágenes" if count > 1 else "una imagen"
    return (
        f"\n\n[Hay {plural} para ti, pero tu modelo no puede ver imágenes. Díselo a la persona y "
        "pídele que describa lo que muestran o que cambie a un modelo con visión.]"
    )


def sees_images(model: BaseLlm) -> bool:
    """Sin capacidades declaradas (OpenAI-compatibles) no se sabe: se intenta."""
    capabilities = model.get_capabilities()
    return capabilities is None or "image" in capabilities.input_modalities


class TurnImages(BaseLlm):
    """Modelo de un turno con sus imágenes.

    ``images``: las que adjuntó la persona, para el mensaje ``text``. ``show`` registra las de
    una herramienta y devuelve una marca que esa herramienta incluye en su resultado.
    """

    inner: BaseLlm
    text: str
    images: list[dict[str, str]] = Field(default_factory=list)
    _shown: dict[str, list[dict[str, str]]] = PrivateAttr(default_factory=dict)
    _blind: bool = PrivateAttr(default=False)

    def model_post_init(self, _context: Any) -> None:
        self.model = self.inner.model
        self._blind = not sees_images(self.inner)

    @property
    def supports_streaming(self) -> bool:  # type: ignore[override]
        return bool(getattr(self.inner, "supports_streaming", False))

    def get_capabilities(self) -> ModelCapabilities | None:
        return self.inner.get_capabilities()

    async def aclose(self) -> None:
        """El modelo de dentro es compartido entre turnos: no se cierra aquí."""

    async def decide_async(self, state: Any, questions: dict[str, Any]) -> dict[str, Any]:
        return await self.inner.decide_async(state, questions)

    def show(self, images: list[dict[str, str]]) -> str:
        token = f"[imagen:{secrets.token_hex(4)}]"
        self._shown[token] = images
        return token

    def _prepare(self, request: LlmRequest) -> tuple[LlmRequest, bool]:
        messages: list[dict[str, Any]] = list(request.messages)
        sent = False
        if self.images:
            users = [
                i for i, m in enumerate(messages) if m.get("role") == "user" and not m.get("name")
            ]
            exact = [i for i in users if messages[i].get("content") == self.text]
            target = exact[-1] if exact else (users[-1] if users else None)
            if target is not None:
                messages[target], added = self._attach(messages[target], self.images)
                sent = sent or added
        # Las páginas que ya se corrigieron solo harían cada llamada más lenta.
        recent = list(self._shown.items())[-KEEP_SHOWN:]
        for index, message in enumerate(messages):
            content = message.get("content")
            if message.get("role") != "tool" or not isinstance(content, str):
                continue
            images = [image for token, shown in recent if token in content for image in shown]
            if images:
                messages[index], added = self._attach(message, images)
                sent = sent or added
        if messages == list(request.messages):
            return request, False
        return request.model_copy(update={"messages": messages}), sent

    def _attach(
        self, message: dict[str, Any], images: list[dict[str, str]]
    ) -> tuple[dict[str, Any], bool]:
        if self._blind:
            content = f"{message.get('content') or ''}{blind_note(len(images))}"
            return {**message, "content": content}, False
        return {**message, "images": [*(message.get("images") or []), *images]}, True

    async def generate_content_async(self, request: LlmRequest) -> LlmResponse:
        prepared, sent = self._prepare(request)
        try:
            return await self.inner.generate_content_async(prepared)
        except LlmError as error:
            if not sent or error.status_code not in _REJECTED_STATUS:
                raise
        self._blind = True
        return await self.inner.generate_content_async(self._prepare(request)[0])

    async def generate_stream_async(self, request: LlmRequest) -> AsyncGenerator[LlmResponse, None]:
        prepared, sent = self._prepare(request)
        started = False
        try:
            async for chunk in self.inner.generate_stream_async(prepared):
                started = True
                yield chunk
            return
        except LlmError as error:
            if not sent or started or error.status_code not in _REJECTED_STATUS:
                raise
        self._blind = True
        async for chunk in self.inner.generate_stream_async(self._prepare(request)[0]):
            yield chunk


def _coerce(value: Any, spec: dict[str, Any]) -> Any:
    """Un número o un booleano escrito como texto, con el tipo que pide el esquema."""
    if not isinstance(value, str):
        return value
    kinds = spec.get("type")
    kinds = [kinds] if isinstance(kinds, str) else kinds or []
    text = value.strip()
    if "integer" in kinds and re.fullmatch(r"[+-]?\d+", text):
        return int(text)
    if "number" in kinds and re.fullmatch(r"[+-]?(\d+\.?\d*|\.\d+)", text):
        return float(text)
    if "boolean" in kinds and text.lower() in ("true", "false"):
        return text.lower() == "true"
    return value


def coerce_calls(calls: Any, registry: dict[str, dict[str, Any]]) -> None:
    """Corrige en el sitio los argumentos de `calls` según el esquema de cada herramienta.

    Por la CLI de Claude los modelos pequeños a veces escriben `"page": "1"`; nas-adk lo
    rechaza y el turno acaba en error aunque la intención esté clara.
    """
    if not isinstance(calls, list):
        return
    for call in calls:
        if not isinstance(call, dict) or not isinstance(call.get("arguments"), dict):
            continue
        properties = (registry.get(call.get("name")) or {}).get("properties") or {}
        arguments = call["arguments"]
        for key, spec in properties.items():
            if key in arguments and isinstance(spec, dict):
                arguments[key] = _coerce(arguments[key], spec)


def claude_code_class() -> type[BaseLlm]:
    """Claude por suscripción con visión.

    El adaptador de nas-adk pasa la conversación a la CLI de Claude Code como texto. Con
    imágenes, la misma entrada va como un mensaje ``stream-json`` con bloques de imagen
    detrás del texto, en el orden en que aparecen en la conversación.
    """
    from nas.adk.models.claude_code import protocol
    from nas.adk.models.claude_code.llm import ClaudeCodeLlm

    class ClaudeCodeVision(ClaudeCodeLlm):
        capabilities: ClassVar[ModelCapabilities | None] = (
            ClaudeCodeLlm.capabilities.model_copy(update={"input_modalities": ("text", "image")})
            if ClaudeCodeLlm.capabilities is not None
            else None
        )
        _pending: list[dict[str, str]] = PrivateAttr(default_factory=list)
        _registry: dict[str, dict[str, Any]] = PrivateAttr(default_factory=dict)

        async def generate_content_async(self, request: LlmRequest) -> LlmResponse:
            self._pending = [
                image for message in request.messages for image in message.get("images") or []
            ]
            try:
                self._registry = protocol.tool_registry(request.tools)
            except Exception:  # noqa: BLE001 — nas-adk lo rechazará con su propio error
                self._registry = {}
            try:
                return await super().generate_content_async(request)
            finally:
                self._pending = []
                self._registry = {}

        async def _run_cli(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
            result = await super()._run_cli(*args, **kwargs)
            coerce_calls(result.get("_intercepted"), self._registry)
            output = result.get("structured_output")
            if isinstance(output, dict):
                coerce_calls(output.get("calls"), self._registry)
            return result

        async def _execute(
            self,
            argv: list[str],
            env: dict[str, str],
            data: bytes,
            intercept: frozenset[str] = frozenset(),
        ) -> dict[str, Any]:
            if self._pending:
                at = argv.index("-p") + 1
                argv = [*argv[:at], "--input-format", "stream-json", *argv[at:]]
                note = (
                    "\n\n## IMAGES\nThe images attached to this message are, in order, the ones "
                    "mentioned in the conversation (user attachments and tool results)."
                )
                content: list[dict[str, Any]] = [
                    {"type": "text", "text": data.decode("utf-8") + note}
                ]
                content += [
                    {
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": image["media_type"],
                            "data": image["data"],
                        },
                    }
                    for image in self._pending
                ]
                line = {"type": "user", "message": {"role": "user", "content": content}}
                data = (json.dumps(line) + "\n").encode("utf-8")
            return await super()._execute(argv, env, data, intercept)

    return ClaudeCodeVision
