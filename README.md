# Congreso Watch

An activity-first archive for following what four Colombian legislative bodies publish and do. It ingests official PDFs and YouTube sessions, extracts/OCRs the source material, produces structured Spanish summaries, tracks project stages, and serves the result from Postgres through a Next.js site.

The tracked bodies are Cámara de Representantes, Senado de la República, Asamblea Departamental de Bolívar, and Concejo Distrital de Cartagena.

Architecture is documented as a Markdown wiki starting at [`wiki/Home.md`](wiki/Home.md), including system diagrams, data flow, workflow boundaries, deployment topology, quality attributes, and ADRs.

## What is included

- Idempotent Postgres schema with Spanish full-text search.
- Shared WordPress ingest workflow for Cámara, Asamblea, and Concejo.
- Isolated Senado/Joomla workflow with zero-result monitoring.
- OCR and video-transcript FastAPI sidecar.
- Structured map/reduce summaries and daily digests.
- Project/event extraction and session linking.
- One-time Socrata historical backfill.
- Responsive Next.js archive whose primary view is legislative activity, not search.

## Start locally

```bash
cp .env.example .env
# Generate the two database passwords and the extractor key. All three ship blank and are
# required: Compose refuses to start without the passwords, and the extractor refuses a
# key under 32 characters.
PG_PASSWORD="$(openssl rand -hex 24)"
perl -pi -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$PG_PASSWORD/; s/REPLACE_WITH_POSTGRES_PASSWORD/$PG_PASSWORD/g" .env
perl -pi -e "s/^WEB_DB_PASSWORD=.*/WEB_DB_PASSWORD=$(openssl rand -hex 24)/" .env
perl -pi -e "s/^EXTRACTOR_API_KEY=.*/EXTRACTOR_API_KEY=$(openssl rand -hex 32)/" .env
docker compose up -d --build
docker compose ps
curl http://localhost:8099/health
open http://localhost:3000
```

Postgres automatically runs every file in `db/migrations/` on a new volume. For an existing volume, run `make migrate` (`scripts/migrate.sh`): it applies each migration not yet recorded in the `schema_migrations` table, in file-name order, against the Compose `postgres` service. The first run on a database that predates the table replays every migration once rather than guessing which already ran, so migrations must stay idempotent. `012_web_readonly_role.sh` creates the SELECT-only `congreso_web` role the web app connects as; set `WEB_DB_PASSWORD` in `.env` before the first `docker compose up` or `make migrate`.

The Compose project does not run n8n because the deployment already has it. Follow [`n8n/README.md`](n8n/README.md) to import and configure the workflows.

## Services

| Service | Local address | Purpose |
|---|---|---|
| Web | `http://localhost:3000` | Activity, body, session, project, and search pages |
| Extractor | `http://localhost:8099` | PDF text/OCR and YouTube transcript endpoints |
| Postgres | `localhost:5432` | Source of truth and Spanish full-text index |

Postgres and the extractor are published on `127.0.0.1` only, so they are reachable from this machine but not from the network. Only the web port is published on all interfaces.

All extractor endpoints except `/health` require `x-api-key`. The extractor refuses to start if `EXTRACTOR_API_KEY` is unset, shorter than 32 characters, or still a placeholder, and `docker compose` itself refuses to run without it. Downloads are HTTPS-only (except for hosts named in `HTTP_DOWNLOAD_HOSTS`: the Senado serves no TLS, see [`n8n/README.md`](n8n/README.md#senado-over-plain-http)), host allow-listed, redirect-validated, and size-limited.

## Verify

```bash
# Static/unit checks
make test
cd web && npm install && npm run build

# Seeded bodies
psql "$PUBLIC_DATABASE_URL" -c "select slug, level, ingest_kind from bodies order by slug"

# Sidecar
curl -fsS http://localhost:8099/health
curl -fsS -X POST http://localhost:8099/pdf-text \
  -H "x-api-key: $EXTRACTOR_API_KEY" \
  -H "content-type: application/json" \
  -d '{"url":"https://www.asambleadebolivar.gov.co/wp-content/uploads/2026/08/Acta-001-Primera-sesion-comision-de-hacienda-Segundo-periodo-sesion-ordinaria-del-01-de-julio-del-2026.pdf"}'
```

The OCR test URL must belong to `ALLOWED_DOWNLOAD_HOSTS`. A successful response includes `text`, `sha256`, `ocr_used`, and `page_count`.

## Historical Cartagena backfill

This is deliberately separate from live ingest because dataset `2ajc-ca5x` is static:

```bash
python -m venv .venv
. .venv/bin/activate
pip install -r scripts/requirements.txt
python scripts/backfill_socrata.py --dry-run
python scripts/backfill_socrata.py --database-url "$PUBLIC_DATABASE_URL"
```

## Operating notes

- Use a real contact address in `APP_USER_AGENT`.
- Keep the WordPress request interval at or above one second.
- Back up Postgres; original URLs can disappear even when metadata remains.
- AI summaries and OCR text are aids, not authoritative records. The UI always exposes the original source.
- Gaceta del Congreso is not scraped in this release because its JSF/PrimeFaces flow requires a dedicated, stateful Phase 4 integration.
