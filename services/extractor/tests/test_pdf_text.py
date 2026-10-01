"""CW-48: every PDF is now downloaded by the extractor, not by n8n.

/pdf-text is the only download path, so its hash, its non-PDF refusal and its OCR
decision are what the archive gets. The network and ocrmypdf are stubbed; pypdf and the
handler are real.
"""

import asyncio
import hashlib
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main
from pdfs import pdf

KEY = "k" * 40
HEADERS = {"x-api-key": KEY}
URL = "https://www.camara.gov.co/wp-content/uploads/acta.pdf"



LONG_TEXT = "Proyecto de ley por medio del cual se modifica el presupuesto general. " * 10


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("EXTRACTOR_API_KEY", KEY)
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "camara.gov.co")
    monkeypatch.setattr(main, "_JOB_LIMIT", 2)
    with TestClient(main.app) as test_client:
        yield test_client


def serve(monkeypatch, body: bytes) -> None:
    async def fake_download(url: str, destination: Path) -> tuple[int, str]:
        destination.write_bytes(body)
        return len(body), hashlib.sha256(body).hexdigest()

    monkeypatch.setattr(main, "_download", fake_download)


def ocr_writes(monkeypatch, body: bytes | None) -> list[Path]:
    calls: list[Path] = []

    async def fake_ocr(source: Path, destination: Path, force: bool = False) -> None:
        calls.append(source)
        if body is None:
            raise AssertionError("OCR must not run for this file")
        destination.write_bytes(body)

    monkeypatch.setattr(main, "_ocr", fake_ocr)
    return calls


def test_text_layer_pdf_needs_no_ocr(client, monkeypatch) -> None:
    body = pdf(LONG_TEXT)
    serve(monkeypatch, body)
    ocr_writes(monkeypatch, None)
    response = client.post("/pdf-text", json={"url": URL, "min_text_chars": 500}, headers=HEADERS)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["ocr_used"] is False
    assert data["sha256"] == hashlib.sha256(body).hexdigest()
    assert data["page_count"] == 1
    assert "presupuesto general" in data["text"]


def test_scanned_pdf_goes_to_ocr(client, monkeypatch) -> None:
    serve(monkeypatch, pdf("Hoja"))
    calls = ocr_writes(monkeypatch, pdf(LONG_TEXT))
    response = client.post("/pdf-text", json={"url": URL, "min_text_chars": 500}, headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["ocr_used"] is True
    assert len(calls) == 1


def test_error_page_served_as_200_is_refused_before_ocr(client, monkeypatch) -> None:
    serve(monkeypatch, b"<!doctype html><title>Mantenimiento</title>")
    ocr_writes(monkeypatch, None)
    response = client.post("/pdf-text", json={"url": URL}, headers=HEADERS)
    assert response.status_code == 422
    assert "not a PDF" in response.json()["detail"]


def test_pdf_pypdf_cannot_parse_falls_back_to_ocr(client, monkeypatch) -> None:
    serve(monkeypatch, b"%PDF-1.7\n\x00\x01 this is not a readable object graph")
    calls = ocr_writes(monkeypatch, pdf(LONG_TEXT))
    response = client.post("/pdf-text", json={"url": URL, "min_text_chars": 500}, headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["ocr_used"] is True
    assert len(calls) == 1


def mock_network(monkeypatch, handler) -> None:
    real = httpx.AsyncClient
    monkeypatch.setattr(main.httpx, "AsyncClient", lambda **kwargs: real(transport=httpx.MockTransport(handler), **kwargs))


def test_download_hashes_while_streaming(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "camara.gov.co")
    body = pdf(LONG_TEXT) * 50
    mock_network(monkeypatch, lambda request: httpx.Response(200, content=body))
    size, digest = asyncio.run(main._download(URL, tmp_path / "source.pdf"))
    assert size == len(body)
    assert digest == hashlib.sha256(body).hexdigest()
    assert (tmp_path / "source.pdf").read_bytes() == body


def test_download_still_enforces_the_size_cap(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "camara.gov.co")
    monkeypatch.setenv("MAX_DOWNLOAD_MB", "1")
    body = b"%PDF-" + b"x" * (1024 * 1024 + 1)

    def handler(request: httpx.Request) -> httpx.Response:
        # No content-length, so only the streaming check can catch it.
        return httpx.Response(200, stream=httpx.ByteStream(body))

    mock_network(monkeypatch, handler)
    with pytest.raises(main.HTTPException) as exc:
        asyncio.run(main._download(URL, tmp_path / "source.pdf"))
    assert exc.value.status_code == 413


def test_download_rechecks_redirect_targets(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "camara.gov.co")
    mock_network(monkeypatch, lambda request: httpx.Response(302, headers={"location": "https://evil.example/x.pdf"}))
    with pytest.raises(main.HTTPException) as exc:
        asyncio.run(main._download(URL, tmp_path / "source.pdf"))
    assert exc.value.status_code == 400
