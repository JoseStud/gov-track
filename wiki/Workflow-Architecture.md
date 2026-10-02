# Workflow architecture

n8n is the orchestration layer. Workflow exports live in [`n8n/workflows`](../n8n/workflows); they contain no credential identifiers and are inactive after import.

## Workflow catalog

| Workflow | Trigger/input | Primary writes | Failure boundary |
|---|---|---|---|
| `wf-ingest-wp` | Three staggered schedules | `documents`, `source_cursors`, `ingestion_runs` | Shared only by the three WordPress bodies |
| `wf-ingest-senado` | Schedule and Joomla HTML | same ingest tables | Isolated from WordPress markup and pagination |
| `wf-ingest-video` | YouTube RSS per configured channel (three of the four bodies have video; the Asamblea de Bolívar has none) | `videos`, `source_cursors`, `ingestion_runs` | A missing channel ID disables only that feed; a failed or empty feed is recorded on its own cursor and the others carry on |
| `wf-extract` | Claim `documents.status = new` | document text, hash, type, status | One claimed document per execution path |
| `wf-summarize` | Extracted documents and transcribed videos | `summaries`, subject status | Idempotent per subject/model/input hash |
| `wf-bills` | Classified stage-bearing documents | `bills`, `bill_events`, `sessions` | Derived data can be rebuilt from documents |
| `wf-digest` | Hourly 06:00–23:00 America/Bogota, until each body has today's digest or three failures that were not rate limits | `digests` | One body/date rollup |

## Ingestion topology

```mermaid
flowchart LR
    Schedules[Staggered schedules] --> WP[wf-ingest-wp]
    Schedules --> Senado[wf-ingest-senado]
    Schedules --> Video[wf-ingest-video]

    WP --> Docs[(documents)]
    Senado --> Docs
    Video --> Videos[(videos)]

    Docs --> Extract[wf-extract]
    Extract --> Summarize[wf-summarize]
    Videos --> Summarize
    Extract --> Bills[wf-bills]
    Summarize --> Digest[wf-digest]
```

## WordPress adapter

One parameterized workflow serves Cámara, Asamblea, and Concejo. Each scheduled branch supplies its body ID and base URL, then:

1. reads the `wp-media` cursor;
2. requests PDF media ordered ascending after `last_seen_at`;
3. follows WordPress pagination headers;
4. waits at least 1.1 seconds between pages;
5. upserts publication metadata by source identity;
6. advances the cursor only after successful processing.

This adapter relies on the WordPress REST contract rather than page HTML, reducing three site-specific scrapers to one source type.

## Senado adapter

The Senado workflow extracts `/orden-del-dia-senado/{id}-{slug}/file` links from the Joomla list. It is intentionally separate because HTML selectors are a brittle dependency. A zero-link run records an error rather than silently advancing the cursor.

## Extraction and classification

```mermaid
flowchart TD
    Claim[Claim new document] --> Sidecar[POST extractor /pdf-text]
    Sidecar --> Regex{Known title pattern?}
    Regex -- yes --> Classify[Assign document type]
    Regex -- no --> CheapModel[Fallback classifier]
    Classify --> Relevance{Relevant?}
    CheapModel --> Relevance
    Relevance -- yes --> Ready[status = extracted]
    Relevance -- no --> Skip[Keep extracted; no summary]
```

n8n never downloads the document. It sends the claimed `file_url` to the extractor, which fetches the file once under its download policy (HTTPS, allow-listed hosts, redirects re-checked, `MAX_DOWNLOAD_MB`), hashes the bytes while streaming, reads the text layer page by page and OCRs only the pages whose text is shorter than the extractor's `OCR_PAGE_TEXT_THRESHOLD` (CW-48). An extractor 429 means its OCR slots are full; the row is deferred about five minutes without spending an attempt (CW-46).

Regex classification recognizes orders of the day, actas, acuerdos, `P.A.`, ponencias, ordenanzas, and resoluciones. Administrative noise is stopped before summarization.

## Work claiming and recovery

The database is the queue. A processor selects an eligible record, assigns `locked_at` and `locked_by`, and then performs external work. Claims older than the configured operational window are eligible again; an operator can release a specific claim without deleting the record.

A claim stamps `locked_by` with `<workflow>:` plus the n8n execution id, and every later write for that row (success, failure, summary checkpoint) matches that exact value. A run that outlives its lease therefore has its late writes rejected instead of releasing the lease of the run that reclaimed the row. Each workflow's expired-lease sweep matches on the part before the colon. One consequence: retrying a failed execution from the n8n UI starts a new execution id, so its writes are rejected on rows the original run claimed. Let the lease expire and the next scheduled run reclaim them instead.

This is an at-least-once execution model. Correctness comes from unique constraints and upserts, not from assuming a workflow executes exactly once.

## Summarization

Long content follows map/reduce chunking. The final Spanish JSON contains a concise summary plus structured themes, decisions, votes, mentioned projects, citations, and people. Before making a model call, the workflow checks the summary uniqueness key.

The architecture treats summaries as derived, replaceable data. Original text, hashes, and URLs remain available independently.

## Derived aggregates

`wf-bills` converts document-title signals into stable project identities and dated events. `wf-digest` rolls recent activity into one daily record per body. Both are downstream of canonical documents and can be repaired or rebuilt without crawling sources again.

## Version compatibility

The exports target Postgres node version 2.7 because array-valued query replacements are used. The imported n8n instance must support that node version and permit the `crypto` built-in for the extraction Code node.
