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
    Request[URL + threshold + force_ocr] --> Validate[Validate HTTPS and host]
    Validate --> Download[Stream to temporary file]
    Download --> Limits{Within byte and redirect limits?}
    Limits -- no --> Reject[4xx/5xx response]
    Limits -- yes --> Hash[SHA-256 source bytes]
    Hash --> PyPDF[pypdf text extraction]
    PyPDF --> Short{Text below threshold?}
    Short -- no --> Response[Return text and metadata]
    Short -- yes --> OCR[ocrmypdf + Tesseract spa+eng]
    OCR --> PyPDF2[Extract OCR text]
    PyPDF2 --> Response
```

The response includes text, original-file hash, OCR usage, page count, and downloaded byte count. Temporary files disappear when the request completes.

## Transcript processing path

The service runs `yt-dlp` in two stages:

1. request published or automatic VTT captions for the selected language;
2. if captions are unavailable, download audio and transcribe with `faster-whisper`.

VTT parsing removes timestamps, markup, and adjacent duplicate lines. The response records whether text came from `captions` or `whisper`.

## Download threat model

The service processes URLs supplied by workflows, but treats them as untrusted:

- only HTTPS is accepted;
- literal IP targets are rejected;
- hostnames must match `ALLOWED_DOWNLOAD_HOSTS` or a subdomain;
- every redirect destination is revalidated;
- redirects are capped;
- declared and streamed sizes are bounded by `MAX_DOWNLOAD_MB`;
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
