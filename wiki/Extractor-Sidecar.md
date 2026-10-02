# Extractor sidecar

The extractor is a FastAPI service in [`services/extractor`](../services/extractor). It contains operations that are awkward or unavailable inside n8n: OCR, media-caption download, and local speech-to-text.

## API boundary

| Endpoint | Authentication | Purpose |
|---|---|---|
| `GET /health` | none | Container and dependency health probe |
| `POST /pdf-text` | `x-api-key` | Download, hash, extract, and optionally OCR a PDF |
| `POST /transcript` | `x-api-key` | Retrieve captions or transcribe downloaded audio |

The service does not connect to Postgres. n8n remains responsible for selecting work and persisting responses.

## PDF processing path

```mermaid
flowchart TD
    Request[URL + min_page_chars + force_ocr] --> Validate[Validate HTTPS and host]
    Validate --> Download[Stream to temporary file]
    Download --> Limits{Within byte and redirect limits?}
    Limits -- no --> Reject[4xx/5xx response]
    Limits -- yes --> Magic{Starts like a PDF?}
    Magic -- no --> NotPdf[422 not a PDF]
    Magic -- yes --> PyPDF[pypdf text, page by page]
    PyPDF -- parse error --> OCRAll[ocrmypdf --skip-text, every page]
    PyPDF --> Forced{force_ocr?}
    Forced -- yes --> OCRForce[ocrmypdf --force-ocr, every page]
    Forced -- no --> Short{Any page below threshold?}
    Short -- no --> Response[Return text and metadata]
    Short -- yes --> OCRPages[ocrmypdf --force-ocr --pages those pages]
    OCRPages --> Merge[OCR text for those pages, original text for the rest]
    OCRAll --> PyPDF2[Extract OCR text]
    OCRForce --> PyPDF2
    PyPDF2 --> Response
    Merge --> Response
```

The response includes text, original-file hash, OCR usage, page count, and downloaded byte count. Temporary files disappear when the request completes.

The OCR decision is made per page. A page is OCR'd, on its own with `--force-ocr --pages`, when its text layer has fewer than `min_page_chars` non-whitespace characters (default `OCR_PAGE_TEXT_THRESHOLD`, 400) and it holds an image. A short page with no image (a blank separator, a "FIN" page) has nothing for OCR to read and is left alone. An OCR'd page takes the OCR text only when OCR read more than the text layer had, and `ocr_used` is true only when some page did. If page OCR fails, or changes the page count, the document keeps the text layer it already had instead of failing. A document with no text at all still fails. It used to be one document-wide total (`OCR_TEXT_THRESHOLD`, 500), which missed scans inside long documents. In a sample of 44 recent PDFs, the joint Comisiones Económicas acta (123 pages, 217k characters) had 60 scanned letters at the end, and two Concejo ponencias had 15 and 31 scanned pages. Every one of those pages carries a typed running header of 114–306 characters. Pages with real text of their own start around 330 characters. The header is also why these pages are forced: `--skip-text` skips any page that has text at all. A threshold of `0` turns OCR off for every PDF pypdf can parse, and a scan-only PDF then returns 422. The old `OCR_TEXT_THRESHOLD=0` still means OCR off; any other value of it is ignored with a startup warning.

When the caller sends `force_ocr: true` it is saying the text layer itself is wrong (a broken font encoding, a bad earlier OCR), so `--force-ocr` rasterises and re-reads every page (CW-50). A PDF that pypdf cannot parse goes through `--skip-text` on every page, which repairs many. `--redo-ocr` is not used because it keeps visible text, which is where a broken encoding lives.

ocrmypdf writes `--output-type pdf`, not its PDF/A default. The PDF/A conversion re-encodes every page and changed the extracted text of pages OCR never touched ("CARTAGENA DE INDIAS" became "INDIA S"). `--optimize 0` skips recompressing an output file that is never kept.

This is the only place a document is downloaded: `wf-extract` sends every claimed `file_url` here rather than fetching it in n8n (CW-48). The SHA-256 is computed while streaming, so a request never holds the file in memory. A body that does not start like a PDF (an error page served as 200) is refused before it can take an OCR slot, and a PDF that pypdf cannot parse goes to OCR, which repairs many, instead of failing outright. Text extraction is not counted against `EXTRACTOR_MAX_CONCURRENT_JOBS`; only OCR and Whisper are.

## Transcript processing path

The service runs `yt-dlp` in two stages:

1. request published or automatic VTT captions for the selected language;
2. if captions are unavailable, download audio and transcribe with `faster-whisper`.

VTT parsing removes timestamps, markup, and adjacent duplicate lines. The response records whether text came from `captions` or `whisper`.

The Whisper stage is bounded before anything is downloaded (CW-49):

- the job slot is taken first, so the audio download counts against `EXTRACTOR_MAX_CONCURRENT_JOBS`, and a saturated extractor answers 429 without fetching anything;
- yt-dlp's own `--match-filter "duration <= N"` refuses, in the same request, audio longer than Whisper can finish in `WHISPER_TIMEOUT_SECONDS` (N defaults to the timeout / 0.25, so 6000 s; override with `MAX_WHISPER_AUDIO_SECONDS`). A live stream has no duration and is refused the same way. Both are 413;
- the temporary directory is capped at `MAX_AUDIO_MB` while yt-dlp writes, whatever sizes it was told in advance;
- the audio is not converted to WAV. faster-whisper decodes the downloaded opus or m4a itself; the WAV step expanded a multi-hour session to several GB;
- the download runs under the same disconnect watcher as Whisper, and every child process runs in its own process group, so a timeout or disconnect kills ffmpeg or tesseract children too. Killing only the leader used to leave them holding the output pipe, and the request then waited for them to finish on their own.

In `wf-ingest-video`, an extractor 429 hands the attempt back without opening the YouTube breaker. YouTube's own throttling arrives as the extractor's 422 carrying yt-dlp's message, and still opens it.

## Download threat model

The service processes URLs supplied by workflows, but treats them as untrusted:

- only HTTPS is accepted;
- literal IP targets are rejected;
- hostnames must match `ALLOWED_DOWNLOAD_HOSTS` or a subdomain;
- every redirect destination is revalidated;
- redirects are capped;
- declared and streamed sizes are bounded by `MAX_DOWNLOAD_MB` (PDFs) and `MAX_AUDIO_MB` (Whisper audio);
- network and subprocess operations have timeouts;
- an API key protects all processing endpoints.

These controls reduce SSRF and resource-exhaustion risk. They do not make arbitrary files safe; production should also apply container CPU/memory limits and outbound network policy.

## Runtime characteristics

- OCR is CPU- and memory-intensive but request-local.
- The Whisper model is loaded lazily and cached once per process.
- Concurrent Whisper requests can compete for CPU and memory; scale replicas or constrain concurrency before increasing workflow parallelism.
- The service is otherwise stateless, so replicas can sit behind a private load balancer.

## Failure semantics

Malformed URLs and unauthorized calls return client errors. Remote, extraction, OCR, and timeout failures return explicit error details to the workflow. n8n translates these into document status and `error_message`; the sidecar never mutates durable state itself.

## Architectural rationale

Keeping this boundary narrow avoids turning the sidecar into a second application backend. Its contract is transformation in, transformation out. See [ADR-001](adr/ADR-001-n8n-and-sidecar.md).
