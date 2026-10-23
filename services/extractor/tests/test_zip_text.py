"""ZIPs of PDFs through /pdf-text: the Cámara's "Asistencias y votaciones" archives.

Measured 2026-10-02 on Asistencias-y-votaciones-19-08-2026.zip: a folder holding the
attendance report (scanned), the electronic attendance and vote register (text layer) and
the manual votes (scanned). Network and ocrmypdf are stubbed; pypdf and zipfile are real.
"""

import hashlib
import io
import zipfile

import pytest
from fastapi.testclient import TestClient

from app import main
from pdfs import pdf
from test_pdf_text import HEADERS, KEY, LONG_TEXT, URL, ocr_writes, serve

ZIP_URL = URL.replace("acta.pdf", "Asistencias-y-votaciones-19-08-2026.zip")
REGISTER = "Reporte de la sesion. Nombre de la sesion: Sesion Ordinaria del dia miercoles 19 de agosto de 2026. " * 6


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("EXTRACTOR_API_KEY", KEY)
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "camara.gov.co")
    monkeypatch.setattr(main, "_JOB_LIMIT", 2)
    with TestClient(main.app) as test_client:
        yield test_client


class _RawName(zipfile.ZipInfo):
    def _encodeFilenameFlags(self):
        return self.filename.encode("cp437"), self.flag_bits


def archive(members: dict[str, bytes], stored: bool = False, utf8_flag: bool = True) -> bytes:
    buffer = io.BytesIO()
    method = zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED
    with zipfile.ZipFile(buffer, "w", method) as out:
        out.writestr("Asistencias y votaciones 19-08-2026/", b"")
        for name, body in members.items():
            path = f"Asistencias y votaciones 19-08-2026/{name}"
            if utf8_flag:
                info = zipfile.ZipInfo(path)
            else:
                # What Windows archivers write: UTF-8 bytes, no UTF-8 flag. zipfile would
                # set the flag for any non-ASCII name, so the name is written as raw bytes.
                info = _RawName(path.encode("utf-8").decode("cp437"))
            info.compress_type = method
            out.writestr(info, body)
    return buffer.getvalue()


def test_every_member_pdf_is_read_and_joined_under_its_name(client, monkeypatch) -> None:
    body = archive({
        "Informe Asistencia 19-08-2026.pdf": pdf("Hoja", scan=True),
        "Registro asistencia y votacion Electrónica 19-08-2026.pdf": pdf(REGISTER),
        "notas.txt": b"not a pdf",
    })
    serve(monkeypatch, body)
    calls = ocr_writes(monkeypatch, pdf(LONG_TEXT))
    response = client.post("/pdf-text", json={"url": ZIP_URL, "min_page_chars": 400}, headers=HEADERS)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["sha256"] == hashlib.sha256(body).hexdigest(), "the hash is the archive's"
    assert data["page_count"] == 2 and data["ocr_used"] is True
    assert len(calls) == 1, "only the scanned member is OCR'd"
    text = data["text"]
    assert text.index("### Informe Asistencia 19-08-2026.pdf") < text.index("### Registro asistencia y votacion Electrónica")
    assert "presupuesto general" in text and "Sesion Ordinaria" in text
    assert "notas.txt" not in text


def test_names_written_without_the_utf8_flag_are_repaired(client, monkeypatch) -> None:
    serve(monkeypatch, archive({"Votación Electrónica.pdf": pdf(REGISTER)}, utf8_flag=False))
    ocr_writes(monkeypatch, None)
    data = client.post("/pdf-text", json={"url": ZIP_URL}, headers=HEADERS).json()
    assert data["text"].startswith("### Votación Electrónica.pdf")


def test_a_stored_zip_is_not_mistaken_for_a_pdf(client, monkeypatch) -> None:
    # Uncompressed, the member's "%PDF-" header lands in the archive's first kilobyte.
    serve(monkeypatch, archive({"a.pdf": pdf(REGISTER)}, stored=True))
    ocr_writes(monkeypatch, None)
    data = client.post("/pdf-text", json={"url": ZIP_URL}, headers=HEADERS).json()
    assert data["text"].startswith("### a.pdf")


def test_a_member_without_text_is_named_not_fatal(client, monkeypatch) -> None:
    serve(monkeypatch, archive({"bueno.pdf": pdf(REGISTER), "roto.pdf": b"%PDF-1.7 garbage"}))

    async def failing_ocr(source, destination, force=False, pages=None):
        raise RuntimeError("ocrmypdf could not read it")

    monkeypatch.setattr(main, "_ocr", failing_ocr)
    data = client.post("/pdf-text", json={"url": ZIP_URL}, headers=HEADERS).json()
    assert "### bueno.pdf" in data["text"]
    assert data["text"].endswith("### Sin texto\n\nroto.pdf")


def test_zip_without_pdfs_is_refused(client, monkeypatch) -> None:
    serve(monkeypatch, archive({"planilla.xlsx": b"PK not really"}))
    response = client.post("/pdf-text", json={"url": ZIP_URL}, headers=HEADERS)
    assert response.status_code == 422 and "no PDF" in response.json()["detail"]


def test_zip_expanding_past_the_limit_is_refused(client, monkeypatch) -> None:
    monkeypatch.setenv("MAX_DOWNLOAD_MB", "1")
    serve(monkeypatch, archive({"bomba.pdf": b"%PDF-" + b"\0" * (2 * 1024 * 1024)}))
    response = client.post("/pdf-text", json={"url": ZIP_URL}, headers=HEADERS)
    assert response.status_code == 413


def test_too_many_members_is_refused(client, monkeypatch) -> None:
    serve(monkeypatch, archive({f"{n}.pdf": pdf(REGISTER) for n in range(main._ZIP_MAX_MEMBERS + 1)}))
    assert client.post("/pdf-text", json={"url": ZIP_URL}, headers=HEADERS).status_code == 413


def test_member_paths_are_never_used_on_disk(tmp_path) -> None:
    path = tmp_path / "evil.zip"
    path.write_bytes(archive({"../../../etc/escape.pdf": pdf(REGISTER)}))
    out = tmp_path / "out"
    out.mkdir()
    members = main._unpack_pdfs(path, out)
    assert [name for name, _ in members] == ["escape.pdf"]
    assert [p.name for p in out.iterdir()] == ["member-0.pdf"]
