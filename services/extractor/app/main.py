from __future__ import annotations

import asyncio
import hashlib
import hmac
import html
import ipaddress
import json
import logging
import os
import re
import signal
import sys
import tempfile
import zipfile
from contextlib import asynccontextmanager
from pathlib import Path, PurePosixPath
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
    if os.getenv("OCR_TEXT_THRESHOLD"):
        logging.getLogger("uvicorn.error").warning(
            "OCR_TEXT_THRESHOLD is no longer read except as 0 (OCR off); OCR is decided per page "
            "by OCR_PAGE_TEXT_THRESHOLD (default %d)", _DEFAULT_PAGE_THRESHOLD
        )
    yield


app = FastAPI(title="Congreso Watch extractor", version="0.1.0", lifespan=_lifespan)


class PdfRequest(BaseModel):
    url: HttpUrl
    # A page whose text layer is shorter than this is OCR'd; the rest keep their text.
    # Unset follows OCR_PAGE_TEXT_THRESHOLD. 0 turns OCR off for any PDF pypdf can parse
    # (a scan-only one is then a 422); one it cannot parse still goes to OCR.
    # Counted without whitespace. The old document-wide min_text_chars is ignored if a
    # caller still sends it.
    min_page_chars: int | None = Field(default=None, ge=0, le=100_000)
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


def _http_hosts() -> tuple[str, ...]:
    raw = os.getenv("HTTP_DOWNLOAD_HOSTS", "")
    return tuple(host.strip().lower().rstrip(".") for host in raw.split(",") if host.strip())


def _host_matches(hostname: str, hosts: tuple[str, ...]) -> bool:
    return any(hostname == item or hostname.endswith(f".{item}") for item in hosts)


def _validate_url(url: str) -> None:
    parsed = urlparse(url)
    if not parsed.hostname or parsed.scheme not in {"https", "http"}:
        raise HTTPException(status_code=400, detail="Only HTTPS URLs are accepted")

    hostname = parsed.hostname.lower().rstrip(".")
    # Plain HTTP only for hosts named in HTTP_DOWNLOAD_HOSTS: secretariasenado.gov.co
    # refuses every connection on 443 (measured 2026-10-02, from two networks) and serves
    # its agendas over port 80 only. An https URL on such a host is still fetched as https,
    # and a redirect up to https is followed, so the exception lapses on its own once the
    # site serves TLS again.
    if parsed.scheme == "http" and not _host_matches(hostname, _http_hosts()):
        raise HTTPException(status_code=400, detail="Only HTTPS URLs are accepted")
    try:
        ipaddress.ip_address(hostname)
    except ValueError:
        pass
    else:
        raise HTTPException(status_code=400, detail="IP address targets are not accepted")

    allowed = _allowed_hosts()
    if not allowed or not _host_matches(hostname, allowed):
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
                    # Exiting the stream context closes it without consuming the body.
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


def _extract_pages(path: Path, only: set[int] | None = None) -> list[str]:
    """Text per page; with `only` (1-based), the other pages are left as ""."""
    reader = PdfReader(str(path), strict=False)
    return [
        (page.extract_text() or "").strip() if only is None or n in only else ""
        for n, page in enumerate(reader.pages, 1)
    ]


def _text_chars(text: str) -> int:
    # Without whitespace: pypdf pads layout with runs of " \n", which would let a scan
    # under a spread-out header pass for a page of text.
    return sum(not c.isspace() for c in text)


def _has_image(resources, seen: set[int] | None = None) -> bool:
    """Whether a page's resources hold an image XObject, directly or inside a form."""
    seen = set() if seen is None else seen
    xobjects = resources.get_object().get("/XObject") if resources is not None else None
    if not xobjects:
        return False
    for ref in xobjects.get_object().values():
        obj = ref.get_object()
        if id(obj) in seen:
            continue
        seen.add(id(obj))
        subtype = obj.get("/Subtype")
        if subtype == "/Image" or (subtype == "/Form" and _has_image(obj.get("/Resources"), seen)):
            return True
    return False


