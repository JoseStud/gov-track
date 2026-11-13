# Congreso Watch architecture wiki

This wiki describes the architecture implemented in this repository: how official publications enter the system, how documents and videos are transformed, where state is stored, and how the web application reads the resulting archive.

It is an engineering reference, not user-facing product documentation. Commands and credential setup remain in the root [`README.md`](../README.md) and [`n8n/README.md`](../n8n/README.md).

Current delivery and desktop runtime state, verified 2026-10-23, are recorded in
[October review fixes and archive recovery](Review-Recovery-2026-10.md).

## System map

```mermaid
flowchart LR
    Sources[Official websites<br/>and YouTube] --> N8N[n8n workflows]
    N8N --> Extractor[Extractor sidecar<br/>OCR and transcripts]
    N8N --> LLM[Structured summarization]
    N8N <--> DB[(PostgreSQL)]
    Extractor --> N8N
    DB --> Web[Next.js web application]
    Web --> Readers[Readers and researchers]
```

## Pages

- [October review fixes and recovery](Review-Recovery-2026-10.md) — prepared fixes, verification limits, and offline recovery/rollout instructions (verified 2026-10-04).

- [Architecture overview](Architecture-Overview.md) — boundaries, containers, data flow, and trust zones.
- [Data model](Data-Model.md) — entities, relationships, state machines, indexes, and invariants.
- [Workflow architecture](Workflow-Architecture.md) — the seven n8n workflows and their coordination model.
- [Extractor sidecar](Extractor-Sidecar.md) — OCR, transcript processing, and download security.
- [Web application](Web-Application.md) — read model, routes, rendering, and failure behavior.
- [Deployment and operations](Deployment-and-Operations.md) — topology, configuration, migrations, backup, and monitoring.
- [Quality attributes](Quality-Attributes.md) — reliability, idempotency, security, politeness, and cost controls.
- [Architectural decisions](Architectural-Decisions.md) — decision log and rationale.

## Architectural principles

1. **The source remains authoritative.** Every derived record retains a link to its official PDF or video.
2. **Postgres is the system of record.** Workflows coordinate work, but durable state and idempotency live in the database.
3. **Incremental before exhaustive.** Cursors and stable source identifiers prevent repeated crawling of fragile sites.
4. **Deterministic work before model work.** Regex classification, hashing, and deduplication run before paid summarization.
5. **Isolate brittle integrations.** The Senado HTML adapter cannot take down the shared WordPress ingest path.
6. **Heavy binaries stay outside n8n.** OCR, media download, and Whisper run in a small authenticated sidecar.
7. **Activity is the primary read model.** Search supports investigation but does not define the main product experience.

## Repository map

```text
db/migrations/          PostgreSQL schema and seed data
n8n/workflows/          Importable orchestration workflows
services/extractor/     FastAPI OCR and transcript sidecar
web/                    Next.js read-only application
scripts/                One-time historical import tools
wiki/                   Architecture documentation and ADRs
docker-compose.yml      Local runtime topology
```

## Documentation conventions

- Diagrams use Mermaid so they remain reviewable as text.
- Statements describe the current repository unless explicitly marked as a recommendation or deferred work.
- Architectural changes should update the affected page and add or supersede an ADR when the rationale matters.
