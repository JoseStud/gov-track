#!/usr/bin/env python3
"""Fetch YouTube captions from a residential IP (the Pi) into the hosted database.

GitHub runners are blocked by YouTube ("confirm you're not a bot"), so this is the one
pipeline step that runs on the Pi. It does captions only: no audio download, no Whisper
(a Whisper job needs ~4 cores and froze the Pi once). Videos without captions are left
`new` with a retry time in metadata; the extractor sidecar or a later run can handle them.

Usage:
  pi_video_courier.py --video-id E1wsGB5E1DM --out DIR   # dry run: write text file, no DB
  DATABASE_URL=... pi_video_courier.py [--limit 5]       # claim `new` videos, store captions
"""
import argparse, html, os, re, subprocess, sys, tempfile, time
from pathlib import Path

TIMECODE_RE = re.compile(r"^\d{2}:\d{2}(?::\d{2})?[.,]\d{3}\s+-->")
TAG_RE = re.compile(r"<[^>]+>")
UA = "CongresoWatch/0.1 (+https://github.com/JoseStud/gov-track)"
RETRY_HOURS = 6
LOCK = "pi-courier"


def parse_vtt(raw: str) -> str:  # same rules as services/extractor/app/main.py
    lines, previous, in_header = [], "", True
    for line in raw.splitlines():
        c = line.strip()
        if TIMECODE_RE.match(c):
            in_header = False
        if in_header:  # WEBVTT, Kind:, Language: lines before the first cue
            continue
        if not c or c == "WEBVTT" or c.isdigit() or TIMECODE_RE.match(c):
            continue
        c = html.unescape(TAG_RE.sub("", c)).strip()
        if c and c != previous:
            lines.append(c); previous = c
    return "\n".join(lines)


def fetch_captions(video_id: str) -> str | None:
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(
            [os.environ.get("YT_DLP", "yt-dlp"), "--skip-download", "--write-subs", "--write-auto-subs",
             "--sub-langs", "es.*", "--sub-format", "vtt", "--user-agent", UA,
             "-o", f"{d}/v", f"https://www.youtube.com/watch?v={video_id}"],
            capture_output=True, text=True, timeout=180)
        files = sorted(Path(d).glob("*.vtt"), key=lambda p: ("-orig" in p.name, p.name))  # `.es.vtt` first
        for f in files:
            text = parse_vtt(f.read_text(encoding="utf-8", errors="replace"))
            if text:
                return text
    return None


def run_db(limit: int, pause: float) -> int:
    import psycopg  # pip install "psycopg[binary]"
    done = 0
    with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True) as db:
        for _ in range(limit):
            row = db.execute(
                """UPDATE videos SET locked_at = now(), locked_by = %s
                   WHERE id = (SELECT id FROM videos
                               WHERE platform = 'youtube' AND status = 'new' AND transcript IS NULL
                                 AND (locked_at IS NULL OR locked_at < now() - interval '30 minutes')
                                 AND COALESCE((metadata->>'captions_retry_at')::timestamptz, '-infinity') <= now()
                               ORDER BY published_at DESC NULLS LAST LIMIT 1 FOR UPDATE SKIP LOCKED)
                   RETURNING id, external_id""", (LOCK,)).fetchone()
            if not row:
                break
            vid, ext = row
            text = fetch_captions(ext)
            if text:
                db.execute("""UPDATE videos SET transcript = %s, transcript_source = 'captions', status = 'extracted',
                              error_message = NULL, locked_at = NULL, locked_by = NULL, updated_at = now() WHERE id = %s""",
                           (text, vid))
                print(f"{ext}: {len(text)} chars"); done += 1
            else:
                db.execute("""UPDATE videos SET locked_at = NULL, locked_by = NULL, updated_at = now(),
                              metadata = metadata || jsonb_build_object('captions_retry_at', now() + make_interval(hours => %s))
                              WHERE id = %s""", (RETRY_HOURS, vid))
                print(f"{ext}: no captions yet, retry in {RETRY_HOURS}h")
            time.sleep(pause)
    return done


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--video-id"); ap.add_argument("--out", default=".")
    ap.add_argument("--limit", type=int, default=5)
    ap.add_argument("--pause", type=float, default=15, help="seconds between videos")
    a = ap.parse_args()
    if a.video_id:
        t = fetch_captions(a.video_id)
        if not t: sys.exit("no captions")
        p = Path(a.out) / f"{a.video_id}.txt"; p.write_text(t); print(f"{p}: {len(t)} chars")
    else:
        run_db(a.limit, a.pause)
