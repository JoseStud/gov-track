from __future__ import annotations

import asyncio
import hashlib
import html
import ipaddress
import os
import re
import tempfile
from functools import lru_cache
from pathlib import Path
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field, HttpUrl
from pypdf import PdfReader

app = FastAPI(title="Congreso Watch extractor", version="0.1.0")


class PdfRequest(BaseModel):
    url: HttpUrl
    min_text_chars: int | None = Field(default=None, ge=0, le=100_000)
    force_ocr: bool = False


class PdfResponse(BaseModel):
    text: str
    sha256: str
    ocr_used: bool
    page_count: int
    bytes_downloaded: int


class TranscriptRequest(BaseModel):
    url: HttpUrl
    language: str = Field(default="es", pattern=r"^[a-zA-Z-]{2,12}$")


class TranscriptResponse(BaseModel):
    text: str
    source: str
    language: str


def _allowed_hosts() -> tuple[str, ...]:
    raw = os.getenv("ALLOWED_DOWNLOAD_HOSTS", "")
    return tuple(host.strip().lower().rstrip(".") for host in raw.split(",") if host.strip())


def _validate_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise HTTPException(status_code=400, detail="Only HTTPS URLs are accepted")

    hostname = parsed.hostname.lower().rstrip(".")
    try:
        ipaddress.ip_address(hostname)
    except ValueError:
        pass
    else:
        raise HTTPException(status_code=400, detail="IP address targets are not accepted")

    allowed = _allowed_hosts()
    if not allowed or not any(hostname == item or hostname.endswith(f".{item}") for item in allowed):
        raise HTTPException(status_code=400, detail=f"Host is not allow-listed: {hostname}")


def _require_api_key(x_api_key: str | None = Header(default=None)) -> None:
    expected = os.getenv("EXTRACTOR_API_KEY", "")
    if expected and x_api_key != expected:
        raise HTTPException(status_code=401, detail="Invalid API key")


async def _download(url: str, destination: Path) -> int:
    max_bytes = int(os.getenv("MAX_DOWNLOAD_MB", "100")) * 1024 * 1024
    headers = {"User-Agent": os.getenv("APP_USER_AGENT", "CongresoWatch/0.1")}
    current_url = url

    async with httpx.AsyncClient(timeout=httpx.Timeout(90.0, connect=20.0), headers=headers) as client:
        for _ in range(6):
            _validate_url(current_url)
            async with client.stream("GET", current_url, follow_redirects=False) as response:
                if response.status_code in {301, 302, 303, 307, 308}:
                    location = response.headers.get("location")
                    if not location:
                        raise HTTPException(status_code=502, detail="Redirect had no destination")
                    current_url = urljoin(current_url, location)
                    continue

                response.raise_for_status()
                declared = int(response.headers.get("content-length", "0") or 0)
                if declared > max_bytes:
                    raise HTTPException(status_code=413, detail="Remote file is too large")

                downloaded = 0
                with destination.open("wb") as output:
                    async for chunk in response.aiter_bytes(64 * 1024):
                        downloaded += len(chunk)
                        if downloaded > max_bytes:
                            raise HTTPException(status_code=413, detail="Remote file exceeded size limit")
                        output.write(chunk)
                return downloaded

    raise HTTPException(status_code=502, detail="Too many redirects")


def _extract_pdf(path: Path) -> tuple[str, int]:
    reader = PdfReader(str(path), strict=False)
    text = "\n\n".join((page.extract_text() or "").strip() for page in reader.pages).strip()
    return text, len(reader.pages)


async def _run(*args: str, timeout: int = 900) -> tuple[str, str]:
    process = await asyncio.create_subprocess_exec(
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=timeout)
    except TimeoutError:
        process.kill()
        await process.communicate()
        raise HTTPException(status_code=504, detail=f"Timed out running {args[0]}")
    if process.returncode != 0:
        message = stderr.decode("utf-8", errors="replace")[-2000:]
        raise HTTPException(status_code=422, detail=f"{args[0]} failed: {message}")
    return stdout.decode("utf-8", errors="replace"), stderr.decode("utf-8", errors="replace")


async def _ocr(source: Path, destination: Path) -> None:
    await _run(
        "ocrmypdf",
        "--skip-text",
        "--deskew",
        "--rotate-pages",
        "--optimize",
        "1",
        "--language",
        "spa+eng",
        str(source),
        str(destination),
    )


