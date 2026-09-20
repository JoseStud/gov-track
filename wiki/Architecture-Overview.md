# Architecture overview

## Context

Congreso Watch monitors four Colombian legislative bodies whose documents are spread across WordPress media libraries, a Joomla document list, and video channels. It converts those publications into a queryable archive while retaining primary-source provenance.

The system is a scheduled data pipeline with a read-only public application. It is not a transactional case-management system: government sites own publication, n8n owns orchestration, Postgres owns durable state, and the web application only presents derived records.

## Container view

```mermaid
flowchart TB
    subgraph External[External systems]
        WP[WordPress REST APIs<br/>Cámara, Asamblea, Concejo]
        Senado[Senado Joomla pages]
        YouTube[YouTube feeds and media]
        Anthropic[Structured-summary API]
    end

    subgraph Orchestration[n8n deployment — external to this Compose project]
        Ingest[Ingest workflows]
        Process[Extract, summarize,<br/>bill and digest workflows]
    end

    subgraph Runtime[Congreso Watch Compose project]
        Sidecar[FastAPI extractor<br/>ocrmypdf · Tesseract<br/>yt-dlp · Whisper]
        Postgres[(PostgreSQL 16)]
        Web[Next.js application]
    end

    WP --> Ingest
    Senado --> Ingest
    YouTube --> Ingest
    Ingest --> Postgres
    Process <--> Postgres
    Process <--> Sidecar
    Process <--> Anthropic
    Postgres --> Web
```

## Component responsibilities

| Component | Owns | Explicitly does not own |
|---|---|---|
| n8n | Schedules, pagination, work claiming, branching, retries, API calls | OCR binaries, durable business state, public HTTP views |
| Extractor | Safe remote download, PDF extraction/OCR, caption download, Whisper fallback | Scheduling, database writes, summaries |
| Postgres | Cursors, canonical records, locks, deduplication, search, processing status | Remote crawling, presentation |
| Web | Activity-first server-rendered views and archive search | Writes, ingestion, model calls |
| Summary provider | Structured Spanish transformations | Record identity, deduplication, source authority |

## End-to-end data flow

```mermaid
sequenceDiagram
    participant S as Official source
    participant N as n8n
    participant D as PostgreSQL
    participant E as Extractor
    participant L as Summary model
    participant W as Web

    N->>D: Read source cursor
    N->>S: Request publications after cursor
    S-->>N: Metadata and file URLs
    N->>D: Upsert documents by source identity
    N->>D: Advance cursor after successful page processing
    N->>D: Claim one new document
    N->>S: Download PDF
    alt usable embedded text
        N->>N: Extract text in n8n
    else scanned or short text
        N->>E: POST /pdf-text
        E->>S: Validated, bounded download
        E-->>N: Text, hash, OCR flag, page count
    end
    N->>D: Persist extraction and classification
    N->>L: Structured summarization for relevant material
    L-->>N: Spanish JSON summary
    N->>D: Insert idempotent summary and derived events
    W->>D: Read activity, sessions, bills, and search results
    D-->>W: Read model
```

## Processing model

Processing is asynchronous and database-mediated. A workflow claims eligible rows using lock fields, performs bounded external work, and commits the result back to the record. A failed execution leaves enough status and error information for inspection or retry.

There is no message broker. Postgres tables and scheduled polls form the work queue. This is intentional for the expected volume and keeps the operational footprint small.

## Trust boundaries

```mermaid
flowchart LR
    Internet[Untrusted internet] -->|HTTPS metadata and files| N8N[n8n trust zone]
    Internet -->|Allow-listed HTTPS only| Sidecar[Extractor trust zone]
    N8N -->|API key| Sidecar
    N8N -->|DB credential| DB[(Data trust zone)]
    Web -->|Read queries| DB
    Public[Public clients] -->|HTTP| Web
```

Remote files, redirects, captions, and extracted text are untrusted input. Database credentials and the extractor API key belong only inside runtime configuration. Production deployments should give the web application a read-only Postgres role even though the local Compose setup uses one shared connection string.

## Current boundaries and deferred scope

- Gaceta del Congreso is deferred because its JSF/PrimeFaces interaction requires a stateful adapter.
- The public Socrata dataset for Cartagena is historical backfill, not a live event source.
- YouTube channel IDs are deployment configuration because automated handle resolution was unreliable.
- There is no public write API. All writes originate from workflows, migrations, or explicit maintenance scripts.
