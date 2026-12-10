#!/usr/bin/env python3
"""Feasibility probe: can a GitHub-hosted runner reach the sources the pipeline needs?

Read-only, one request per target, honest user agent, robots.txt checked first.
Prints a pass/fail table and writes it to $GITHUB_STEP_SUMMARY. Never fails the job.
"""
import json, os, re, subprocess, sys, urllib.request, urllib.robotparser, urllib.error
from urllib.parse import urlparse

UA = os.environ.get("APP_USER_AGENT", "CongresoWatch-probe/0.1 (+https://github.com/JoseStud/gov-track)")
CHANNEL = os.environ.get("YOUTUBE_CHANNEL_CONGRESO", "UCJfKMFp7dtO8mpHT56X0kJQ")
SITES = {
    "camara": "https://www.camara.gov.co/wp-json/wp/v2/media?per_page=1&mime_type=application/pdf",
    "asamblea": "https://asambleadebolivar.gov.co/wp-json/wp/v2/media?per_page=1&mime_type=application/pdf",
    "concejo": "https://concejodistritaldecartagena.gov.co/wp-json/wp/v2/media?per_page=1&mime_type=application/pdf",
    "senado (http)": "http://www.secretariasenado.gov.co/index.php/orden-del-dia-senado",
}
rows = []

def row(name, ok, detail):
    rows.append((name, "PASS" if ok else "FAIL", str(detail)[:140]))

def get(url, timeout=30, rng=None):
    h = {"User-Agent": UA}
    if rng: h["Range"] = rng
    return urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=timeout)

def allowed(url):
    p = urlparse(url)
    rp = urllib.robotparser.RobotFileParser()
    try:
        r = get(f"{p.scheme}://{p.netloc}/robots.txt", 15)
        rp.parse(r.read().decode("utf-8", "replace").splitlines())
    except urllib.error.HTTPError as e:
        return e.code == 404, f"robots HTTP {e.code}"      # 404 = no rules; anything else: do not crawl
    except Exception as e:
        return False, f"robots unreachable: {e}"
    return rp.can_fetch(UA, url), "robots ok"

for name, url in SITES.items():
    ok, why = allowed(url)
    if not ok:
        row(f"site {name}", False, f"skipped, {why}"); continue
    try:
        r = get(url); body = r.read(200000)
        row(f"site {name}", True, f"HTTP {r.status}, {len(body)} bytes")
        if "wp-json" in url:
            items = json.loads(body)
            pdf = items[0]["source_url"] if items else None
            if pdf:
                ok2, why2 = allowed(pdf)
                if ok2:
                    r2 = get(pdf, 60, "bytes=0-1023")
                    row(f"pdf   {name}", r2.read(5).startswith(b"%PDF"), f"HTTP {r2.status} {pdf.split('/')[-1]}")
                else:
                    row(f"pdf   {name}", False, f"skipped, {why2}")
    except Exception as e:
        row(f"site {name}", False, e)

# YouTube: RSS feed, then captions for the newest video via yt-dlp
try:
    feed = get(f"https://www.youtube.com/feeds/videos.xml?channel_id={CHANNEL}").read().decode()
    vid = re.search(r"<yt:videoId>([^<]+)", feed).group(1)
    row("youtube rss", True, f"newest video {vid}")
    p = subprocess.run(["yt-dlp", "--skip-download", "--write-auto-subs", "--write-subs",
                        "--sub-langs", "es.*", "--sub-format", "vtt", "-o", "/tmp/probe_%(id)s",
                        f"https://www.youtube.com/watch?v={vid}"], capture_output=True, text=True, timeout=120)
    vtts = [f for f in os.listdir("/tmp") if f.startswith(f"probe_{vid}") and f.endswith(".vtt")]
    row("youtube captions", bool(vtts), vtts[0] if vtts else (p.stderr.strip().splitlines() or ["no output"])[-1])
except Exception as e:
    row("youtube", False, e)

# Free LLM: one tiny Spanish call to any OpenAI-compatible endpoint
base, key, model = (os.environ.get(k) for k in ("LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL"))
if base and key and model:
    try:
        req = urllib.request.Request(base.rstrip("/") + "/chat/completions", method="POST",
            data=json.dumps({"model": model, "max_tokens": 60, "messages": [
                {"role": "user", "content": "Resume en una frase: El Senado aprobó en tercer debate el proyecto de reforma."}]}).encode(),
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "User-Agent": UA})
        out = json.load(urllib.request.urlopen(req, timeout=60))
        row("llm summary", True, out["choices"][0]["message"]["content"].replace("\n", " "))
    except urllib.error.HTTPError as e:
        row("llm summary", False, f"HTTP {e.code} (429 = quota: pause, do not fail)")
    except Exception as e:
        row("llm summary", False, e)
else:
    row("llm summary", False, "skipped: set secrets LLM_BASE_URL, LLM_API_KEY, LLM_MODEL")

table = "| check | result | detail |\n|---|---|---|\n" + "\n".join(f"| {a} | {b} | {c} |" for a, b, c in rows)
print(table)
if os.environ.get("GITHUB_STEP_SUMMARY"):
    open(os.environ["GITHUB_STEP_SUMMARY"], "a").write("## Free pipeline probe\n\n" + table + "\n")
