"""CW-49: the Whisper path of /transcript is bounded before anything is downloaded.

The audio download used to run outside the job limit, uncancelled on disconnect, with no
size cap, and was expanded to WAV. The _run tests below use real child processes; the
endpoint tests stub yt-dlp and Whisper.
"""

import asyncio
import os
import time
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import main

KEY = "k" * 40
HEADERS = {"x-api-key": KEY}
VIDEO = "https://www.youtube.com/watch?v=abc"


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    # A killed child of a process that has gone is reaped by init; until then it is a zombie.
    try:
        with open(f"/proc/{pid}/stat") as stat:
            return stat.read().split()[2] != "Z"
    except FileNotFoundError:
        return False


def wait_dead(pid: int, seconds: float = 5.0) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if not alive(pid):
            return True
        time.sleep(0.05)
    return False


def test_timeout_kills_the_whole_process_group(tmp_path) -> None:
    pidfile = tmp_path / "grandchild.pid"
    script = f"sleep 60 & echo $! > {pidfile}; wait"
    started = time.monotonic()
    with pytest.raises(HTTPException) as exc:
        asyncio.run(main._run("sh", "-c", script, timeout=1))
    assert exc.value.status_code == 504
    # Killing only the leader left the grandchild holding the stdout pipe, so the
    # communicate() after the kill blocked until the grandchild exited on its own.
    assert time.monotonic() - started < 10, "the kill waited out the grandchild"
    assert wait_dead(int(pidfile.read_text())), "the grandchild outlived the timeout"


def test_cancellation_kills_the_whole_process_group(tmp_path) -> None:
    pidfile = tmp_path / "grandchild.pid"
    script = f"sleep 60 & echo $! > {pidfile}; wait"

    async def scenario() -> None:
        task = asyncio.ensure_future(main._run("sh", "-c", script, timeout=60))
        while not pidfile.exists() or not pidfile.read_text().strip():
            await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    started = time.monotonic()
    asyncio.run(scenario())
    assert time.monotonic() - started < 10, "the cancellation waited out the grandchild"
    assert wait_dead(int(pidfile.read_text())), "the grandchild outlived the disconnect"


def test_watched_directory_is_capped_while_the_child_writes(tmp_path) -> None:
    # Grows 1 MiB every 0.1 s and never declares a size: only the watcher can stop it.
    script = f"while true; do head -c 1048576 /dev/zero >> {tmp_path}/media.webm; sleep 0.1; done"
    started = time.monotonic()
    with pytest.raises(HTTPException) as exc:
        asyncio.run(main._run("sh", "-c", script, timeout=30, watch=tmp_path, max_bytes=3 * 1024 * 1024))
    assert exc.value.status_code == 413
    assert time.monotonic() - started < 10
    assert (tmp_path / "media.webm").stat().st_size < 8 * 1024 * 1024


def test_unwatched_runs_are_unchanged() -> None:
    stdout, _ = asyncio.run(main._run("sh", "-c", "echo ok"))
    assert stdout.strip() == "ok"


def test_whisper_budget_follows_the_timeout(monkeypatch) -> None:
    monkeypatch.delenv("MAX_WHISPER_AUDIO_SECONDS", raising=False)
    monkeypatch.delenv("WHISPER_TIMEOUT_SECONDS", raising=False)
    assert main._max_whisper_audio_seconds() == 6000
    # Compose passes the blank default through as an empty string.
    monkeypatch.setenv("MAX_WHISPER_AUDIO_SECONDS", "")
    assert main._max_whisper_audio_seconds() == 6000
    monkeypatch.setenv("WHISPER_TIMEOUT_SECONDS", "600")
    assert main._max_whisper_audio_seconds() == 2400
    monkeypatch.setenv("MAX_WHISPER_AUDIO_SECONDS", "900")
    assert main._max_whisper_audio_seconds() == 900


def test_partial_downloads_are_not_media(tmp_path) -> None:
    for name in ("media.webm.part", "media.webm.ytdl", "media.es.vtt", "media.m4a"):
        (tmp_path / name).write_text("x")
    assert [p.name for p in main._downloaded_media(tmp_path)] == ["media.m4a"]


