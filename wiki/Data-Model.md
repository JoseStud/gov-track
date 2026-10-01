# Data model

The schema is defined in [`db/migrations/001_init.sql`](../db/migrations/001_init.sql). UUID primary keys are used for internal identity; external identifiers and hashes enforce source-level and content-level uniqueness.

## Relationship model

```mermaid
erDiagram
    BODIES ||--o{ SOURCE_CURSORS : tracks
    BODIES ||--o{ DOCUMENTS : publishes
    BODIES ||--o{ VIDEOS : publishes
    BODIES ||--o{ SESSIONS : holds
    BODIES ||--o{ BILLS : owns
    BODIES ||--o{ DIGESTS : receives
    BODIES ||--o{ INGESTION_RUNS : reports

    DOCUMENTS o|--o{ SESSIONS : agenda
    DOCUMENTS o|--o{ SESSIONS : minutes
    VIDEOS o|--o{ SESSIONS : recording
    BILLS ||--o{ BILL_EVENTS : has
    DOCUMENTS o|--o{ BILL_EVENTS : supports

    BODIES {
      uuid id PK
      text slug UK
      body_level level
      ingest_kind ingest_kind
    }
    DOCUMENTS {
      uuid id PK
      uuid body_id FK
      text source
      text source_id
      text sha256 UK
      document_status status
      tsvector search_vector
    }
    SESSIONS {
      uuid id PK
      uuid body_id FK
      date session_date
      text corporation
    }
    BILLS {
      uuid id PK
      uuid body_id FK
      text numero
      text estado
    }
    BILL_EVENTS {
      uuid id PK
      uuid bill_id FK
      date event_date
      text stage
      uuid document_id FK
    }
    SUMMARIES {
      uuid id PK
      text subject_type
      uuid subject_id
      text input_sha256
      text model
    }
```

`summaries.subject_id` is deliberately polymorphic and therefore has no database foreign key. The uniqueness constraint `(subject_type, subject_id, model, input_sha256)` supplies re-run idempotency.

## Table responsibilities

| Table | Architectural role | Key invariant |
|---|---|---|
| `bodies` | Stable registry of monitored institutions | `slug` is unique |
| `source_cursors` | Incremental position and source health | one row per `(body_id, source)` |
| `documents` | Canonical PDF metadata and extracted text | source identity and `sha256` are unique |
| `videos` | Canonical video metadata and transcript | `(platform, external_id)` is unique |
| `sessions` | Aggregate linking agenda, acta, and video | `(body_id, session_date, corporation)` is unique |
| `bills` | Project identity and current derived state | `(body_id, numero)` is unique |
| `bill_events` | Append-like procedural timeline | event/document tuple is unique |
| `summaries` | Versioned derived text | subject/model/input tuple is unique |
| `digests` | Daily rollup per body | `(body_id, digest_date)` is unique |
| `ingestion_runs` | Operational audit of workflow executions | run records are append-only by convention |

## Document lifecycle

```mermaid
stateDiagram-v2
    [*] --> new: ingest upsert
    new --> extracted: text + hash + classification saved
    new --> failed: download or extraction failure
    extracted --> summarized: relevant document summarized
    extracted --> extracted: irrelevant document intentionally skipped
    extracted --> failed: model or validation failure
    failed --> new: explicit retry
    failed --> extracted: retry from saved text
```

`locked_at` and `locked_by` are processing leases, not lifecycle states. Claims expire operationally so abandoned work can be retried. `locked_by` is `<workflow>:<n8n execution id>` (for example `wf-extract:1842`), not just the workflow name, so a run whose lease expired and was reclaimed cannot write over the new holder's lease (migration 014, CW-47).

## Identity and deduplication

Two layers prevent duplication:

1. `(body_id, source, source_id)` answers “have we seen this publication record?”
2. `sha256` answers “have we seen these exact bytes anywhere?”

The first supports incremental upserts when metadata changes. The second deduplicates reposted files across locations. A summary adds a third identity layer based on subject, model, and input hash.

## Search architecture

`documents.search_vector` is a stored generated column. It combines:

- title with weight `A`;
- extracted body text with weight `B`;
- the custom `public.spanish_unaccent` configuration;
- Spanish stemming after accent normalization.

A GIN index serves full-text lookup. Search reads derived text and therefore returns discovery candidates, not authoritative quotations.

## Schema evolution

The initial migration is designed to be safely re-applied. Extensions, enums, tables, indexes, and triggers use existence checks. A guarded block upgrades an older search vector definition if it lacks the accent-normalizing configuration.

New migrations should preserve this separation:

- raw source identity and provenance in canonical tables;
- derived interpretations in summaries, events, and digests;
- operational history in cursors and run records.