def _read_pdf(path: Path, threshold: int) -> tuple[list[str], set[int]]:
    """Text per page, and the 1-based pages that need OCR.

    A page needs it when its text is under `threshold` and it holds an image. Without
    one there is nothing for OCR to read: a blank separator, a "FIN" closing page.
    """
    reader = PdfReader(str(path), strict=False)
    texts: list[str] = []
    low: set[int] = set()
    for n, page in enumerate(reader.pages, 1):
        text = (page.extract_text() or "").strip()
        texts.append(text)
        if _text_chars(text) < threshold and _has_image(page.get("/Resources")):
            low.add(n)
    return texts, low


def _merge_ocr(original: list[str], read: list[str] | None, low: set[int]) -> tuple[list[str], bool]:
    """Original text per page, except OCR'd pages where OCR read more.

    A short page of real text keeps its exact layer instead of Tesseract's reading of
    it, and a blank page OCR found nothing on does not mark the document as OCR'd.
    If OCR failed (`read` is None) or changed the page count, pages can no longer be
    matched, so the original text stands whole -- never the output's re-encoding of
    pages OCR did not touch.
    """
    if read is None or len(read) != len(original):
        return original, False
    merged: list[str] = []
    used = False
    for n, text in enumerate(original, 1):
        if n in low and _text_chars(read[n - 1]) > _text_chars(text):
            merged.append(read[n - 1])
            used = True
        else:
            merged.append(text)
    return merged, used


def _join_pages(pages: list[str]) -> str:
    return "\n\n".join(pages).strip()


def _page_ranges(numbers: list[int]) -> str:
    """1-based page numbers as ocrmypdf --pages wants them: [1, 2, 3, 7] -> "1-3,7"."""
    ranges: list[str] = []
    start = previous = numbers[0]
    for number in [*numbers[1:], None]:
        if number is not None and number == previous + 1:
            previous = number
            continue
        ranges.append(str(start) if start == previous else f"{start}-{previous}")
        if number is not None:
            start = previous = number
    return ",".join(ranges)


def _tree_bytes(directory: Path) -> int:
    total = 0
    for path in directory.rglob("*"):
        try:
            if path.is_file():
                total += path.stat().st_size
        except FileNotFoundError:
            pass  # renamed or removed between listing and stat; the next poll sees it
    return total


def _kill_group(process: asyncio.subprocess.Process) -> None:
    # The child leads its own process group (start_new_session), so this also reaches
    # what it spawned: ffmpeg under yt-dlp, tesseract workers under ocrmypdf. Killing only
    # the leader left those running, orphaned, after a timeout or a disconnect.
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


async def _run(
    *args: str,
    timeout: int = 900,
    watch: Path | None = None,
    max_bytes: int | None = None,
) -> tuple[str, str]:
    """Run a child process to completion, or kill its whole process group.

    With `watch` and `max_bytes`, everything the child writes under `watch` is capped:
    the directory is polled and the group killed (413) once it grows past the limit.
    That bound holds whatever the child reports about sizes in advance.
    """
    process = await asyncio.create_subprocess_exec(
        *args,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        start_new_session=True,
    )
    exceeded = False

    async def police() -> None:
        nonlocal exceeded
        while process.returncode is None:
            if _tree_bytes(watch) > max_bytes:
                exceeded = True
                _kill_group(process)
                return
            await asyncio.sleep(0.5)

    watcher = asyncio.ensure_future(police()) if watch is not None and max_bytes is not None else None
    try:
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=timeout)
    except TimeoutError:
        _kill_group(process)
        await process.communicate()
        raise HTTPException(status_code=504, detail=f"Timed out running {args[0]}")
    except asyncio.CancelledError:
        # The client disconnected. Without this the child outlives the request and keeps
        # burning CPU unattended -- the same orphan that `asyncio.to_thread` produced,
        # reached through a different door.
        _kill_group(process)
        await process.communicate()
        raise
    finally:
        if watcher is not None:
            watcher.cancel()
    if exceeded:
        raise HTTPException(
            status_code=413,
            detail=f"{args[0]} wrote more than {max_bytes // (1024 * 1024)} MB; stopped",
        )
    if process.returncode != 0:
        message = stderr.decode("utf-8", errors="replace")[-2000:]
        raise HTTPException(status_code=422, detail=f"{args[0]} failed: {message}")
    return stdout.decode("utf-8", errors="replace"), stderr.decode("utf-8", errors="replace")