TIMECODE_RE = re.compile(r"^\d{2}:\d{2}(?::\d{2})?[.,]\d{3}\s+-->")
TAG_RE = re.compile(r"<[^>]+>")


def parse_vtt(raw: str) -> str:
    lines: list[str] = []
    previous = ""
    for line in raw.splitlines():
        clean = line.strip()
        if not clean or clean == "WEBVTT" or clean.isdigit() or TIMECODE_RE.match(clean):
            continue
        clean = html.unescape(TAG_RE.sub("", clean)).strip()
        if clean and clean != previous:
            lines.append(clean)
            previous = clean
    return "\n".join(lines)


@lru_cache(maxsize=1)
def _whisper_model():
    from faster_whisper import WhisperModel

    model_name = os.getenv("WHISPER_MODEL", "small")
    return WhisperModel(model_name, device="cpu", compute_type="int8")


async def _transcribe_audio(path: Path, language: str) -> str:
    def run_model() -> str:
        segments, _ = _whisper_model().transcribe(
            str(path),
            language=language.split("-")[0],
            vad_filter=True,
            beam_size=5,
        )
        return "\n".join(segment.text.strip() for segment in segments if segment.text.strip())

    return await asyncio.to_thread(run_model)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/pdf-text", response_model=PdfResponse, dependencies=[Depends(_require_api_key)])
async def pdf_text(payload: PdfRequest) -> PdfResponse:
    url = str(payload.url)
    _validate_url(url)
    threshold = payload.min_text_chars
    if threshold is None:
        threshold = int(os.getenv("OCR_TEXT_THRESHOLD", "500"))

    with tempfile.TemporaryDirectory(prefix="congreso-pdf-") as temp_dir:
        source = Path(temp_dir) / "source.pdf"
        output = Path(temp_dir) / "ocr.pdf"
        downloaded = await _download(url, source)
        digest = hashlib.sha256(source.read_bytes()).hexdigest()

        try:
            text, pages = await asyncio.to_thread(_extract_pdf, source)
        except Exception as exc:
            if not payload.force_ocr:
                raise HTTPException(status_code=422, detail=f"Unable to read PDF: {exc}") from exc
            text, pages = "", 0

        used_ocr = payload.force_ocr or len(text.strip()) < threshold
        if used_ocr:
            await _ocr(source, output)
            text, pages = await asyncio.to_thread(_extract_pdf, output)

        if not text.strip():
            raise HTTPException(status_code=422, detail="PDF produced no text after extraction and OCR")

        return PdfResponse(
            text=text,
            sha256=digest,
            ocr_used=used_ocr,
            page_count=pages,
            bytes_downloaded=downloaded,
        )


@app.post("/transcript", response_model=TranscriptResponse, dependencies=[Depends(_require_api_key)])
async def transcript(payload: TranscriptRequest) -> TranscriptResponse:
    url = str(payload.url)
    _validate_url(url)

    with tempfile.TemporaryDirectory(prefix="congreso-video-") as temp_dir:
        directory = Path(temp_dir)
        output_template = str(directory / "media.%(ext)s")
        common = (
            "yt-dlp",
            "--no-playlist",
            "--socket-timeout",
            "30",
            "--user-agent",
            os.getenv("APP_USER_AGENT", "CongresoWatch/0.1"),
        )

        await _run(
            *common,
            "--skip-download",
            "--write-subs",
            "--write-auto-subs",
            "--sub-format",
            "vtt",
            "--sub-langs",
            f"{payload.language}.*,{payload.language}",
            "--output",
            output_template,
            url,
            timeout=180,
        )
        caption_files = sorted(directory.glob("*.vtt"))
        for caption in caption_files:
            text = parse_vtt(caption.read_text(encoding="utf-8", errors="replace"))
            if text.strip():
                return TranscriptResponse(text=text, source="captions", language=payload.language)

        await _run(
            *common,
            "--format",
            "bestaudio/best",
            "--extract-audio",
            "--audio-format",
            "wav",
            "--output",
            output_template,
            url,
            timeout=900,
        )
        audio_files = sorted(directory.glob("*.wav"))
        if not audio_files:
            raise HTTPException(status_code=422, detail="yt-dlp produced no audio")
        text = await _transcribe_audio(audio_files[0], payload.language)
        if not text.strip():
            raise HTTPException(status_code=422, detail="Whisper produced no transcript")
        return TranscriptResponse(text=text, source="whisper", language=payload.language)

