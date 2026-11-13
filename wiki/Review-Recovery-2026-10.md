# October review fixes and archive recovery

The four review fixes and offline recovery command are implemented in the prepared working-tree patch. Local validation is **verified 2026-10-04** as listed below; Postgres/n8n integration and deployment are still pending. No live records were changed and no transcription or model requests were made during this work.

## Behavior

- Extraction and summarization accept the same trimmed primary-plus-fallback model list. Before claiming a document, the summarizer restores unlocked `extracted` rows with an accepted current-hash summary to `summarized`, clearing attempts and processing errors. Failed rows and leases are left alone. Source revisions stay intact; ordinary bill processing rebuilds associations invalidated by source changes.
- WordPress advances its modification cursor from every traversed item with a valid modification time, including excluded ZIPs and placeholders. Empty, undated, and older reconciliation batches preserve the cursor. Document writes and the cursor remain in one statement/transaction.
- Video discovery refreshes title, URL, attribution, and joint membership independently of primary-body changes. It replaces discovery-owned metadata keys and preserves unrelated metadata. RSS timestamps outrank title dates; title dates outrank first-seen estimates. Legacy dates without provenance change only for RSS evidence. Polling never replaces first-seen time.
- Transcribed videos reconcile their session link on each metadata pass using the shared explicit-identity parser. Ambiguous identities clear the link, preserving session rows and document evidence. A transcript save locks the video and compares its claimed title/body against current metadata before changing the link; stale saves leave that link for the next metadata pass. Discovery preserves transcripts, summaries, processing status, and leases.
- Extractor error responses close without reading their unused bodies. Upstream 4xx still maps to 422 and 5xx to 502; successful downloads retain their streaming size cap.

Migration `017_video_discovery_refresh.sql` supplies `refresh_video_discovery`, used by both discovery and archive recovery. Workflow node IDs, connections, and credential references are preserved. `refiled` counts only actual body changes; `metadata_updated` counts metadata-only changes, and `session_relinked` reports association changes separately.

## Offline recovery

Run from the project root with installed web dependencies and a writer `DATABASE_URL`. Supply the same `YOUTUBE_CHANNEL_*` configuration as the deployed video workflow. Keep credentials in the existing environment or `.env`; do not put values in logs or this wiki.

```bash
node --env-file=.env scripts/recover-video-metadata.js
node --env-file=.env scripts/recover-video-metadata.js --apply
node --env-file=.env scripts/recover-video-metadata.js
```

The first and last commands are previews. Each record is evaluated by the exported ingestion parser and SQL writer inside a transaction that preview rolls back, including any proposed session insertion. `--apply` commits each record, making interrupted runs safe to repeat. Keyset pagination bounds the archive scan. The command rechecks stored evidence under locks, skips leased or concurrently changed records, and reports unknown channels or unresolvable attribution without guessing. An ambiguous session identity is reported and its invalid association can be cleared; it does not invent a date or corporation.

Recovery uses archived title/channel evidence, without fetching YouTube or calling the extractor or a model. Source titles unavailable locally can only be corrected by normal rediscovery. Review the final `changed`, `skipped`, and `ambiguous` counts; an unchanged second apply/preview should show `changed: 0`. Leased or ambiguous records can still appear in subsequent reports.

Stranded document summaries repair automatically on the next summarization pass. Stalled WordPress cursors advance through ordinary ingestion. Neither needs an archive reset or historical model/transcription replay.

## Rollout (separate from this implementation)

1. Complete `make test` on a host with Docker access and the pinned extractor image. Back up the archive using the existing operating procedure.
2. Pause and drain `wf-ingest-wp`, `wf-ingest-video`, `wf-extract`, `wf-summarize`, and downstream `wf-bills` executions.
3. Apply pending migrations with `make migrate`, including `017`, before importing the new video workflow. Import the four changed exports while preserving deployed workflow IDs and attached credentials.
4. Rebuild the extractor with `docker compose up -d --build extractor`.
5. Run the recovery preview, review the record-level output, then apply and preview again. Confirm `changed: 0` for stable eligible records and unchanged transcript/summary counts. The command has no HTTP/provider path.
6. Reactivate the affected schedules. Let normal summary repair and bill processing rebuild document associations; confirm the WordPress cursor advances beyond previously excluded batches.

Do not run the historical reset procedure for this repair.

## Verification and limits

Verified 2026-10-04 in a writable snapshot of the existing uncommitted working tree:

- All 16 workflow regression files pass, including the excluded-window/next-PDF cursor case, empty/undated/reconciliation batches, model-list parity, and archived video attribution/session parsing.
- TypeScript `tsc --noEmit --incremental false` passes.
- All six extractor download tests pass: error-stream non-consumption/closure for 404 and 500, success hashing/size limits, and redirects. The offline test environment used cached packages, including HTTPX 0.28.1, FastAPI 0.116.2 and pypdf 6.19.0; it is not the pinned production image.
- The full extractor suite collected 77 cases but timed out on the first TestClient startup. Its result remains unverified.
- The production build compiled the application, then failed reading TypeScript `--showConfig`; a direct child-process diagnostic reported `EPERM` with empty output. The production build is not verified.
- The disposable Postgres/n8n test command could not start because Docker socket/process access was denied. The new database regressions are included in `scripts/test-review-recovery.js`, invoked by `scripts/test-database.js`: they exercise source invalidation with fallback reuse, repaired associations, repair exclusions, cursor persistence, metadata/session changes, timestamp precedence, stale transcript completion, and recovery preview/apply/idempotency. They still need execution in the supported environment.

The actual repository at `~/Projects/Software/gov-track` was outside this session's writable roots. This wiki update and implementation are delivered in the patch; the original working tree and deployed archive remain untouched.
