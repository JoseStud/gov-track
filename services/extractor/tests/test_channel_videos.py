"""/channel-videos: the yt-dlp listing for reach, RSS for exact times, either may fail."""

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main

KEY = "k" * 40
HEADERS = {"x-api-key": KEY}
CHANNEL = "UCJfKMFp7dtO8mpHT56X0kJQ"

RSS = """<?xml version="1.0"?><feed>
<entry><id>yt:video:aaa</id><yt:videoId>aaa</yt:videoId><title>PLENARIA DEL SENADO &amp; CÁMARA</title>
<published>2026-10-02T04:40:42+00:00</published></entry>
<entry><id>yt:video:zzz</id><yt:videoId>zzz</yt:videoId><title>Solo en RSS</title>
<published>2026-10-01T07:33:52+00:00</published></entry>
</feed>"""


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("EXTRACTOR_API_KEY", KEY)
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "youtube.com")
    with TestClient(main.app) as test_client:
        yield test_client


def listing(monkeypatch, lines=None, error=None, calls=None):
    async def fake_run(*args, timeout=900, watch=None, max_bytes=None):
        if calls is not None:
            calls.append(args)
        if error:
            raise main.HTTPException(status_code=422, detail=error)
        return "\n".join(json.dumps(line) for line in lines) + "\n", ""

    monkeypatch.setattr(main, "_run", fake_run)


def rss(monkeypatch, status=200, body=RSS):
    real = httpx.AsyncClient
    handler = lambda request: httpx.Response(status, text=body)  # noqa: E731
    monkeypatch.setattr(main.httpx, "AsyncClient", lambda **kwargs: real(transport=httpx.MockTransport(handler), **kwargs))


def test_listing_order_with_rss_times_and_rss_only_entries_appended(client, monkeypatch) -> None:
    calls: list = []
    listing(monkeypatch, [
        {"id": "aaa", "title": "PLENARIA DEL SENADO & CÁMARA", "duration": 5400},
        {"id": "bbb", "title": "Plenaria Cámara de Representantes: Proyectos de Ley  - 30/09/2026", "duration": 10966},
    ], calls=calls)
    rss(monkeypatch)
    response = client.post("/channel-videos", json={"channel_id": CHANNEL, "limit": 40}, headers=HEADERS)
    assert response.status_code == 200, response.text
    body = response.json()
    assert [e["id"] for e in body["entries"]] == ["aaa", "bbb", "zzz"]
    assert body["entries"][0]["published_at"] == "2026-10-02T04:40:42+00:00"
    assert body["entries"][1]["published_at"] is None
    assert body["entries"][2] == {"id": "zzz", "title": "Solo en RSS", "published_at": "2026-10-01T07:33:52+00:00", "duration": None}
    assert body["listing_ok"] and body["rss_ok"] and body["errors"] == {}
    args = calls[0]
    assert args[-1] == "https://www.youtube.com/playlist?list=UUJfKMFp7dtO8mpHT56X0kJQ"
    assert args[args.index("--extractor-args") + 1] == "youtube:lang=es"
    assert args[args.index("--playlist-end") + 1] == "40"


def test_broken_rss_leaves_the_listing(client, monkeypatch) -> None:
    # The Cámara's channel, measured: its RSS feed answers 404 or 500.
    listing(monkeypatch, [{"id": "bbb", "title": "Plenaria Cámara", "duration": 10}])
    rss(monkeypatch, status=404, body="<html>Error 404</html>")
    body = client.post("/channel-videos", json={"channel_id": CHANNEL}, headers=HEADERS).json()
    assert [e["id"] for e in body["entries"]] == ["bbb"]
    assert body["rss_ok"] is False and "404" in body["errors"]["rss"]


def test_failed_listing_leaves_rss(client, monkeypatch) -> None:
    listing(monkeypatch, error="yt-dlp failed: Sign in to confirm you're not a bot")
    rss(monkeypatch)
    body = client.post("/channel-videos", json={"channel_id": CHANNEL}, headers=HEADERS).json()
    assert [e["id"] for e in body["entries"]] == ["aaa", "zzz"]
    assert body["entries"][0]["title"] == "PLENARIA DEL SENADO & CÁMARA"
    assert body["listing_ok"] is False and "not a bot" in body["errors"]["listing"]


def test_both_failing_is_an_error(client, monkeypatch) -> None:
    listing(monkeypatch, error="yt-dlp failed: HTTP Error 429")
    rss(monkeypatch, status=500, body="")
    response = client.post("/channel-videos", json={"channel_id": CHANNEL}, headers=HEADERS)
    assert response.status_code == 502
    assert "429" in response.json()["detail"] and "500" in response.json()["detail"]


@pytest.mark.parametrize("channel", ["@CanalCongresoColombia", "UCJfKMFp7dtO8mpHT56X0kJQ&x=1", "UC123"])
def test_channel_id_must_be_an_id(client, channel) -> None:
    assert client.post("/channel-videos", json={"channel_id": channel}, headers=HEADERS).status_code == 422


def test_requires_the_api_key(client) -> None:
    assert client.post("/channel-videos", json={"channel_id": CHANNEL}).status_code == 401
