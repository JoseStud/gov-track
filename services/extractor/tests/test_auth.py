"""CW-12: the extractor must fail closed when its API key is missing or weak."""

import pytest
from fastapi.testclient import TestClient

from app.main import app

GOOD_KEY = "k" * 40


@pytest.mark.parametrize("key", [None, "", "short-key", "change-me-too", "x" * 31])
def test_refuses_to_boot_without_a_usable_key(monkeypatch, key) -> None:
    if key is None:
        monkeypatch.delenv("EXTRACTOR_API_KEY", raising=False)
    else:
        monkeypatch.setenv("EXTRACTOR_API_KEY", key)
    with pytest.raises(RuntimeError, match="EXTRACTOR_API_KEY"):
        with TestClient(app):
            pass


def test_boots_with_a_32_character_key(monkeypatch) -> None:
    monkeypatch.setenv("EXTRACTOR_API_KEY", "x" * 32)
    with TestClient(app) as client:
        assert client.get("/health").status_code == 200


@pytest.mark.parametrize("headers", [{}, {"x-api-key": ""}, {"x-api-key": "wrong" * 8}, {"x-api-key": "ñ".encode() * 20}])
def test_wrong_or_missing_key_is_401(monkeypatch, headers) -> None:
    monkeypatch.setenv("EXTRACTOR_API_KEY", GOOD_KEY)
    with TestClient(app) as client:
        response = client.post("/pdf-text", json={"url": "https://camara.gov.co/x.pdf"}, headers=headers)
        assert response.status_code == 401
        response = client.post("/transcript", json={"url": "https://youtu.be/abc"}, headers=headers)
        assert response.status_code == 401


def test_correct_key_is_accepted(monkeypatch) -> None:
    # An empty allowlist makes the handler reject the URL with 400 before any network
    # access, which proves the request got past authentication.
    monkeypatch.setenv("EXTRACTOR_API_KEY", GOOD_KEY)
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "")
    with TestClient(app) as client:
        response = client.post(
            "/pdf-text", json={"url": "https://camara.gov.co/x.pdf"}, headers={"x-api-key": GOOD_KEY}
        )
        assert response.status_code == 400
        assert "allow-listed" in response.json()["detail"]


def test_unset_key_fails_closed_even_without_lifespan(monkeypatch) -> None:
    """If startup validation were bypassed, requests must error, not pass unauthenticated."""
    monkeypatch.delenv("EXTRACTOR_API_KEY", raising=False)
    client = TestClient(app, raise_server_exceptions=False)  # no `with`: lifespan never runs
    response = client.post("/pdf-text", json={"url": "https://camara.gov.co/x.pdf"})
    assert response.status_code == 500
