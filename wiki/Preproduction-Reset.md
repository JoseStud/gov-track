# Preproduction reset and activation

The October 1 fixes are implemented in migration `013_source_revisions_and_video_sessions`
and the seven existing workflow exports. `make test` requires extractor regressions,
workflow regressions, TypeScript, a production build, migration replay on disposable
Postgres, database regressions, and an isolated n8n 2.38.7 run with a mocked model.
It never uses the archive or the separate n8n database.

## Current rollout blocker

On October 1, the local `daily-hub-n8n-1` container was restarting with
`EACCES: permission denied, open '/home/node/.n8n/config'`. Its mounted configuration
directory was empty and owned by root. Read-only inspection of its configured `n8n`
database found no `workflow_entity` table. The seven deployed workflow IDs and their
credentials therefore could not be recovered from that instance. No live migration,
service replacement, archive truncation, ingestion run, or schedule activation has been
performed. Restore the intended n8n installation and configuration before rollout.
Do not create duplicate workflows to work around the missing deployment.

## Sequence after restoring the intended n8n installation

1. Run `make test`. Supply the existing deployment's environment/configuration;
   retain provider endpoints, model IDs, retry limits, and ingestion windows.
2. Set `N8N_BASE_URL` and `N8N_API_KEY`, then run
   `python scripts/prepare-preproduction.py`. It requires exactly one existing workflow
   matching each export, preserves its Postgres credentials, pauses the seven workflows,
   waits for running executions, rejects waiting executions, and replaces graphs under
   the same IDs. Other workflows are untouched. A failure leaves Congreso paused.
3. Run `make migrate`, then `docker compose up -d --build extractor web`.
   Check the extractor and web health. Confirm all seven workflows remain inactive
   and there are no active/waiting executions or archive processing leases.
4. Run the explicit reset against the **archive** container:

   ```bash
   docker exec -i congreso-watch-postgres-1 psql -v ON_ERROR_STOP=1 \
     -U congreso -d congreso_watch < scripts/reset-preproduction.sql
   docker compose up -d --force-recreate web
   ```

   The reset preserves bodies, roles, schema, and migration history. It truncates only
   the ten named archive tables and clears provider cooldown/error counters. There is
   no `CASCADE`, volume deletion, or connection to the n8n database.
5. Run a fresh bounded ingestion cycle manually in the n8n editor: WordPress, Senado,
   video ingestion, extraction, summarization, bills/sessions, then digest. Repeat the
   processing stages for the newly ingested rows until this cycle is displayed.
   Do not run historical backfill. Inspect incomplete work: successful chunk checkpoints
   must remain, and an incomplete set must never generate a final summary.
6. Verify homepage/body feeds contain document and video records sorted by publication;
   video detail and search work; bill links use UUIDs; stages reflect each bill's local
   evidence; sessions show separate agenda/acta/video summaries, each with its own link
   and coverage disclosure; counts agree with nonduplicate documents created within
   24 hours regardless of cursor count. Check stale failures cannot clear newer leases.
7. Activate the existing seven workflows. Their exported hourly schedules remain
   staggered at minutes 7, 19, 31, 43, and 53; processing schedules retain existing
   intervals. Record cycle results in `open-issues.md` before declaring rollout complete.

Session dates come from explicit source text, never upload timestamps. Corporation
identity must also be unambiguous. Multiple videos can link to the same session;
ambiguous videos remain available independently. Session pages reuse each source's
existing summary and make no additional model call. Revised sources clear extraction,
leases, attempts, bill-processing state, and their old bill/session evidence. Displayed
summaries must match the current file/transcript hash; unchanged extracted bytes reuse
an existing summary for the configured model.
