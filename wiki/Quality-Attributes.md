# Quality attributes

## Reliability and idempotency

The pipeline assumes at-least-once execution. Schedules may overlap, executions may retry, and sources may republish files. Correctness therefore depends on database invariants:

- source identity uniqueness prevents duplicate publication rows;
- SHA-256 uniqueness prevents duplicate content rows;
- summary uniqueness prevents repeated model charges;
- bill-event uniqueness prevents repeated timeline entries;
- body/date uniqueness prevents duplicate digests;
- leases make abandoned work retryable.

The key regression test is a complete second run that creates no new rows and makes no model calls for unchanged inputs.

## Resilience and failure isolation

| Failure | Containment mechanism | Recovery path |
|---|---|---|
| WordPress source unavailable | body/source cursor retains last success | retry without losing position |
| Senado HTML changes | isolated workflow records zero-result error | update selector; do not affect WP ingest |
| PDF has no text layer | OCR fallback in sidecar | retry extraction after sidecar recovery |
| OCR/model timeout | claimed row retains error and expires | retry one record |
| Summary JSON invalid | canonical extracted text remains intact | rerun summarization only |
| Bill parser misses a stage | derived tables are rebuildable | improve regex and replay documents |
| Web loses Postgres | shell and empty states degrade gracefully | restore connection; no write recovery |

## Politeness toward source systems

Government servers are external dependencies with limited capacity. The architecture minimizes load by:

- using incremental cursors instead of full diff scans;
- respecting a request interval of roughly one second or more;
- sending an identifiable `User-Agent` with a contact address;
- caching durable results in Postgres;
- hashing content and never intentionally re-downloading known work;
- isolating historical backfills from live polling.

Politeness is a correctness property: aggressive crawling risks blocking the system and harming public access.

## Security

Primary controls include:

- secrets kept out of workflow exports and the repository;
- extractor API-key authentication;
- HTTPS-only, allow-listed downloads with redirect revalidation;
- rejection of direct IP targets;
- download byte limits and subprocess timeouts;
- parameterized SQL in the web application;
- no public write surface.

Production hardening should add read-only web credentials, private networks, container resource limits, secret rotation, ingress TLS, dependency scanning, and database audit/backup policy.

## Cost control

Model work occurs only after deterministic filters:

1. source and content deduplication;
2. direct text extraction or OCR;
3. regex document classification;
4. relevance filtering;
5. existing-summary lookup.

Long documents use map/reduce chunking only when required. Administrative noise should never reach the summary model.

## Data integrity and provenance

Derived content never overwrites source metadata or raw extracted text. Each bill event points back to a document when possible, and each visible record retains the official URL.

The system distinguishes extraction method (`ocr_used`, transcript source) so readers and operators know when automated interpretation has a higher error surface.

## Performance

Current volume favors simple scheduled workers over a broker. Important database indexes cover processing status, body/date views, document type, bill timelines, and Spanish full-text search.

Scale pressure is expected first in OCR/Whisper CPU, model latency/cost, Postgres connections, and raw-text storage—not in source discovery.

## Architectural verification checklist

- Apply the migration twice without error.
- Confirm exactly four seeded bodies.
- Verify accented and unaccented Spanish queries return the same relevant document.
- Process a known scanned acta and confirm non-empty OCR text with `ocr_used = true`.
- Run the full pipeline twice and confirm the second run is a no-op.
- Interrupt a claimed job, allow its lease to expire, and confirm it becomes retryable.
- Force a Senado zero-result run and confirm an error is visible.
- Start the web app without Postgres and confirm graceful degradation.
