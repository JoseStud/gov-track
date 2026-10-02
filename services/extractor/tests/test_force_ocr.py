"""CW-50: force_ocr must re-read pages that already carry text.

The end-to-end test runs the real ocrmypdf and Tesseract from the image. It builds a
"scan" whose page is only an image of the real text, lays an invisible garbled text
layer over it (what a broken font encoding or a bad earlier OCR looks like to a text
extractor), and checks what each OCR mode returns.
"""

import asyncio
import io
import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfReader, PdfWriter

from app import main
from pdfs import merge, pdf

KEY = "k" * 40
REAL = "PRESUPUESTO GENERAL DE LA NACION"
GARBLED = "zqxv kkwj pplm"


def text_of(path: Path) -> str:
    return main._join_pages(main._extract_pages(path))


@pytest.fixture
def garbled_scan(tmp_path) -> Path:
    if not (shutil.which("gs") and shutil.which("ocrmypdf")):
        pytest.skip("needs ghostscript and ocrmypdf (run in the extractor test image)")
    visible = tmp_path / "visible.pdf"
    visible.write_bytes(pdf(REAL, size=28, width=40))
    scan = tmp_path / "scan.pdf"
    # Image-only PDF: the page is pixels, no text objects at all.
    subprocess.run(["gs", "-q", "-sDEVICE=pdfimage24", "-r200", "-o", str(scan), str(visible)], check=True)
    assert text_of(scan) == "", "the scan must carry no text of its own"

    page = PdfReader(scan).pages[0]
    page.merge_page(PdfReader(io.BytesIO(pdf(GARBLED, invisible=True))).pages[0])
    writer = PdfWriter()
    writer.add_page(page)
    combined = tmp_path / "garbled.pdf"
    with combined.open("wb") as handle:
        writer.write(handle)
    assert text_of(combined) == GARBLED, "the garbled layer is what a text extractor sees"
    return combined


def test_forced_ocr_reads_the_page_not_the_garbled_layer(garbled_scan, tmp_path) -> None:
    output = tmp_path / "forced.pdf"
    asyncio.run(main._ocr(garbled_scan, output, force=True))
    text = text_of(output)
    assert "PRESUPUESTO" in text.upper(), text
    assert "zqxv" not in text


def test_skip_text_keeps_the_garbled_layer(garbled_scan, tmp_path) -> None:
    # Why forcing has to change the mode: the default leaves pages with text alone.
    output = tmp_path / "skipped.pdf"
    asyncio.run(main._ocr(garbled_scan, output))
    assert text_of(output) == GARBLED


@pytest.mark.parametrize("force", [False, True])
def test_endpoint_passes_force_ocr_through(monkeypatch, force) -> None:
    monkeypatch.setenv("EXTRACTOR_API_KEY", KEY)
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "camara.gov.co")
    monkeypatch.setattr(main, "_jobs_active", 0)
    body = pdf("Texto existente. " * 60)
    modes: list[bool] = []

    async def fake_download(url: str, destination: Path) -> tuple[int, str]:
        destination.write_bytes(body)
        return len(body), "0" * 64

    async def fake_ocr(source: Path, destination: Path, force: bool = False, pages: list[int] | None = None) -> None:
        modes.append(force)
        destination.write_bytes(pdf("Texto reconocido. " * 60))

    monkeypatch.setattr(main, "_download", fake_download)
    monkeypatch.setattr(main, "_ocr", fake_ocr)
    with TestClient(main.app) as client:
        response = client.post("/pdf-text", json={
            "url": "https://www.camara.gov.co/a.pdf", "min_page_chars": 100, "force_ocr": force,
        }, headers={"x-api-key": KEY})
    assert response.status_code == 200, response.text
    # Enough text already: OCR runs only when forced, and then in force mode.
    assert modes == ([True] if force else [])
    assert response.json()["ocr_used"] is force


def test_page_limited_ocr_reads_a_scan_under_a_typed_header(tmp_path) -> None:
    """The per-page path on real binaries: page 1 is born-digital, page 2 is a scan that
    carries a short typed header, as the Concejo's annexed letters do."""
    if not (shutil.which("gs") and shutil.which("ocrmypdf")):
        pytest.skip("needs ghostscript and ocrmypdf (run in the extractor test image)")
    visible = tmp_path / "visible.pdf"
    visible.write_bytes(pdf(REAL, size=28, width=40, top=600))
    scan = tmp_path / "scan.pdf"
    subprocess.run(["gs", "-q", "-sDEVICE=pdfimage24", "-r200", "-o", str(scan), str(visible)], check=True)
    page = PdfReader(scan).pages[0]
    page.merge_page(PdfReader(io.BytesIO(pdf("ACTA 001 COMISION CUARTA"))).pages[0])
    writer = PdfWriter()
    writer.add_page(page)
    headed = io.BytesIO()
    writer.write(headed)

    digital = "Texto nativo de la primera pagina con tildes: sesion, comision, presupuesto. " * 8
    source = tmp_path / "mixed.pdf"
    source.write_bytes(merge(pdf(digital), headed.getvalue()))
    before = main._extract_pages(source)

    output = tmp_path / "out.pdf"
    asyncio.run(main._ocr(source, output, force=True, pages=[2]))
    after = main._extract_pages(output)
    assert "PRESUPUESTO" in after[1].upper(), after[1]
    # Not rewritten: the PDF/A default re-encodes untouched pages and changes their text.
    assert after[0] == before[0]
