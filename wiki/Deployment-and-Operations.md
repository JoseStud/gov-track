# Deployment and operations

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
| Download policy | extractor | `ALLOWED_DOWNLOAD_HOSTS`, `MAX_DOWNLOAD_MB`, `APP_USER_AGENT` |
| Processing | extractor and n8n | `OCR_TEXT_THRESHOLD`, `WHISPER_MODEL`, `WHISPER_TIMEOUT_SECONDS` |
| Whisper bounds | extractor | `MAX_AUDIO_MB`, `MAX_WHISPER_AUDIO_SECONDS` |
| Model provider | n8n | `ANTHROPIC_API_KEY`, model names |
| Video sources | n8n | `YOUTUBE_CHANNEL_CONGRESO` (shared Senado/Cámara channel) and the per-body `YOUTUBE_CHANNEL_*` IDs; `YOUTUBE_CHANNEL_ASAMBLEA_BOLIVAR` stays blank — that body has no videos |

Secrets belong in environment or a secret manager, never workflow JSON or Markdown.

## Bootstrap sequence

1. Copy `.env.example` to `.env` and replace default credentials.
2. Build and start the Compose services.
3. Confirm all health checks.
4. Apply `001_init.sql` if the database volume already existed.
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

The initial migration is mounted into `/docker-entrypoint-initdb.d` and runs automatically only for a fresh Postgres volume. Existing installations must run migrations explicitly.

Future migrations should be separate, ordered files. Apply them before deploying web or workflow changes that depend on the new schema. Prefer additive changes and backfills before making constraints mandatory.

## Backup and recovery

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

The October 1 archive reset must follow [Preproduction reset and activation](Preproduction-Reset.md).
Do not truncate before the seven corrected workflows are installed, paused, and idle.
