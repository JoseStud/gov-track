# ADR-001: n8n orchestration with a narrow extraction sidecar

- **Status:** Accepted
- **Date:** 2026-09-20

## Context

n8n can schedule HTTP and database work, branch on results, and call summary APIs. It cannot reliably provide the system binaries needed for scanned PDFs and video fallback transcription. Embedding OCR and media tooling into custom n8n nodes would couple binary lifecycle and orchestration upgrades.

## Decision

Use n8n for workflow orchestration and create one private FastAPI sidecar with only three endpoints: health, PDF text extraction/OCR, and video transcript extraction.

The sidecar remains stateless and has no database credentials. n8n chooses work and persists results.

## Consequences

### Positive

- n8n workflows remain portable JSON.
- OCR, Tesseract languages, `yt-dlp`, ffmpeg, and Whisper have an explicit Docker image.
- Binary-heavy processing can scale or receive resource limits independently.
- The sidecar has a small, testable HTTP contract.

### Negative

- Deployment gains another service and shared secret.
- n8n must be able to reach both Postgres and the sidecar.
- Long OCR/transcription calls require timeout and concurrency management.

## Alternatives considered

- **Pure n8n:** rejected because scanned PDFs and local transcript fallback require unavailable binaries.
- **Full custom backend:** rejected because it would duplicate scheduling, retries, and workflow visibility already provided by n8n.
- **Managed OCR/transcription APIs:** not selected initially because of recurring cost, data transfer, and provider coupling.