async def _ocr(source: Path, destination: Path, force: bool = False, pages: list[int] | None = None) -> None:
    # --skip-text leaves pages that already carry text alone, which is right when OCR is
    # only filling in scanned pages. A caller forcing OCR is saying the text layer itself
    # is wrong (garbled encoding, a bad earlier OCR), and --skip-text returned exactly that
    # layer while reporting ocr_used (CW-50). --force-ocr rasterises every page and reads
    # it again. --redo-ocr would not do: it only replaces hidden OCR text and keeps
    # visible text, which is where a broken font encoding lives.
    #
    # `pages` (1-based) limits OCR to those pages and leaves the rest untouched. The
    # per-page check passes force=True with it: a scan under a typed running header
    # carries ~100-300 characters of text, and --skip-text would skip it for that.
    #
    # --output-type pdf, not the PDF/A default: the conversion rewrites every page, and
    # on real Concejo PDFs it changed the text layer of pages OCR never touched
    # ("CARTAGENA DE INDIAS" -> "INDIA S"). Only the text is kept, so --optimize, which
    # only shrinks the output file, is skipped too.
    await _run(
        "ocrmypdf",
        "--force-ocr" if force else "--skip-text",
        *(["--pages", _page_ranges(pages)] if pages else []),
        "--deskew",
        "--rotate-pages",
        "--output-type",
        "pdf",
        "--optimize",
        "0",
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


def _max_whisper_audio_seconds() -> int:
    explicit = os.getenv("MAX_WHISPER_AUDIO_SECONDS")
    if explicit:
        return int(explicit)
    # Measured at 0.23x realtime (open-issues.md, Appendix C), rounded up to 0.25 so the
    # cap errs towards refusing work that would only just have finished.
    return int(int(os.getenv("WHISPER_TIMEOUT_SECONDS", "1500")) / 0.25)


_PARTIAL_SUFFIXES = (".part", ".ytdl", ".vtt", ".temp")


def _downloaded_media(directory: Path) -> list[Path]:
    return sorted(
        path for path in directory.glob("media.*")
        if path.is_file() and not path.name.endswith(_PARTIAL_SUFFIXES)
    )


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


_DEFAULT_PAGE_THRESHOLD = 400


def _default_page_threshold() -> int:
    value = os.getenv("OCR_PAGE_TEXT_THRESHOLD")
    if value:
        return int(value)
    # OCR_TEXT_THRESHOLD was a document total, so its numbers do not carry over to a page;
    # its 0 meant "OCR off" and still does.
    return 0 if os.getenv("OCR_TEXT_THRESHOLD") == "0" else _DEFAULT_PAGE_THRESHOLD


async def _pdf_text_of(
    source: Path, output: Path, threshold: int, force: bool, request: Request
) -> tuple[str, int, bool]:
    """Text, page count and whether OCR was used, for one PDF on disk."""
    low: set[int] = set()
    try:
        page_texts, low = await asyncio.to_thread(_read_pdf, source, threshold)
    except Exception:
        # pypdf is stricter than the pdf.js parser n8n used before every document
        # came through here. A PDF it cannot parse goes to OCR, which repairs many,
        # instead of failing outright; if OCR cannot read it either, that is a 422.
        page_texts = None

    # Decided page by page, not on the document total: a 123-page acta whose last 60
    # pages are scanned letters, each under a 305-character typed header, has 217k
    # characters in all and used to skip OCR entirely. Those pages are forced, since
    # --skip-text skips a page for its header.
    whole = force or page_texts is None
    used_ocr = False
    read: list[str] | None = None
    if whole or low:
        async with _job_slot("ocr"):
            try:
                pages_arg = None if whole else sorted(low)
                await _guarded(request, _ocr(source, output, force=force or not whole, pages=pages_arg))
                read = await asyncio.to_thread(_extract_pages, output, None if whole else low)
            except Exception:
                # The text layer is already read; a page OCR could not process should
                # not fail a document that has text of its own.
                if whole or not _join_pages(page_texts):
                    raise
    if whole:
        return _join_pages(read), len(read), True
    merged, used_ocr = _merge_ocr(page_texts, read, low)
    return _join_pages(merged), len(merged), used_ocr


# The Cámara publishes each plenary's attendance and roll-call votes only as a ZIP of PDFs
# ("Asistencias-y-votaciones-19-08-2026.zip": the attendance report and the manual votes
# scanned, the electronic register with a text layer). Every member PDF goes through the
# same page-by-page path as a lone PDF, and the texts are joined under their file names.
_ZIP_MAX_MEMBERS = 20


def _is_zip(path: Path) -> bool:
    with path.open("rb") as handle:
        return handle.read(4) == b"PK\x03\x04"


def _member_name(info: zipfile.ZipInfo) -> str:
    name = info.filename
    if not info.flag_bits & 0x800:
        # Without the UTF-8 flag Python decodes names as cp437; Windows tools wrote them
        # in UTF-8 anyway, so "Electrónica" comes out as "Electr├│nica".
        try:
            name = name.encode("cp437").decode("utf-8")
        except UnicodeError:
            pass
    return PurePosixPath(name).name


def _unpack_pdfs(archive_path: Path, directory: Path) -> list[tuple[str, Path]]:
    """Write the archive's PDFs to `directory` under fixed names; never trust its paths.

    The expanded total is capped at MAX_DOWNLOAD_MB while writing, whatever the archive
    declares, so a small ZIP cannot expand without bound.
    """
    max_bytes = int(os.getenv("MAX_DOWNLOAD_MB", "100")) * 1024 * 1024
    written = 0
    members: list[tuple[str, Path]] = []
    try:
        archive = zipfile.ZipFile(archive_path)
    except zipfile.BadZipFile:
        raise HTTPException(status_code=422, detail="Downloaded ZIP is damaged")
    with archive:
        for info in archive.infolist():
            if info.is_dir() or not info.filename.lower().endswith(".pdf"):
                continue
            if info.flag_bits & 0x1:
                raise HTTPException(status_code=422, detail="ZIP member is encrypted")
            if len(members) >= _ZIP_MAX_MEMBERS:
                raise HTTPException(status_code=413, detail=f"ZIP holds more than {_ZIP_MAX_MEMBERS} PDFs")
            target = directory / f"member-{len(members)}.pdf"
            with archive.open(info) as source, target.open("wb") as output:
                while chunk := source.read(64 * 1024):
                    written += len(chunk)
                    if written > max_bytes:
                        raise HTTPException(status_code=413, detail="ZIP expands past the size limit")
                    output.write(chunk)
            members.append((_member_name(info), target))
    return members


@app.post("/pdf-text", response_model=PdfResponse, dependencies=[Depends(_require_api_key)])
async def pdf_text(payload: PdfRequest, request: Request) -> PdfResponse:
    url = str(payload.url)
    _validate_url(url)
    threshold = payload.min_page_chars
    if threshold is None:
        threshold = _default_page_threshold()

    with tempfile.TemporaryDirectory(prefix="congreso-pdf-") as temp_dir:
        directory = Path(temp_dir)
        source = directory / "source.pdf"
        downloaded, digest = await _download(url, source)
        # Checked before the PDF test: a ZIP that stores a PDF uncompressed has "%PDF-"
        # in its first kilobyte too.
        if _is_zip(source):
            members = await asyncio.to_thread(_unpack_pdfs, source, directory)
            if not members:
                raise HTTPException(status_code=422, detail="Downloaded ZIP holds no PDF")
            sections: list[str] = []
            failed: list[str] = []
            pages = 0
            used_ocr = False
            for name, member in members:
                if not _looks_like_pdf(member):
                    failed.append(name)
                    continue
                try:
                    member_text, member_pages, member_ocr = await _pdf_text_of(
                        member, member.with_suffix(".ocr.pdf"), threshold, payload.force_ocr, request
                    )
                except HTTPException as exc:
                    # Saturation and the like are about the extractor, not the member.
                    if exc.status_code != 422:
                        raise
                    failed.append(name)
                    continue
                except Exception:
                    failed.append(name)
                    continue
                pages += member_pages
                used_ocr = used_ocr or member_ocr
                if member_text.strip():
                    sections.append(f"### {name}\n\n{member_text}")
                else:
                    failed.append(name)
            # A member that gave nothing is named, so the archive says what it could not read.
            if sections and failed:
                sections.append("### Sin texto\n\n" + "\n".join(failed))
            text = "\n\n".join(sections)
        else:
            # An error page served as 200 is the common case here. Refusing it now keeps
            # it from taking an OCR slot only to fail there.
            if not _looks_like_pdf(source):
                raise HTTPException(status_code=422, detail="Downloaded file is not a PDF")
            text, pages, used_ocr = await _pdf_text_of(
                source, directory / "ocr.pdf", threshold, payload.force_ocr, request
            )

        if not text.strip():
            raise HTTPException(status_code=422, detail="PDF produced no text after extraction and OCR")

        return PdfResponse(
            text=text,
            sha256=digest,
            ocr_used=used_ocr,
            page_count=pages,
            bytes_downloaded=downloaded,
        )


# A broadcast still on air has no captions and no duration: the caption step found
# nothing, the Whisper filter refused it as "live or longer", and that 413 cost the video
# one of its three attempts. A plenary runs three to six hours and is in the feed from the
# moment it starts, so it could fail for good before it ended. Refused up front instead,
# as 409, which wf-ingest-video hands back like saturation. `!=?` passes a video whose
# live_status yt-dlp does not report.
_NOT_LIVE_FILTER = "live_status!=?is_live & live_status!=?is_upcoming & live_status!=?post_live"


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
            stdout, stderr = await _run(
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
                "--match-filter",
                _NOT_LIVE_FILTER,
                "--output",
                output_template,
                url,
                timeout=180,
            )
            if "does not pass filter" in stdout + stderr:
                raise HTTPException(
                    status_code=409,
                    detail="Video is live, scheduled or still processing; retry once it has finished",
                    headers={"Retry-After": "3600"},
                )
            caption_files = _caption_preference(list(directory.glob("*.vtt")), payload.language)
            for caption in caption_files:
                text = parse_vtt(caption.read_text(encoding="utf-8", errors="replace"))
                if text.strip():
                    return TranscriptResponse(text=text, source="captions", language=payload.language)

        # The Whisper path is bounded before anything is downloaded (CW-49). It used to
        # fetch and expand to WAV for up to 15 minutes outside the job limit, uncancelled
        # on disconnect and outside MAX_DOWNLOAD_MB: a multi-hour session became several
        # GB of PCM, only for Whisper to time out on it.
        #  - the slot is taken first, so downloads count against the job limit too;
        #  - audio Whisper cannot finish in WHISPER_TIMEOUT_SECONDS is refused by yt-dlp's
        #    own match filter, in the same request: no extra call to YouTube. A live
        #    stream has no duration and is refused the same way;
        #  - the temp directory is capped at MAX_AUDIO_MB while yt-dlp writes;
        #  - no WAV: faster-whisper decodes the downloaded audio (opus, m4a) itself.
        max_seconds = _max_whisper_audio_seconds()
        max_bytes = int(os.getenv("MAX_AUDIO_MB", "200")) * 1024 * 1024
        async with _job_slot("transcription"):
            stdout, stderr = await _guarded(request, _run(
                *common,
                "--format",
                "bestaudio/best",
                "--match-filter",
                f"duration <= {max_seconds}",
                "--max-filesize",
                str(max_bytes),
                "--output",
                output_template,
                url,
                timeout=900,
                watch=directory,
                max_bytes=max_bytes,
            ))
            if "does not pass filter" in stdout + stderr:
                raise HTTPException(
                    status_code=413,
                    detail=f"Audio is live or longer than {max_seconds} s, more than Whisper can finish in its time budget",
                )
            # yt-dlp exits 0 after refusing an oversized file it was told about up front.
            if "larger than max-filesize" in stdout + stderr:
                raise HTTPException(status_code=413, detail=f"Audio is larger than {max_bytes // (1024 * 1024)} MB")
            audio_files = _downloaded_media(directory)
            if not audio_files:
                raise HTTPException(status_code=422, detail="yt-dlp produced no audio")
            text = await _guarded(request, _transcribe_audio(audio_files[0], payload.language))
        if not text.strip():
            raise HTTPException(status_code=422, detail="Whisper produced no transcript")
        return TranscriptResponse(text=text, source="whisper", language=payload.language)


class ChannelVideosRequest(BaseModel):
    channel_id: str = Field(pattern=r"^UC[0-9A-Za-z_-]{22}$")
    limit: int = Field(default=100, ge=1, le=300)


class ChannelVideo(BaseModel):
    id: str
    title: str
    # Exact only for the entries the RSS feed still holds; None for the rest.
    published_at: str | None = None
    duration: float | None = None


class ChannelVideosResponse(BaseModel):
    channel_id: str
    entries: list[ChannelVideo]
    listing_ok: bool
    rss_ok: bool
    errors: dict[str, str]


_RSS_ENTRY = re.compile(
    r"<entry>.*?<yt:videoId>([^<]+)</yt:videoId>.*?<title>([^<]*)</title>.*?<published>([^<]+)</published>", re.S
)


async def _channel_rss(channel_id: str) -> list[ChannelVideo]:
    url = f"https://www.youtube.com/feeds/videos.xml?channel_id={channel_id}"
    _validate_url(url)
    headers = {"User-Agent": os.getenv("APP_USER_AGENT", "CongresoWatch/0.1")}
    async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=10.0), headers=headers) as client:
        response = await client.get(url)
    if response.status_code != 200:
        raise HTTPException(status_code=502, detail=f"RSS returned {response.status_code}")
    return [
        ChannelVideo(id=video_id.strip(), title=html.unescape(title).strip(), published_at=published.strip())
        for video_id, title, published in _RSS_ENTRY.findall(response.text)
    ]


