# Architectural decisions

Architectural Decision Records capture choices that materially constrain implementation or operations. Accepted records describe the current design; deferred records explain an intentional boundary rather than unfinished accidental work.

| ADR | Status | Decision |
|---|---|---|
| [ADR-001](adr/ADR-001-n8n-and-sidecar.md) | Accepted | Use n8n for orchestration and a narrow binary sidecar for OCR/transcripts |
| [ADR-002](adr/ADR-002-postgres-system-of-record.md) | Accepted | Make Postgres the system of record and let the web app read it directly |
| [ADR-003](adr/ADR-003-incremental-ingest-and-deduplication.md) | Accepted | Combine source cursors, stable IDs, and SHA-256 deduplication |
| [ADR-004](adr/ADR-004-isolate-senado-adapter.md) | Accepted | Isolate the brittle Senado HTML adapter from shared WordPress ingest |
| [ADR-005](adr/ADR-005-defer-gaceta-integration.md) | Deferred | Defer stateful Gaceta JSF integration to a dedicated phase |
| [ADR-006](adr/ADR-006-resident-site-backend.md) | Proposed | Serve the Cartagena resident site's data jobs, snapshots and reports from this deployment, isolated in its own schema and service |

## Adding a decision

Create `wiki/adr/ADR-NNN-short-title.md` with:

1. status and date;
2. context;
3. decision;
4. consequences, including negative tradeoffs;
5. alternatives considered;
6. supersession links when applicable.

Add it to this index and `_Sidebar.md`. Do not rewrite an accepted ADR to hide a changed decision; mark it superseded and add a new record.
