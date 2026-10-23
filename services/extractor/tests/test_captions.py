"""CW-30: prefer `{lang}-orig`, then `{lang}`, then regional variants, on purpose."""

from pathlib import Path

from fastapi.testclient import TestClient

from app import main

KEY = "k" * 40


def _vtt(text: str) -> str:
    return f"WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n{text}\n"


def test_orig_track_wins_regardless_of_name_order() -> None:
    files = [Path("clip.es.vtt"), Path("media.en.vtt"), Path("media.es-orig.vtt")]
    # Plain sorted() would pick clip.es.vtt here.
    assert [p.name for p in main._caption_preference(files, "es")] == [
        "media.es-orig.vtt",
        "clip.es.vtt",
        "media.en.vtt",
    ]


def test_plain_track_is_used_when_there_is_no_orig() -> None:
    files = [Path("media.pt.vtt"), Path("media.es.vtt")]
    assert main._caption_preference(files, "es")[0].name == "media.es.vtt"


def test_transcript_requests_two_tracks_and_returns_the_orig_one(monkeypatch) -> None:
    monkeypatch.setenv("EXTRACTOR_API_KEY", KEY)
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "youtube.com")
    calls: list[tuple[str, ...]] = []

    async def fake_run(*args: str, timeout: int = 900) -> tuple[str, str]:
        calls.append(args)
        directory = Path(args[args.index("--output") + 1]).parent
        (directory / "media.es.vtt").write_text(_vtt("pista procesada"))
        (directory / "media.es-orig.vtt").write_text(_vtt("pista original"))
        return "", ""

    monkeypatch.setattr(main, "_run", fake_run)
    with TestClient(main.app) as client:
        response = client.post(
            "/transcript",
            json={"url": "https://www.youtube.com/watch?v=abc", "language": "es"},
            headers={"x-api-key": KEY},
        )

    assert response.status_code == 200, response.text
    assert response.json() == {"text": "pista original", "source": "captions", "language": "es"}
    assert len(calls) == 1, "captions were found, so no audio download should follow"
    args = calls[0]
    assert args[args.index("--sub-langs") + 1] == "es-orig,es,es-.*"


def test_regional_track_beats_other_languages() -> None:
    files = [Path("media.en.vtt"), Path("media.es-419.vtt")]
    assert main._caption_preference(files, "es")[0].name == "media.es-419.vtt"


def test_forced_whisper_never_attempts_captions(monkeypatch) -> None:
    monkeypatch.setenv("EXTRACTOR_API_KEY", KEY)
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "youtube.com")
    calls = []

    async def fake_run(*args, timeout=900, watch=None, max_bytes=None):
        assert "--skip-download" not in args
        assert "--write-subs" not in args
        calls.append(args)
        directory = Path(args[args.index("--output") + 1]).parent
        (directory / "media.webm").write_bytes(b"mock audio")
        return "", ""

    async def fake_transcribe(path, language):
        return "transcripción forzada"

    monkeypatch.setattr(main, "_run", fake_run)
    monkeypatch.setattr(main, "_transcribe_audio", fake_transcribe)
    with TestClient(main.app) as client:
        response = client.post("/transcript", json={
            "url": "https://www.youtube.com/watch?v=abc", "force_whisper": True,
        }, headers={"x-api-key": KEY})
    assert response.status_code == 200, response.text
    assert response.json()["source"] == "whisper"
    assert len(calls) == 1


def test_live_broadcast_is_deferred_not_failed(monkeypatch) -> None:
    """A stream still on air must answer 409 (hand back), never 413 (an attempt spent)."""
    monkeypatch.setenv("EXTRACTOR_API_KEY", KEY)
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "youtube.com")
    calls: list[tuple[str, ...]] = []

    async def fake_run(*args, timeout=900, watch=None, max_bytes=None):
        calls.append(args)
        # yt-dlp's own words when the match filter refuses a video; it exits 0.
        return "[download] PLENARIA DEL SENADO does not pass filter (live_status!=?is_live), skipping ..\n", ""

    monkeypatch.setattr(main, "_run", fake_run)
    with TestClient(main.app) as client:
        response = client.post(
            "/transcript",
            json={"url": "https://www.youtube.com/watch?v=abc"},
            headers={"x-api-key": KEY},
        )

    assert response.status_code == 409, response.text
    assert len(calls) == 1, "a live video must not reach the Whisper download"
    args = calls[0]
    assert "is_live" in args[args.index("--match-filter") + 1]
    assert "is_upcoming" in args[args.index("--match-filter") + 1]
