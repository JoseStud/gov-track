"""Run faster-whisper in a child process so a transcription can actually be stopped.

`asyncio.to_thread` hands work to a ThreadPoolExecutor, and a thread has no
cancellation: when the caller times out or the client disconnects, the coroutine
returns but the thread runs to completion. Measured on this image, one aborted
transcription held ~386% CPU for 317 seconds after the client had gone, with memory
still climbing and nothing written to the logs.

A child process can be killed. `_run()` in main.py already does exactly that on
timeout, so transcription goes through the same path as ocrmypdf and yt-dlp.

The cost of this is a model load per call instead of one per process lifetime. The
weights are already on disk after the first run, so this is seconds, against a
transcription measured at 0.23x realtime.
"""

from __future__ import annotations

import argparse
import os
import sys


def main() -> int:
    parser = argparse.ArgumentParser(description="Transcribe one audio file to stdout.")
    parser.add_argument("audio")
    parser.add_argument("--language", default="es")
    args = parser.parse_args()

    from faster_whisper import WhisperModel

    model = WhisperModel(
        os.getenv("WHISPER_MODEL", "small"), device="cpu", compute_type="int8"
    )
    segments, _ = model.transcribe(
        args.audio,
        language=args.language.split("-")[0],
        vad_filter=True,
        beam_size=5,
    )
    for segment in segments:
        text = segment.text.strip()
        if text:
            sys.stdout.write(text + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