class FakeYtDlp:
    """No captions; the audio call writes media.webm and returns `audio_output`."""

    def __init__(self, audio_output: str = "") -> None:
        self.audio_output = audio_output
        self.audio_calls: list[dict] = []
        self.calls = 0

    async def __call__(self, *args: str, timeout: int = 900, watch=None, max_bytes=None):
        self.calls += 1
        if "--skip-download" in args:
            return "", ""
        directory = Path(args[args.index("--output") + 1]).parent
        self.audio_calls.append({"args": args, "timeout": timeout, "watch": watch, "max_bytes": max_bytes,
                                 "directory": directory, "jobs_active": main._jobs_active})
        if not self.audio_output:
            (directory / "media.webm").write_bytes(b"opus")
        return self.audio_output, ""


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("EXTRACTOR_API_KEY", KEY)
    monkeypatch.setenv("ALLOWED_DOWNLOAD_HOSTS", "youtube.com")
    monkeypatch.delenv("MAX_WHISPER_AUDIO_SECONDS", raising=False)
    monkeypatch.delenv("WHISPER_TIMEOUT_SECONDS", raising=False)
    monkeypatch.setenv("MAX_AUDIO_MB", "150")
    monkeypatch.setattr(main, "_JOB_LIMIT", 2)
    monkeypatch.setattr(main, "_jobs_active", 0)
    with TestClient(main.app) as test_client:
        yield test_client


def transcribed(monkeypatch) -> list[Path]:
    seen: list[Path] = []

    async def fake_transcribe(path: Path, language: str) -> str:
        seen.append(path)
        return "texto transcrito"

    monkeypatch.setattr(main, "_transcribe_audio", fake_transcribe)
    return seen


def test_audio_download_is_bounded_and_inside_the_job_slot(client, monkeypatch) -> None:
    fake = FakeYtDlp()
    monkeypatch.setattr(main, "_run", fake)
    seen = transcribed(monkeypatch)
    response = client.post("/transcript", json={"url": VIDEO}, headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["source"] == "whisper"
    (call,) = fake.audio_calls
    args = call["args"]
    assert call["jobs_active"] == 1, "the download must hold a job slot"
    assert args[args.index("--match-filter") + 1] == "duration <= 6000"
    assert args[args.index("--max-filesize") + 1] == str(150 * 1024 * 1024)
    assert call["watch"] == call["directory"] and call["max_bytes"] == 150 * 1024 * 1024
    assert "--extract-audio" not in args and "wav" not in args, "no WAV expansion"
    assert [p.name for p in seen] == ["media.webm"]
    assert main._jobs_active == 0


def test_too_long_or_live_audio_is_refused_without_transcribing(client, monkeypatch) -> None:
    fake = FakeYtDlp("Sesion plenaria does not pass filter (duration <= 6000), skipping ..")
    monkeypatch.setattr(main, "_run", fake)
    seen = transcribed(monkeypatch)
    response = client.post("/transcript", json={"url": VIDEO}, headers=HEADERS)
    assert response.status_code == 413
    assert "6000" in response.json()["detail"]
    assert seen == []


def test_declared_oversize_is_413_not_no_audio(client, monkeypatch) -> None:
    fake = FakeYtDlp("[download] File is larger than max-filesize (300000000 bytes > 157286400 bytes). Aborting.")
    monkeypatch.setattr(main, "_run", fake)
    transcribed(monkeypatch)
    response = client.post("/transcript", json={"url": VIDEO}, headers=HEADERS)
    assert response.status_code == 413


def test_saturated_extractor_refuses_before_downloading_audio(client, monkeypatch) -> None:
    fake = FakeYtDlp()
    monkeypatch.setattr(main, "_run", fake)
    transcribed(monkeypatch)
    monkeypatch.setattr(main, "_jobs_active", 2)
    response = client.post("/transcript", json={"url": VIDEO}, headers=HEADERS)
    assert response.status_code == 429
    assert fake.audio_calls == [], "no audio may be fetched without a slot"
