from __future__ import annotations

import asyncio
import hashlib
import hmac
import html
import ipaddress
import os
import re
import sys
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from pydantic import BaseModel, Field, HttpUrl
from pypdf import PdfReader

# The key is the only access control on endpoints that fetch arbitrary allow-listed URLs
# and burn several cores per call. It used to be skipped when unset, so a missing
# variable silently served the API open. Now a bad key stops the process from booting.
_MIN_API_KEY_LENGTH = 32
_PLACEHOLDER_API_KEYS = frozenset({"change-me-too", "change-me"})


def _expected_api_key() -> str:
    key = os.getenv("EXTRACTOR_API_KEY", "")
    if key in _PLACEHOLDER_API_KEYS:
        raise RuntimeError("EXTRACTOR_API_KEY is still the placeholder; generate one with `openssl rand -hex 32`")
    if len(key) < _MIN_API_KEY_LENGTH:
        raise RuntimeError(
            f"EXTRACTOR_API_KEY must be set to at least {_MIN_API_KEY_LENGTH} characters; "
            "generate one with `openssl rand -hex 32`"
        )
    return key


@asynccontextmanager
async def _lifespan(_: FastAPI):
    # Raising here makes uvicorn exit non-zero, so a misconfigured container restarts
    # visibly instead of answering requests.
    _expected_api_key()
    yield


app = FastAPI(title="Congreso Watch extractor", version="0.1.0", lifespan=_lifespan)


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
    # Mirrors force_ocr on /pdf-text. Auto-captions on chamber audio are where quality
    # varies most -- crosstalk, poor microphones, proper nouns -- and every transcript
    # in the archive is machine-generated, so there has to be a way to redo one.
    force_whisper: bool = False


class TranscriptResponse(BaseModel):
    text: str
    source: str
    language: str


# OCR and transcription are CPU-bound and unbounded in duration: one Whisper run was
# measured at ~389% CPU and 1.36 GiB. Without a ceiling, concurrent requests queue up
# inside one container and degrade every caller at once. Refuse instead of queueing.
_JOB_LIMIT = int(os.getenv("EXTRACTOR_MAX_CONCURRENT_JOBS", "2"))
_jobs_lock = asyncio.Lock()
_jobs_active = 0


@asynccontextmanager
async def _job_slot(label: str):
    global _jobs_active
    async with _jobs_lock:
        if _jobs_active >= _JOB_LIMIT:
            raise HTTPException(
                status_code=429,
                detail=f"Extractor is saturated ({_jobs_active}/{_JOB_LIMIT} {label} jobs)",
                headers={"Retry-After": "60"},
            )
        _jobs_active += 1
    try:
        yield
    finally:
        async with _jobs_lock:
            _jobs_active -= 1


async def _guarded(request: Request, coro, poll: float = 2.0):
    """Run `coro`, cancelling it if the client goes away.

    Uvicorn does not cancel the handler task on client disconnect: the request runs to
    completion regardless of whether anyone is still listening. Measured on this image,
    an aborted transcription kept a subprocess at ~390% CPU for 101 seconds after the
    caller had gone, and the only reason it stopped was that it finished.

    Polling `request.is_disconnected()` is what turns a disconnect into a real
    cancellation, which `_run` then turns into `process.kill()`.
    """
    task = asyncio.ensure_future(coro)

    async def watch() -> None:
        try:
            while not task.done():
                if await request.is_disconnected():
                    task.cancel()
                    return
                await asyncio.sleep(poll)
        except asyncio.CancelledError:
            pass

    watcher = asyncio.ensure_future(watch())
    try:
        return await task
    finally:
        watcher.cancel()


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
    # Re-validated per request, so even a process that skipped the lifespan check fails
    # closed (500) rather than open. compare_digest keeps the comparison constant-time.
    expected = _expected_api_key()
    if not x_api_key or not hmac.compare_digest(x_api_key.encode(), expected.encode()):
        raise HTTPException(status_code=401, detail="Invalid API key")


async def _download(url: str, destination: Path) -> tuple[int, str]:
    """Stream `url` to `destination`; return (bytes written, sha256 hex).

    The hash is taken while streaming. Reading the file back to hash it held up to
    MAX_DOWNLOAD_MB in memory per request, and every PDF now comes through here.
    """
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

                if response.status_code >= 400:
                    # Distinguish permanent from transient. Unhandled, httpx's
                    # HTTPStatusError escaped as a 500, so a document that will never
                    # exist looked like a server fault and was retried like one.
                    await response.aread()
                    status = 422 if response.status_code < 500 else 502
                    raise HTTPException(
                        status_code=status,
                        detail=f"Source returned {response.status_code} for {current_url}",
                    )
                declared = int(response.headers.get("content-length", "0") or 0)
                if declared > max_bytes:
                    raise HTTPException(status_code=413, detail="Remote file is too large")

                downloaded = 0
                digest = hashlib.sha256()
                with destination.open("wb") as output:
                    async for chunk in response.aiter_bytes(64 * 1024):
                        downloaded += len(chunk)
                        if downloaded > max_bytes:
                            raise HTTPException(status_code=413, detail="Remote file exceeded size limit")
                        digest.update(chunk)
                        output.write(chunk)
                return downloaded, digest.hexdigest()

    raise HTTPException(status_code=502, detail="Too many redirects")