async def _channel_listing(channel_id: str, limit: int) -> list[ChannelVideo]:
    # The uploads playlist (UC… -> UU…) holds sessions and clips together in one listing,
    # and works for the Cámara's channel, whose RSS feed answers 404/500. `lang=es` is
    # not optional: without it YouTube hands yt-dlp machine-translated English titles for
    # some videos, and the session filter took those for English dubs.
    url = f"https://www.youtube.com/playlist?list=UU{channel_id[2:]}"
    _validate_url(url)
    stdout, _ = await _run(
        "yt-dlp",
        "--flat-playlist",
        "--no-warnings",
        "--socket-timeout",
        "30",
        "--user-agent",
        os.getenv("APP_USER_AGENT", "CongresoWatch/0.1"),
        "--extractor-args",
        "youtube:lang=es",
        "--playlist-end",
        str(limit),
        "--print",
        "%(.{id,title,duration})j",
        url,
        timeout=120,
    )
    entries = []
    for line in stdout.splitlines():
        try:
            item = json.loads(line)
        except ValueError:
            continue
        if item.get("id") and item.get("title"):
            entries.append(ChannelVideo(id=item["id"], title=item["title"], duration=item.get("duration")))
    return entries


@app.post("/channel-videos", response_model=ChannelVideosResponse, dependencies=[Depends(_require_api_key)])
async def channel_videos(payload: ChannelVideosRequest) -> ChannelVideosResponse:
    """A channel's recent uploads: the yt-dlp listing for reach, RSS for exact times.

    RSS alone holds the 15 newest entries, which on Canal Congreso is under a day
    (measured 2026-10-02: 07:33 to 04:40), so any outage longer than that lost videos for
    good. The listing reaches `limit` entries back but carries no timestamps. Either
    source failing leaves the other; only both failing is an error.
    """
    errors: dict[str, str] = {}
    listing: list[ChannelVideo] = []
    rss: list[ChannelVideo] = []
    listing_ok = rss_ok = True
    try:
        listing = await _channel_listing(payload.channel_id, payload.limit)
    except HTTPException as exc:
        listing_ok, errors["listing"] = False, str(exc.detail)[-1000:]
    try:
        rss = await _channel_rss(payload.channel_id)
    except (HTTPException, httpx.HTTPError) as exc:
        rss_ok, errors["rss"] = False, str(getattr(exc, "detail", exc))[-1000:]
    if not listing_ok and not rss_ok:
        raise HTTPException(status_code=502, detail=f"listing: {errors['listing']}; rss: {errors['rss']}")

    published = {entry.id: entry.published_at for entry in rss}
    entries = [entry.model_copy(update={"published_at": published.get(entry.id)}) for entry in listing]
    seen = {entry.id for entry in entries}
    entries.extend(entry for entry in rss if entry.id not in seen)
    return ChannelVideosResponse(
        channel_id=payload.channel_id, entries=entries, listing_ok=listing_ok, rss_ok=rss_ok, errors=errors
    )
