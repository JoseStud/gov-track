# Task 1.1 read-only ingestion inventory

Prepared from the Pi checkout on 2026-12-08 for a future read-only session on Arch (`anxiarch`). The documented live project is `congreso-watch` at `/home/anxiarch/gov-track`. The release reference available on the Pi is `codex/ingestion-reliability` at `eaf42c4`. Its migration files, workflow exports, Compose definition, and migration runner match this checkout. [Project context](../../config.yaml) · [Task 1.1](tasks.md#1-before)

**Live verification is pending.** Every Arch check below is **unverified**, and task 1.1 remains open. Use the October record for historical comparison. [October 23 integration and deployment state](../../../open-issues.md#october-23-integration-and-deployment-state)

## Containers

From a local session on Arch using its local Docker context, capture the start and end time in UTC, hostname, and command output. The repository defines `postgres`, `extractor`, and `web`. Capture each service's container ID, image, state, and health, including exited containers and any expected service missing from the listing. The label filter selects the documented project without loading its Compose environment file. [Compose definition](../../../docker-compose.yml) · [Health and observability](../../../wiki/Deployment-and-Operations.md#health-and-observability)

```bash
date -u +'%Y-%m-%dT%H:%M:%SZ'
hostname
docker ps -a --filter 'label=com.docker.compose.project=congreso-watch' \
  --format '{{.ID}}\t{{.Label "com.docker.compose.service"}}\t{{.Image}}\t{{.Status}}'
```

Desktop n8n runs outside the Compose project. Record its instance identity and runtime state separately. For a known Arch n8n container, `docker ps -a --filter "id=$n8n_id"` shows its state after setting `n8n_id` to that container's ID. If the service or instance cannot be identified, record the evidence gap. Task 1.2 is the decision about which n8n instance will run the release. [Deployment topology](../../../wiki/Deployment-and-Operations.md#topology) · [Proposal open questions](proposal.md#open-questions)

## Migration ledger and archive counts

On Arch, set `postgres_id` to the running `postgres` container ID from the container check. The query uses the database and user names already set in that container. It opens one read-only snapshot with UTC timestamps and reports a missing ledger explicitly. Capture the output and exit status. [Migration runner](../../../scripts/migrate.sh) · [Archive schema](../../../db/migrations/001_init.sql)

```bash
docker exec -i "$postgres_id" sh -c '
  PGPASSFILE=/dev/null exec psql -X -w -v ON_ERROR_STOP=1 -P pager=off -P null=NULL \
    -h /var/run/postgresql -U "$POSTGRES_USER" -d "$POSTGRES_DB"
' <<'SQL'
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SELECT now() AS observed_at_utc, current_database() AS database_name;

SELECT to_regclass('public.schema_migrations') IS NOT NULL AS has_ledger \gset
\if :has_ledger
SELECT version, applied_at FROM public.schema_migrations ORDER BY version;
\else
\echo public.schema_migrations is absent
\endif

SELECT 'documents' AS archive_table, count(*) AS total, max(created_at) AS newest_created_at
FROM public.documents
UNION ALL
SELECT 'videos', count(*), max(created_at)
FROM public.videos
UNION ALL
SELECT 'summaries', count(*), max(created_at)
FROM public.summaries;

SELECT status, count(*) AS total FROM public.documents GROUP BY status ORDER BY status;
SELECT status, count(*) AS total FROM public.videos GROUP BY status ORDER BY status;
ROLLBACK;
SQL
```

Compare the ledger's `version` values to the exact filename stems below. Record missing and extra entries and the `applied_at` timestamps. A missing ledger leaves the application status unknown because the fresh-volume initializer can run migrations before the migration runner creates the ledger. Record table totals and the separate status breakdowns so the historical counts labeled “new” and “extracted” stay distinguishable from total row counts. [Migration strategy](../../../wiki/Deployment-and-Operations.md#migration-strategy) · [Migration runner](../../../scripts/migrate.sh)

| Expected release file | Expected `schema_migrations.version` |
| --- | --- |
| `001_init.sql` | `001_init` |
| `002_failure_tracking.sql` | `002_failure_tracking` |
| `003_summary_chunks.sql` | `003_summary_chunks` |
| `004_bounded_cold_start.sql` | `004_bounded_cold_start` |
| `005_model_backoff.sql` | `005_model_backoff` |
| `006_provider_state.sql` | `006_provider_state` |
| `007_llm_provider_key.sql` | `007_llm_provider_key` |
| `008_classifier_provider_key.sql` | `008_classifier_provider_key` |
| `009_document_duplicate_status.sql` | `009_document_duplicate_status` |
| `010_summary_metadata.sql` | `010_summary_metadata` |
| `011_search_vector_trigger.sql` | `011_search_vector_trigger` |
| `012_web_readonly_role.sh` | `012_web_readonly_role` |
| `013_source_revisions_and_video_sessions.sql` | `013_source_revisions_and_video_sessions` |
| `014_per_run_leases.sql` | `014_per_run_leases` |
| `015_llm_fallback_models.sql` | `015_llm_fallback_models` |
| `016_decode_document_titles.sql` | `016_decode_document_titles` |
| `017_video_discovery_refresh.sql` | `017_video_discovery_refresh` |

## Desktop n8n workflow copies

In the existing Arch n8n session, use the Workflows list to match each exact display name. Check all visible projects and pages, including archived copies where visible. Capture one row per copy with its name, workflow ID, active flag (`true`, `false`, or `unverified`), and any archive or status label shown in the UI. Tally copies and active copies by name. Record visibility limits or an unavailable status with the evidence. Each local export has `active: false`. The live flags come from the desktop instance. [Workflow exports](../../../n8n/workflows) · [October 23 integration and deployment state](../../../open-issues.md#october-23-integration-and-deployment-state)

| Export | Exact n8n display name | Live copy count and flags |
| --- | --- | --- |
| `wf-bills.json` | Congreso Watch · Proyectos y sesiones | Unverified |
| `wf-digest.json` | Congreso Watch · Digest diario | Unverified |
| `wf-extract.json` | Congreso Watch · Extraer PDF y OCR | Unverified |
| `wf-ingest-senado.json` | Congreso Watch · Ingesta Senado Joomla | Unverified |
| `wf-ingest-video.json` | Congreso Watch · Ingesta de video | Unverified |
| `wf-ingest-wp.json` | Congreso Watch · Ingesta WordPress | Unverified |
| `wf-summarize.json` | Congreso Watch · Resumir documentos y videos | Unverified |

| Observation time (UTC) | Exact name | Workflow ID | Active flag | UI status or archive label |
| --- | --- | --- | --- | --- |
| Pending | | | Unverified | |

## Evidence to record

Keep the dated container and SQL output and the per-copy workflow table with the inventory. Record errors and access gaps next to the affected result. Capture only container metadata, database aggregates and ledger entries, and workflow identity and state.

| Evidence | Last recorded on Arch, 2026-10-23 | Fresh Arch result |
| --- | --- | --- |
| UTC observation window, hostname, release or deployed revision if known | `anxiarch`, 2026-10-23 | Unverified |
| Application containers and separate desktop n8n state | Healthy application containers and running desktop n8n | Unverified |
| Ledger versions and timestamps, missing and extra entries | Through `016` recorded, `017` pending | Unverified |
| Documents and videos, totals, status counts, newest `created_at` in UTC | 193 new documents, 25 new videos, 20 extracted videos. Newest document and video creation on September 21 UTC. | Unverified |
| Summary count | Zero | Unverified |
| n8n instance, per-copy IDs and active flags, counts per name | Two copies per name, all inactive | Unverified |

The task file also records a Pi-to-Arch access attempt on 2026-11-19. The archive and workflow baseline above still comes from 2026-10-23. [Task 1.1](tasks.md#1-before) · [October 23 integration and deployment state](../../../open-issues.md#october-23-integration-and-deployment-state)
