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
from pdfs import merge, pdf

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


def ocr_writes(monkeypatch, body: bytes | None) -> list[dict]:
    calls: list[dict] = []

    async def fake_ocr(source: Path, destination: Path, force: bool = False, pages: list[int] | None = None) -> None:
        calls.append({"force": force, "pages": pages})
        if body is None:
            raise AssertionError("OCR must not run for this file")
        destination.write_bytes(body)

    monkeypatch.setattr(main, "_ocr", fake_ocr)
    return calls


def test_text_layer_pdf_needs_no_ocr(client, monkeypatch) -> None:
    body = pdf(LONG_TEXT)
    serve(monkeypatch, body)
    ocr_writes(monkeypatch, None)
    response = client.post("/pdf-text", json={"url": URL, "min_page_chars": 400}, headers=HEADERS)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["ocr_used"] is False
    assert data["sha256"] == hashlib.sha256(body).hexdigest()
    assert data["page_count"] == 1
    assert "presupuesto general" in data["text"]


def test_scanned_pdf_goes_to_ocr(client, monkeypatch) -> None:
    serve(monkeypatch, pdf("Hoja", scan=True))
    calls = ocr_writes(monkeypatch, pdf(LONG_TEXT))
    response = client.post("/pdf-text", json={"url": URL, "min_page_chars": 400}, headers=HEADERS)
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
    response = client.post("/pdf-text", json={"url": URL, "min_page_chars": 400}, headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["ocr_used"] is True
    assert len(calls) == 1


HEADER = "PONENCIA PARA SEGUNDO DEBATE PROYECTO DE ACUERDO No. 118/2026 CONCEJO DISTRITAL"
LETTER = "Oficio AMC-OFI de la Alcaldia Mayor sobre el impacto fiscal del proyecto de acuerdo. " * 10


def test_scanned_page_in_a_long_document_is_ocrd_alone(client, monkeypatch, tmp_path) -> None:
    # The document total is far above any threshold; page 2 is a scan under a typed
    # header, which the old document-wide check never looked at.
    serve(monkeypatch, merge(pdf(LONG_TEXT), pdf(HEADER, scan=True), pdf(LONG_TEXT)))
    calls = ocr_writes(monkeypatch, merge(pdf("rewritten by ocr"), pdf(LETTER), pdf("rewritten by ocr")))
    response = client.post("/pdf-text", json={"url": URL, "min_page_chars": 400}, headers=HEADERS)
    assert response.status_code == 200, response.text
    data = response.json()
    # Forced, or --skip-text would skip the page for its header.
    assert calls == [{"force": True, "pages": [2]}]
    assert data["ocr_used"] is True
    assert data["page_count"] == 3
    assert "impacto fiscal" in data["text"]
    # Pages OCR did not read keep the original text layer.
    digital = tmp_path / "digital.pdf"
    digital.write_bytes(pdf(LONG_TEXT))
    page_text = main._extract_pages(digital)[0]
    assert data["text"].startswith(page_text + "\n\n")
    assert data["text"].endswith("\n\n" + page_text)
    assert "rewritten by ocr" not in data["text"]


def test_threshold_zero_turns_ocr_off(client, monkeypatch) -> None:
    serve(monkeypatch, merge(pdf(LONG_TEXT), pdf("Hoja", scan=True)))
    ocr_writes(monkeypatch, None)
    response = client.post("/pdf-text", json={"url": URL, "min_page_chars": 0}, headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["ocr_used"] is False


def test_threshold_defaults_to_the_environment(client, monkeypatch) -> None:
    monkeypatch.setenv("OCR_PAGE_TEXT_THRESHOLD", "1000")
    serve(monkeypatch, pdf(LONG_TEXT, scan=True))
    calls = ocr_writes(monkeypatch, pdf(LONG_TEXT + LETTER))
    response = client.post("/pdf-text", json={"url": URL}, headers=HEADERS)
    assert response.status_code == 200, response.text
    assert calls == [{"force": True, "pages": [1]}]


def test_legacy_zero_still_turns_ocr_off(client, monkeypatch) -> None:
    monkeypatch.delenv("OCR_PAGE_TEXT_THRESHOLD", raising=False)
    monkeypatch.setenv("OCR_TEXT_THRESHOLD", "0")
    serve(monkeypatch, merge(pdf(LONG_TEXT), pdf("Hoja", scan=True)))
    ocr_writes(monkeypatch, None)
    response = client.post("/pdf-text", json={"url": URL}, headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["ocr_used"] is False


def test_short_page_without_an_image_is_not_ocrd(client, monkeypatch) -> None:
    # A blank separator or a "FIN" page: nothing for OCR to read, so no OCR slot.
    serve(monkeypatch, merge(pdf(LONG_TEXT), pdf("FIN")))
    ocr_writes(monkeypatch, None)
    response = client.post("/pdf-text", json={"url": URL, "min_page_chars": 400}, headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["ocr_used"] is False


def test_ocr_reading_less_keeps_the_original_page(client, monkeypatch) -> None:
    # A short page of real text over an image; OCR returns less than the text layer.
    serve(monkeypatch, merge(pdf(LONG_TEXT), pdf("Citacion a sesion ordinaria del martes", scan=True)))
    ocr_writes(monkeypatch, merge(pdf("rewritten by ocr"), pdf("Citac")))
    response = client.post("/pdf-text", json={"url": URL, "min_page_chars": 400}, headers=HEADERS)
    assert response.status_code == 200, response.text
    data = response.json()
    assert "Citacion a sesion ordinaria del martes" in data["text"]
    assert "rewritten by ocr" not in data["text"]
    # Nothing in the stored text came from OCR.
    assert data["ocr_used"] is False


def test_failed_page_ocr_falls_back_to_the_text_layer(client, monkeypatch) -> None:
    serve(monkeypatch, merge(pdf(LONG_TEXT), pdf(HEADER, scan=True)))

    async def failing_ocr(source, destination, force=False, pages=None) -> None:
        raise main.HTTPException(status_code=504, detail="Timed out running ocrmypdf")

    monkeypatch.setattr(main, "_ocr", failing_ocr)
    response = client.post("/pdf-text", json={"url": URL, "min_page_chars": 400}, headers=HEADERS)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["ocr_used"] is False
    assert "PONENCIA PARA SEGUNDO DEBATE" in data["text"]


def test_failed_ocr_still_fails_a_document_with_no_text(client, monkeypatch) -> None:
    serve(monkeypatch, pdf("", scan=True))

    async def failing_ocr(source, destination, force=False, pages=None) -> None:
        raise main.HTTPException(status_code=504, detail="Timed out running ocrmypdf")

    monkeypatch.setattr(main, "_ocr", failing_ocr)
    response = client.post("/pdf-text", json={"url": URL}, headers=HEADERS)
    assert response.status_code == 504


def test_page_count_change_keeps_the_original_text(client, monkeypatch) -> None:
    serve(monkeypatch, merge(pdf(LONG_TEXT), pdf(HEADER, scan=True)))
    ocr_writes(monkeypatch, merge(pdf("rewritten by ocr"), pdf(LETTER), pdf("extra page")))
    response = client.post("/pdf-text", json={"url": URL, "min_page_chars": 400}, headers=HEADERS)
    assert response.status_code == 200, response.text
    data = response.json()
    assert "rewritten by ocr" not in data["text"] and "impacto fiscal" not in data["text"]
    assert data["ocr_used"] is False


def test_whitespace_does_not_count_toward_the_threshold() -> None:
    assert main._text_chars("144 \n \n \n4. CITACION \n \n") == len("1444.CITACION")


def test_legacy_document_threshold_is_ignored(client, monkeypatch) -> None:
    # A workflow imported before the per-page check still sends min_text_chars.
    serve(monkeypatch, pdf(LONG_TEXT))
    ocr_writes(monkeypatch, None)
    response = client.post("/pdf-text", json={"url": URL, "min_text_chars": 100_000}, headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["ocr_used"] is False


@pytest.mark.parametrize(("numbers", "expected"), [
    ([4], "4"),
    ([1, 2, 3], "1-3"),
    ([1, 2, 3, 7, 9, 10], "1-3,7,9-10"),
])
def test_page_ranges(numbers, expected) -> None:
    assert main._page_ranges(numbers) == expected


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


SENADO = "http://www.secretariasenado.gov.co/orden-del-dia-senado/18218-orden-del-di-a-09-de-septiembre-2026/file"


def test_plain_http_is_refused_unless_the_host_is_named(monkeypatch) -> None:
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "camara.gov.co,secretariasenado.gov.co")
    monkeypatch.delenv("HTTP_DOWNLOAD_HOSTS", raising=False)
    with pytest.raises(main.HTTPException) as exc:
        main._validate_url(SENADO)
    assert exc.value.status_code == 400

    monkeypatch.setenv("HTTP_DOWNLOAD_HOSTS", "secretariasenado.gov.co")
    main._validate_url(SENADO)
    main._validate_url(SENADO.replace("http://", "https://"))
    # Naming one host does not open plain HTTP for the others.
    with pytest.raises(main.HTTPException):
        main._validate_url("http://www.camara.gov.co/a.pdf")
    # Nor does it bypass the download allow-list.
    monkeypatch.setenv("HTTP_DOWNLOAD_HOSTS", "secretariasenado.gov.co,evil.example")
    with pytest.raises(main.HTTPException):
        main._validate_url("http://evil.example/a.pdf")
    with pytest.raises(main.HTTPException):
        main._validate_url("ftp://www.secretariasenado.gov.co/a.pdf")


def test_http_host_download_follows_an_upgrade_to_https(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "secretariasenado.gov.co")
    monkeypatch.setenv("HTTP_DOWNLOAD_HOSTS", "secretariasenado.gov.co")
    body = pdf(LONG_TEXT)
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        if request.url.scheme == "http":
            return httpx.Response(301, headers={"location": str(request.url).replace("http://", "https://")})
        return httpx.Response(200, content=body)

    mock_network(monkeypatch, handler)
    size, digest = asyncio.run(main._download(SENADO, tmp_path / "source.pdf"))
    assert size == len(body) and digest == hashlib.sha256(body).hexdigest()
    assert [u.split(":", 1)[0] for u in seen] == ["http", "https"]


@pytest.mark.parametrize(("upstream", "expected"), [(404, 422), (500, 502)])
def test_download_error_closes_without_consuming_body(monkeypatch, tmp_path, upstream, expected) -> None:
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "camara.gov.co")
    monkeypatch.setenv("MAX_DOWNLOAD_MB", "1")

    class UnreadableError(httpx.AsyncByteStream):
        closed = False

        async def __aiter__(self):
            raise AssertionError("Error response body must never be consumed")
            yield b""  # Keep this an async iterator, even though reading is forbidden.

        async def aclose(self):
            self.closed = True

    stream = UnreadableError()
    mock_network(monkeypatch, lambda request: httpx.Response(upstream, stream=stream))
    destination = tmp_path / "source.pdf"
    with pytest.raises(main.HTTPException) as exc:
        asyncio.run(main._download(URL, destination))
    assert exc.value.status_code == expected
    assert f"Source returned {upstream}" in exc.value.detail
    assert stream.closed
    assert not destination.exists()
