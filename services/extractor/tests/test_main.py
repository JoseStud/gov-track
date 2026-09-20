from app.main import parse_vtt


def test_parse_vtt_removes_timing_tags_and_duplicates() -> None:
    raw = """WEBVTT

00:00:00.000 --> 00:00:02.000
<c>Buenos días</c>

00:00:02.000 --> 00:00:04.000
<c>Buenos días</c>

00:00:04.000 --> 00:00:06.000
Se abre la sesión &amp; inicia el orden del día.
"""
    assert parse_vtt(raw) == "Buenos días\nSe abre la sesión & inicia el orden del día."



def test_transcript_request_defaults_to_captions_first() -> None:
    from app.main import TranscriptRequest

    request = TranscriptRequest(url="https://www.youtube.com/watch?v=abc")
    assert request.force_whisper is False
    assert TranscriptRequest(
        url="https://www.youtube.com/watch?v=abc", force_whisper=True
    ).force_whisper is True


def test_job_slot_refuses_rather_than_queueing() -> None:
    """OCR and transcription are CPU-bound and unbounded; saturation must 429."""
    import asyncio

    from fastapi import HTTPException

    from app import main

    async def scenario() -> tuple[int, int]:
        main._JOB_LIMIT = 1
        async with main._job_slot("transcription"):
            assert main._jobs_active == 1
            try:
                async with main._job_slot("transcription"):
                    raise AssertionError("second job should not have been admitted")
            except HTTPException as exc:
                refused = exc.status_code
        return refused, main._jobs_active

    refused, active_after = asyncio.run(scenario())
    assert refused == 429
    assert active_after == 0, "the slot must be released even when the body raises"