def _looks_like_pdf(path: Path) -> bool:
    # Readers accept junk before the header, so look a little past the first byte.
    with path.open("rb") as handle:
        return b"%PDF-" in handle.read(1024)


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
    except asyncio.CancelledError:
        # The client disconnected. Without this the child outlives the request and keeps
        # burning CPU unattended -- the same orphan that `asyncio.to_thread` produced,
        # reached through a different door.
        process.kill()
        await process.communicate()
        raise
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


def _caption_preference(files: list[Path], language: str) -> list[Path]:
    """Order caption files best-first: `{lang}-orig`, `{lang}`, `{lang}-<region>`, the rest.

    `-orig` is YouTube's untouched ASR track; the plain `{lang}` track can be a processed
    or translated one. This used to be decided by `sorted()` alone, which only put
    `media.es-orig.vtt` first because `-` happens to sort before `.`.
    """
    rank = {f"{language}-orig": 0, language: 1}

    def key(path: Path) -> tuple[int, str]:
        # yt-dlp names subtitles `<stem>.<track>.vtt`.
        parts = path.name.split(".")
        track = parts[-2] if len(parts) >= 3 else ""
        regional = track.startswith(f"{language}-")
        return rank.get(track, 2 if regional else 3), path.name

    return sorted(files, key=key)


async def _transcribe_audio(path: Path, language: str) -> str:
    # Child process, not a thread: see app/whisper_worker.py. `_run` kills it on
    # timeout, which `asyncio.to_thread` could not do.
    stdout, _ = await _run(
        sys.executable,
        "-m",
        "app.whisper_worker",
        str(path),
        "--language",
        language,
        timeout=int(os.getenv("WHISPER_TIMEOUT_SECONDS", "1500")),
    )
    return stdout.strip()


@app.get("/health")
async def health() -> dict[str, object]:
    return {"status": "ok", "jobs_active": _jobs_active, "jobs_limit": _JOB_LIMIT}


@app.post("/pdf-text", response_model=PdfResponse, dependencies=[Depends(_require_api_key)])
async def pdf_text(payload: PdfRequest, request: Request) -> PdfResponse:
    url = str(payload.url)
    _validate_url(url)
    threshold = payload.min_text_chars
    if threshold is None:
        threshold = int(os.getenv("OCR_TEXT_THRESHOLD", "500"))

    with tempfile.TemporaryDirectory(prefix="congreso-pdf-") as temp_dir:
        source = Path(temp_dir) / "source.pdf"
        output = Path(temp_dir) / "ocr.pdf"
        downloaded, digest = await _download(url, source)
        # An error page served as 200 is the common case here. Refusing it now keeps it
        # from taking an OCR slot only to fail there.
        if not _looks_like_pdf(source):
            raise HTTPException(status_code=422, detail="Downloaded file is not a PDF")

        try:
            text, pages = await asyncio.to_thread(_extract_pdf, source)
        except Exception:
            # pypdf is stricter than the pdf.js parser n8n used before every document
            # came through here. A PDF it cannot parse goes to OCR, which repairs many,
            # instead of failing outright; if OCR cannot read it either, that is a 422.
            text, pages = "", 0

        used_ocr = payload.force_ocr or len(text.strip()) < threshold
        if used_ocr:
            async with _job_slot("ocr"):
                await _guarded(request, _ocr(source, output))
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
async def transcript(payload: TranscriptRequest, request: Request) -> TranscriptResponse:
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

        if not payload.force_whisper:
            await _run(
                *common,
                "--skip-download",
                "--write-subs",
                "--write-auto-subs",
                "--sub-format",
                "vtt",
                "--sub-langs",
                # `-orig` and the plain track, ranked explicitly below, plus regional variants
                # (`es-419`) as a last resort: a video captioned only regionally would
                # otherwise fall through to Whisper, which costs far more than a second file.
                f"{payload.language}-orig,{payload.language},{payload.language}-.*",
                "--output",
                output_template,
                url,
                timeout=180,
            )
            caption_files = _caption_preference(list(directory.glob("*.vtt")), payload.language)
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
        async with _job_slot("transcription"):
            text = await _guarded(request, _transcribe_audio(audio_files[0], payload.language))
        if not text.strip():
            raise HTTPException(status_code=422, detail="Whisper produced no transcript")
        return TranscriptResponse(text=text, source="whisper", language=payload.language)

