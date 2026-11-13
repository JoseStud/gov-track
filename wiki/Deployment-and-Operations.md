# Deployment and operations

Operate the archive through ordered migrations and coordinated workflow imports. Current
implementation, validation, and desktop rollout state are recorded in
[the October review and recovery runbook](Review-Recovery-2026-10.md), verified 2026-10-23.

## Topology

The repository's Compose project runs Postgres, the extractor, and the web application. n8n is deliberately external because the target environment already operates it.

```mermaid
flowchart TB
    subgraph N8NStack[n8n runtime]
        N8N[n8n]
    end
    subgraph AppStack[congreso-watch Compose project]
        PG[(postgres:16-alpine)]
        EX[extractor:8099]
        WEB[web:3000]
    end
    N8N --> PG
    N8N --> EX
    WEB --> PG
    Public --> WEB
```

If n8n runs in another Docker network, attach both deployments to a private shared network or expose narrowly scoped host endpoints. Do not expose the extractor publicly without additional ingress controls.

## Configuration ownership

| Variable group | Consumed by | Examples |
|---|---|---|
| Database | Postgres, web, n8n credentials | `POSTGRES_*`, `DATABASE_URL`, `WEB_DB_PASSWORD`. `POSTGRES_PASSWORD` and `WEB_DB_PASSWORD` are required, with no defaults. `POSTGRES_PASSWORD` only takes effect on a new volume; on an existing one, `ALTER ROLE` first |
| Extractor | sidecar and n8n | `EXTRACTOR_URL`, `EXTRACTOR_API_KEY` |
| Download policy | extractor | `ALLOWED_DOWNLOAD_HOSTS`, `HTTP_DOWNLOAD_HOSTS`, `MAX_DOWNLOAD_MB`, `APP_USER_AGENT` |
| Processing | extractor | `OCR_PAGE_TEXT_THRESHOLD`, `WHISPER_MODEL`, `WHISPER_TIMEOUT_SECONDS` |
| Whisper bounds | extractor | `MAX_AUDIO_MB`, `MAX_WHISPER_AUDIO_SECONDS` |
| Model provider | n8n | `ANTHROPIC_API_KEY`, model names |
| Video sources | n8n | `YOUTUBE_CHANNEL_CONGRESO` (shared Senado/Cámara channel) and the per-body `YOUTUBE_CHANNEL_*` IDs; `YOUTUBE_CHANNEL_ASAMBLEA_BOLIVAR` stays blank — that body has no videos |

Secrets belong in environment or a secret manager, never workflow JSON or Markdown.

## Bootstrap sequence

1. Copy `.env.example` to `.env` and fill in the blank credentials (`POSTGRES_PASSWORD`, `WEB_DB_PASSWORD`, `EXTRACTOR_API_KEY`); see the README for the commands.
2. Build and start the Compose services.
3. Confirm all health checks.
4. Run `make migrate` to apply every pending migration if the database volume already existed.
5. Import all workflow JSON files into n8n.
6. attach the Postgres credential and configure environment variables.
7. Run each workflow manually in dependency order.
8. Repeat the chain and confirm idempotency before activating schedules.

## Health and observability

| Signal | Location | Meaning |
|---|---|---|
| Container health | `docker compose ps` | process-level availability |
| Extractor health | `GET /health` | FastAPI responsiveness |
| Source cursor | `source_cursors` | most recent successful source position and error |
| Workflow run | `ingestion_runs` | discovery/insert counts and execution failure |
| Document status | `documents.status` | backlog and processing failures |
| Lock age | `locked_at` | abandoned or slow work |

Recommended alerts:

- a normally active source has no successful run within its expected interval;
- Senado returns zero links;
- failed-document count grows continuously;
- old locks exceed the claim-expiry window;
- OCR or summary latency changes materially;
- Postgres storage or connection utilization crosses a safe threshold.

## Migration strategy

All migration files are mounted into `/docker-entrypoint-initdb.d` and run automatically only for a fresh Postgres volume. Existing installations must run `make migrate` explicitly; it records applied versions in `schema_migrations`.

Future migrations should be separate, ordered files. Apply them before deploying web or workflow changes that depend on the new schema. Prefer additive changes and backfills before making constraints mandatory.

A migration that changes a function the running workflows call breaks those workflows from the moment it is applied until the new exports are imported. Deactivate the affected workflows first, migrate, import, then reactivate.

### Upgrading to migration 014 (per-run leases)

`014_per_run_leases.sql` replaces the four-argument `lock_summary_subject` with a five-argument one that takes the lease. An old `wf-summarize` still running after the migration makes its first LLM call, then fails at the save and is charged an attempt. It claims three rows every five minutes, so even a short gap wastes calls and attempts, and a row that already had failures can end up `failed`. In order:

1. Deactivate `wf-summarize` in n8n and let its running executions finish (Executions list).
2. Run `make migrate`, and rebuild the extractor (`docker compose up -d --build extractor`): the new `wf-extract` sends it every PDF, including the ones it used to read itself.
3. Import the updated exports: `wf-extract`, `wf-bills`, `wf-summarize`, `wf-ingest-video` and `wf-digest` all changed in this release.
4. Reactivate `wf-summarize`.

The other workflows can stay active: the migration changes nothing they call, and an execution already running keeps its own definition until it ends.

Leases already held in the old form (a bare workflow name, no execution id) are released by each workflow's expired-lease sweep, which matches on the workflow name before the colon.

## Backup and recovery

For the October 2026 metadata and summary repairs, follow [October review recovery](Review-Recovery-2026-10.md). This path preserves the archive and requires migration 017 before the corrected video export (verified against prepared code 2026-10-04; rollout pending).

Back up Postgres rather than relying on source sites to remain available. At minimum preserve:

- schema and canonical tables;
- extracted text and hashes;
- summaries and bill events;
- source cursors and ingestion history.

Test restoration into a separate database. After restore, verify row counts, foreign keys, search indexes, four seeded bodies, and that re-running ingest produces no duplicates.

## Deployment changes

Deploy in dependency order:

1. database migrations;
2. extractor contract changes;
3. workflow updates;
4. web read-model changes.

Backward-compatible contracts allow the stages to overlap. A breaking sidecar response or schema rename requires coordinated rollout and should receive an ADR.

The current incremental release follows [October review fixes and archive recovery](Review-Recovery-2026-10.md).
The historical [preproduction reset](Preproduction-Reset.md) is a separate, destructive
procedure that requires an explicit decision to discard the archive.
