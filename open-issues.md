# Open issues

Architectural review of Congreso Watch, 2026-09-20. Findings from a full read of the
schema, the extractor sidecar, all seven n8n workflows, the web layer, and the wiki.

Issues are grouped by severity and numbered `CW-nn` for reference. Each carries the
evidence that produced it and a concrete fix.

**Summary of counts:** 18 critical · 7 structural · 6 security · 20 minor (51 total).
**Status, verified 2026-10-23:** 46 addressed · 2 partially addressed (CW-09, CW-30) ·
3 open (CW-08, CW-21, CW-23). CW-27 now uses uploads-playlist discovery with RSS fallback
and bounded gap detection. Implementation and live activation remain separate; see
[the current delivery record](#october-23-integration-and-deployment-state).

**Remediation, 2026-09-20.** The agentic-workload subset has been applied on branch
`fix/agentic-workloads` — see [remediation-plan.md](remediation-plan.md) for the plan,
what was verified, and what deliberately was not. Addressed there:
CW-01, CW-02, CW-05, CW-06, CW-13, CW-24, CW-25, CW-31, CW-32, CW-33, CW-34, CW-35,
CW-36, CW-37, CW-38, CW-39, CW-40, CW-41, CW-42, CW-43. Everything else
in this document is still open. Two caveats carried over from that work: no change
inside an n8n workflow has been executed, because n8n runs outside this Compose
project; and CW-21 was left alone on purpose, because changing the model string
re-summarizes the whole archive.

**Second remediation pass, 2026-09-26**, same branch. Addressed: CW-03 (disclosure
only — the chunk ceiling is unchanged and is really 183,000 chars, because chunks
overlap), CW-04, CW-07, CW-09 (extractor tests now ship in a `test` image stage),
CW-10 (the repo has been under git since the first pass), CW-11 (`scripts/migrate.sh` /
`make migrate`), CW-12, CW-13 (container limits and loopback port), CW-14, CW-15, CW-16,
CW-17, CW-18, CW-19, CW-20, CW-22, CW-26, CW-27 (cursor, alarm and gap detection; the
weekly yt-dlp reconciliation is **not** built), CW-28, CW-29, CW-30 (explicit track
preference; both tracks are still downloaded when YouTube serves both) and CW-44.
**Still open:** CW-08, CW-21 (deliberately — it is a budget decision), CW-23, and the
unfinished halves of CW-09, CW-27 and CW-30 noted above. Workflow changes were verified by
node tests over the shipped node code and by running their SQL in rolled-back transactions
against the live Postgres; none were executed inside n8n. New operator settings:
`EXTRACTOR_API_KEY` is now required (32+ chars), `WEB_DB_PASSWORD`, and
`YOUTUBE_CHANNEL_CONGRESO`.

**Found while remediating.** CW-32, CW-33 and CW-34 were discovered by reading how the
model steps handle their own output.

**Found by running the workflows, 2026-09-20.** All seven were imported into n8n 2.38.7
against the live Postgres and extractor and executed individually. CW-35 through CW-39
came out of that, and all five are **▸ Measured**: they were observed, not inferred.
CW-35 and CW-36 each mean a workflow has never been able to complete even once.

**Empirical validation, 2026-09-20.** CW-02, CW-03 and CW-13 were re-tested against the
running stack and live YouTube sources; CW-24 through CW-31 were discovered by that
testing. Measured results, methodology and raw numbers are in
[Appendix C](#appendix-c--empirical-validation-2026-09-20). Findings marked
**▸ Measured** carry evidence rather than code reading; two of them revise the original
severity *downward*.

---

## Table of contents

- [Critical](#critical)
  - [CW-01 — No failure path anywhere in the pipeline](#cw-01--no-failure-path-anywhere-in-the-pipeline)
  - [CW-02 — Videos get exactly one transcription attempt, ever](#cw-02--videos-get-exactly-one-transcription-attempt-ever)
  - [CW-03 — Long documents are silently truncated at 192k chars](#cw-03--long-documents-are-silently-truncated-at-192k-chars)
  - [CW-04 — The dedupe branch creates permanently blank ghost rows](#cw-04--the-dedupe-branch-creates-permanently-blank-ghost-rows)
  - [CW-05 — WordPress cursor mixes `date` and `modified`, skipping documents](#cw-05--wordpress-cursor-mixes-date-and-modified-skipping-documents)
  - [CW-06 — Pipeline throughput is capped far below ingest rate](#cw-06--pipeline-throughput-is-capped-far-below-ingest-rate)
  - [CW-07 — Stored tsvector is recomputed on every row UPDATE](#cw-07--stored-tsvector-is-recomputed-on-every-row-update)
  - [CW-24 — The Whisper fallback is broken in the shipped image](#cw-24--the-whisper-fallback-is-broken-in-the-shipped-image) ▸
  - [CW-25 — Aborted transcriptions orphan uncancellable threads](#cw-25--aborted-transcriptions-orphan-uncancellable-threads) ▸
  - [CW-26 — Channel→body attribution is impossible as designed](#cw-26--channelbody-attribution-is-impossible-as-designed) ▸
  - [CW-27 — Video ingest has no cursor, so outages lose videos permanently](#cw-27--video-ingest-has-no-cursor-so-outages-lose-videos-permanently)
  - [CW-33 — The title classifier fails closed, deleting documents silently](#cw-33--the-title-classifier-fails-closed-deleting-documents-silently)
  - [CW-35 — Cold-start ingestion cannot complete, and retries forever](#cw-35--cold-start-ingestion-cannot-complete-and-retries-forever) ▸
  - [CW-36 — The video RSS parser has never worked](#cw-36--the-video-rss-parser-has-never-worked) ▸
  - [CW-40 — A provider rate limit permanently fails good documents](#cw-40--a-provider-rate-limit-permanently-fails-good-documents) ▸
  - [CW-43 — Summaries are attributed to a model that may not have written them](#cw-43--summaries-are-attributed-to-a-model-that-may-not-have-written-them) ▸
  - [CW-45 — Any 429 or 503 during extraction pauses all LLM work](#cw-45--any-429-or-503-during-extraction-pauses-all-llm-work) ▸
  - [CW-46 — One OCR-heavy batch saturates the extractor](#cw-46--one-ocr-heavy-batch-saturates-the-extractor) ▸
- [Structural](#structural)
  - [CW-47 — Leases identify the workflow, not the run](#cw-47--leases-identify-the-workflow-not-the-run)
- [Security](#security)
  - [CW-48 — n8n downloads PDFs without the extractor's protections](#cw-48--n8n-downloads-pdfs-without-the-extractors-protections)
  - [CW-49 — The Whisper audio download is unbounded](#cw-49--the-whisper-audio-download-is-unbounded)
- [Minor](#minor)
  - [CW-28 — No relevance filter on video](#cw-28--no-relevance-filter-on-video) ▸
  - [CW-29 — The Asamblea de Bolívar channel is empty](#cw-29--the-asamblea-de-bolívar-channel-is-empty) ▸
  - [CW-30 — Every caption track is downloaded twice](#cw-30--every-caption-track-is-downloaded-twice) ▸
  - [CW-31 — No way to force or redo a transcription](#cw-31--no-way-to-force-or-redo-a-transcription)
  - [CW-32 — `stop_reason` is never checked, and the error message misdirects](#cw-32--stop_reason-is-never-checked-and-the-error-message-misdirects)
  - [CW-34 — A reduce-step failure discards every paid map call](#cw-34--a-reduce-step-failure-discards-every-paid-map-call)
  - [CW-39 — Video ingest has no throttle and trips YouTube bot detection](#cw-39--video-ingest-has-no-throttle-and-trips-youtube-bot-detection) ▸
  - [CW-41 — The provider switch is all-or-nothing, which is the wrong granularity](#cw-41--the-provider-switch-is-all-or-nothing-which-is-the-wrong-granularity) ▸
  - [CW-42 — The pipeline was welded to one vendor's API shape](#cw-42--the-pipeline-was-welded-to-one-vendors-api-shape) ▸
  - [CW-44 — An empty claim still produces an error item](#cw-44--an-empty-claim-still-produces-an-error-item) ▸
  - [CW-50 — `force_ocr` cannot re-OCR pages that already have text](#cw-50--force_ocr-cannot-re-ocr-pages-that-already-have-text) ▸
  - [CW-51 — Smaller inconsistencies: listings, the digest, default passwords, pytest](#cw-51--smaller-inconsistencies-listings-the-digest-default-passwords-pytest)
- [Appendix A — Failure-path patch](#appendix-a--failure-path-patch)
- [Appendix B — What is working well](#appendix-b--what-is-working-well)
- [Appendix C — Empirical validation (2026-09-20)](#appendix-c--empirical-validation-2026-09-20)

---

## Critical

### CW-01 — No failure path anywhere in the pipeline

**Severity:** critical · **Area:** all workflows, schema

`document_status` declares a `'failed'` value (`db/migrations/001_init.sql:32`).
`documents.error_message`, `videos.error_message` and `ingestion_runs.error_message`
all exist (lines 95, 144, 235). **Nothing in the system ever writes any of them.**

Verification:

```
$ grep -ro "error_message" n8n/workflows/ | sort | uniq -c
      1 n8n/workflows/wf-extract.json:error_message

$ grep -o '"onError":"[^"]*"\|"retryOnFail":[a-z]*\|"alwaysOutputData":[a-z]*' n8n/workflows/*.json
      (no output)
```

The single `error_message` occurrence is `error_message = NULL` in the *success*
branch of `Guardar extracción`. No node in any of the seven workflows sets
`retryOnFail`, `onError`, or `alwaysOutputData`.

**Consequence.** When `Validar resumen parcial` throws
`Claude devolvió JSON inválido`, the n8n execution dies mid-flight. The row keeps
`locked_at` set. Thirty minutes later the lease expires, the claim query picks the
same row up again, and the same failure repeats — forever. There is no attempt
counter, no dead-letter state, no operator visibility. A PDF that reliably breaks
`ocrmypdf`, or a document that reliably yields unparseable JSON, becomes a permanent
poison pill that re-bills the Anthropic API every 30 minutes indefinitely.

The same applies to `wf-extract` (20-minute lease) and `wf-bills` (20-minute lease).

`wiki/Quality-Attributes.md` claims *"OCR/model timeout → claimed row retains error
and expires"*. The row retains no error. The wiki documents behaviour the code does
not have.

**Fix.** See [Appendix A](#appendix-a--failure-path-patch) for the full patch. In
outline:

1. Add `attempts integer NOT NULL DEFAULT 0` to `documents` and `videos`.
2. Increment `attempts` in the claim query, not on success.
3. Add a terminal transition to `status = 'failed'` once `attempts >= 3`.
4. Give every fallible node an error output that writes `error_message` and releases
   the lease.
5. Exclude `status = 'failed'` from all claim queries, and surface the count in the
   web `source-panel`.

---

### CW-02 — Videos get exactly one transcription attempt, ever

**Status: FIXED.** An earlier revision of this document listed CW-02 among the addressed
issues when only `retryOnFail` had been added — that did nothing about the structural
problem below, and the claim was wrong. Transcription is now driven by a claim on
`videos` with a lease, an attempt counter and a terminal state, so a video that fails
today is retried tomorrow. Verified by draining a 45-video backlog across three runs.

**Severity:** critical · **Area:** `n8n/workflows/wf-ingest-video.json`

The workflow is an unbranched straight line:

```
Cada hora · videos → Configurar feeds → Separar feeds → Descargar YouTube RSS
  → Interpretar entradas RSS → Insertar videos nuevos → Obtener transcripción
  → Guardar transcripción
```

`Insertar videos nuevos` is:

```sql
INSERT INTO videos (...) VALUES (...)
ON CONFLICT (platform, external_id) DO NOTHING
RETURNING id, body_id, title, source_url;
```

On the first run a new video returns a row and flows into `Obtener transcripción`.
On every subsequent run the conflict fires, `DO NOTHING` returns zero rows, and the
transcribe node receives no input.

Nothing else in the system ever claims `videos WHERE status = 'new'`.
`wf-summarize`'s `Reclamar video transcrito` filters on `v.status = 'extracted' AND
v.transcript IS NOT NULL`. So a video whose transcription fails is orphaned
permanently, with no record of why.

One yt-dlp hiccup, one 30-minute Whisper timeout, one transient 429 from YouTube, and
that session's video is lost from the archive with a green status light.

This is asymmetric with the document path, which at least has a lease and a retry.

**Secondary problem.** Transcription runs *inline and sequentially* inside the hourly
ingest, with `"timeout": 1800000` (30 minutes) per item. Ten new videos in one hour
means up to five hours of Whisper in a single execution, blocking the next scheduled
run.

**Fix.** Split transcription into its own claim-based workflow, mirroring
`wf-extract`:

```sql
WITH candidate AS (
  SELECT id FROM videos
  WHERE status = 'new' AND attempts < 3
    AND (locked_at IS NULL OR locked_at < now() - interval '45 minutes')
  ORDER BY published_at DESC NULLS LAST
  FOR UPDATE SKIP LOCKED LIMIT 1
)
UPDATE videos v SET locked_at = now(), locked_by = 'wf-transcribe', attempts = v.attempts + 1
FROM candidate c WHERE v.id = c.id
RETURNING v.id, v.source_url, v.title;
```

`wf-ingest-video` then only discovers and inserts; it never calls the sidecar.

**▸ Measured 2026-09-20 — severity raised.** Testing confirmed the fire-once behaviour
*and* found that the path it fires into is broken in every case that reaches it:

- The caption path succeeds **96.7%** of the time (58/60 sampled videos), so most videos
  never need Whisper — see [Appendix C](#appendix-c--empirical-validation-2026-09-20).
- For the remaining ~3%, the Whisper fallback **fails 100% of the time** on a missing
  dependency ([CW-24](#cw-24--the-whisper-fallback-is-broken-in-the-shipped-image)).
- The two caption misses in the sample were not random: one was a **249-minute** session.
  Misses skew toward exactly the videos most expensive to fall back on.
- Even with CW-24 fixed, a 249-minute video needs ~57 min at the measured 0.23x realtime,
  against n8n's 30-minute timeout — it can never complete
  ([CW-25](#cw-25--aborted-transcriptions-orphan-uncancellable-threads)).

So for long caption-less videos the current system has no succeeding path at all, and
CW-01's missing failure state means the loss is silent. The claim-based rework above is
necessary but not sufficient; CW-24 and CW-25 must land with it.

---

### CW-03 — Long documents are silently truncated at 192k chars

**Severity:** critical · **Area:** `n8n/workflows/wf-summarize.json`, node `Crear fragmentos`

```js
const size = 12000;
const overlap = 600;
for (let start = 0; start < text.length && chunks.length < 16; start += size - overlap)
  chunks.push(text.slice(start, start + size));
```

16 chunks × 12,000 characters is a hard ceiling of **192,000 characters**. Anything
past that is discarded without a trace: no metadata flag, no `page_count` comparison,
no warning in the UI, no row in any table recording that it happened.

A 400-page acta — precisely the kind of document that most needs summarizing — has its
tail silently dropped. The reader sees a confident summary with no indication it covers
two-thirds of the record.

This directly contradicts the product's stated premise. `README.md` and
`wiki/Quality-Attributes.md` both lead on provenance and fidelity; the system already
discloses `ocr_used` for exactly this reason. Truncation is a larger fidelity
compromise than OCR and is disclosed nowhere.

**▸ Measured 2026-09-20 — severity revised DOWN for video.** The original text implied
video transcripts routinely truncate. They do not, today. Across 60 sampled videos
(53 hours of material, longest 250 min):

| metric | measured |
|---|---|
| speech density | ~693 chars/min |
| implied ceiling | ~277 min of continuous speech |
| longest transcript observed | 148,934 chars (14 of 16 chunks, a 215-min session) |
| videos exceeding the ceiling | **0 / 60** |

The headroom is real but thin — a 4.6-hour plenary truncates, and Colombian sessions do
run that long. Treat this as a latent defect for video rather than an active one.

**The document path is untested and remains the live risk.** An OCR'd 400-page acta
plausibly exceeds 192k chars where a 3.5-hour video does not, because OCR text carries
headers, footers, line noise and page furniture that speech does not. Nothing in this
round measured a real scanned acta; that check is still outstanding.

**Fix.**

1. In `Crear fragmentos`, detect the overflow and carry it forward:

```js
const MAX_CHUNKS = 16;
const needed = Math.ceil(text.length / (size - overlap));
const truncated = needed > MAX_CHUNKS;
// ...
output.push({ json: { ...item.json, chunk, chunk_index: index + 1,
                      chunk_total: chunks.length, truncated,
                      chars_total: text.length,
                      chars_covered: Math.min(text.length, MAX_CHUNKS * size) } });
```

2. In `Preparar guardado`, write it into the summary row. `summaries` has no spare
   column, so either add `metadata jsonb` to `summaries` or write into
   `documents.metadata`:

```sql
UPDATE documents
SET metadata = metadata || jsonb_build_object(
  'summary_truncated', $9::boolean,
  'summary_chars_covered', $10::int)
WHERE $1 = 'document' AND id = $2::uuid;
```

3. Surface it in the UI next to the existing AI disclaimer in
   `web/app/sesion/[id]/page.tsx` and `web/components/ActivityRow.tsx`.

A second option — raise the ceiling and do a real hierarchical reduce — is the better
long-term answer, but the disclosure is the part that cannot wait.

---

### CW-04 — The dedupe branch creates permanently blank ghost rows

**Severity:** critical · **Area:** `n8n/workflows/wf-extract.json`, node `Guardar extracción`

```sql
WITH duplicate AS (SELECT id FROM documents WHERE sha256 = $2 AND id <> $1::uuid LIMIT 1)
UPDATE documents SET
  sha256   = CASE WHEN EXISTS (SELECT 1 FROM duplicate) THEN NULL ELSE $2 END,
  raw_text = CASE WHEN EXISTS (SELECT 1 FROM duplicate) THEN NULL ELSE $3 END,
  status   = CASE WHEN EXISTS (SELECT 1 FROM duplicate) THEN 'summarized'::document_status
                  ELSE 'extracted'::document_status END,
  metadata = CASE WHEN EXISTS (SELECT 1 FROM duplicate)
                  THEN jsonb_set(metadata, '{duplicate_of}', to_jsonb((SELECT id::text FROM duplicate)))
                  ELSE metadata END,
  ...
```

The intent — avoid re-extracting and re-summarizing byte-identical content — is right.
The implementation produces a row that is worse than either keeping or deleting it:

| Property | Value | Consequence |
|---|---|---|
| `status` | `'summarized'` | passes the homepage filter `status IN ('extracted','summarized')` at `web/lib/db.ts:48` |
| summary row | none exists for this `id` | the `LEFT JOIN LATERAL` yields `NULL`, so `tl_dr` is null |
| UI render | `"Resumen en proceso."` | shown forever; it is not in process |
| `raw_text` | `NULL` | `search_vector` degrades to title-only — effectively unsearchable |
| `metadata.duplicate_of` | set correctly | **never read** — no occurrence anywhere in `web/` |

So a duplicate becomes a permanent blank entry in the activity feed, unsearchable,
with a working pointer to its twin that nothing follows.

**Fix.** Treat a duplicate as a *redirect*, not a document. Two viable shapes:

- **Preferred.** Add `canonical_document_id uuid REFERENCES documents(id)`. Exclude
  `canonical_document_id IS NOT NULL` from every listing query. Have the detail route
  308 to the canonical row. This preserves the fact that the source published the same
  file twice — real provenance information worth keeping — without polluting the feed.

- **Minimal.** Add a `'duplicate'` value to `document_status` and use it instead of
  `'summarized'`. One line in the listing filters; no new column.

Either way `metadata.duplicate_of` needs a reader or it should not be written.

**Related race.** Two concurrent extracts of the same content both see no duplicate,
both attempt to write the same `sha256`, and one violates `documents_sha256_unique`
(`db/migrations/001_init.sql:106`). Currently masked by `LIMIT 1` claiming, so at most
one extractor runs — but that is a coincidence of CW-06, not a guarantee. Fixing CW-06
by raising the batch size exposes this. Handle it with `ON CONFLICT` or an advisory
lock on the hash.

---

### CW-05 — WordPress cursor mixes `date` and `modified`, skipping documents

**Severity:** critical · **Area:** `n8n/workflows/wf-ingest-wp.json`

The fetch filters on WordPress's `after` parameter, which applies to **post date**:

```
mime_type = application/pdf
after     = {{ new Date($json.last_seen_at).toISOString() }}
orderby   = date
order     = asc
per_page  = 100
```

The cursor advances by **modified date**, in `Normalizar lote`:

```js
const newest = documents.reduce((best, d) =>
  !best || new Date(d.modified_at || d.published_at) > new Date(best.modified_at || best.published_at)
    ? d : best, null);
// ...
last_seen_at: newest?.modified_at || first.last_seen_at
```

These are different fields. One document published in March but re-uploaded today
pushes `last_seen_at` forward to today. Every PDF published between the previous cursor
value and now that did not appear in that response window is skipped — **permanently**.
There is no re-scan, no gap detection, and `last_success_at` is still written, so the
web `source-panel` shows the body as healthy.

For an archive whose value proposition is completeness, an undetectable hole is the
worst available failure mode.

**Fix.** Pick one axis and use it on both sides.

- **Option A (recommended).** Filter on `modified_after` and advance by `modified_gmt`.
  Catches edits to previously-ingested files as well, which the `ON CONFLICT DO UPDATE`
  branch is already written to handle.

  ```
  modified_after = {{ new Date($json.last_seen_at).toISOString() }}
  orderby        = modified
  order          = asc
  ```

- **Option B.** Keep `after`/`date` and advance strictly by `published_at`:

  ```js
  last_seen_at: newest?.published_at || first.last_seen_at
  ```

Either way, subtract a safety margin from the cursor on write (`last_seen_at - interval
'6 hours'`) to absorb clock skew and late indexing. The unique constraint on
`(body_id, source, source_id)` makes re-reading free.

**Also add a gap probe.** A weekly job that requests a wide window and compares
`source_id` counts against what is stored would turn a silent hole into an alert.

---

### CW-06 — Pipeline throughput is capped far below ingest rate

**Severity:** critical · **Area:** `wf-extract`, `wf-summarize`, `wf-bills`

Every processing workflow claims exactly one row per tick:

| Workflow | Schedule | Batch | Ceiling | LLM calls per item |
|---|---|---|---|---|
| `wf-extract` | every 2 min | `LIMIT 1` | 30/hr | 0–1 (classifier) |
| `wf-summarize` | every 5 min | `LIMIT 1` | 12/hr | *n*+1 (map + reduce) |
| `wf-bills` | every 10 min | `LIMIT 1` | 6/hr | 0 |

Ingest is hourly across four bodies, plus the Socrata backfill, plus a real legislative
day. Twelve summaries per hour will not keep up. The queue grows monotonically.

Worse, all three claims are `ORDER BY published_at ASC` — oldest first. The homepage
renders newest first (`ORDER BY d.published_at DESC` at `web/lib/db.ts`). Under any
backlog the drain order is exactly inverted from the display order, so the view the
product is built around is the last to fill.

`LIMIT 1` also makes the `FOR UPDATE SKIP LOCKED` pointless: with a single worker there
is never contention to skip. The correct primitive is present and unused.

**Fix.**

1. Raise the claim batch to 5–10 rows and let n8n's item loop fan out:

```sql
WITH candidate AS (
  SELECT id FROM documents
  WHERE status = 'new' AND attempts < 3
    AND (locked_at IS NULL OR locked_at < now() - interval '20 minutes')
  ORDER BY published_at DESC NULLS LAST, created_at DESC
  FOR UPDATE SKIP LOCKED LIMIT 10          -- was 1
)
UPDATE documents d SET locked_at = now(), locked_by = 'wf-extract', attempts = d.attempts + 1
FROM candidate c WHERE d.id = c.id
RETURNING d.id, d.title, d.file_url, d.body_id, d.source_url;
```

2. Flip the claim order to `DESC` so recency drains first, which is what the product
   displays. Keep a separate low-priority backfill workflow on `ASC` for history.

3. Cap `wf-summarize` concurrency explicitly — it is the only stage with a real cost
   and rate limit behind it. n8n's per-workflow concurrency setting, or a semaphore
   row, is sufficient.

4. Add a backlog gauge: `SELECT status, count(*) FROM documents GROUP BY status`,
   surfaced next to the source panel. Without it, a growing queue is invisible.

---

### CW-07 — Stored tsvector is recomputed on every row UPDATE

**Severity:** critical (performance) · **Area:** `db/migrations/001_init.sql:101`

```sql
search_vector tsvector GENERATED ALWAYS AS (
  setweight(to_tsvector('public.spanish_unaccent', coalesce(title, '')), 'A') ||
  setweight(to_tsvector('public.spanish_unaccent', coalesce(raw_text, '')), 'B')
) STORED
```

On PostgreSQL 16 (`postgres:16-alpine` per `docker-compose.yml`), stored generated
columns are recomputed on **any** UPDATE to the row, regardless of whether the input
columns changed. There is no dependency-tracking optimization in this version.

Every lease acquisition therefore re-tokenizes the document's entire OCR text:

```sql
-- wf-summarize, every 5 minutes, on a row whose raw_text is fully populated
UPDATE documents d SET locked_at = now(), locked_by = 'wf-summarize' ...

-- wf-bills, every 10 minutes, status='summarized' so raw_text is present
UPDATE documents d SET locked_at = now(), locked_by = 'wf-bills' ...

-- wf-summarize save path
UPDATE documents SET status = 'summarized', locked_at = NULL, locked_by = NULL ...
```

For a 500-page scanned acta that is megabytes of text re-tokenized and the GIN index
entry rewritten, several times per document, purely to stamp a timestamp. It also
generates avoidable WAL and table bloat.

`wf-extract`'s claim is cheap by luck — `status = 'new'` rows have `raw_text IS NULL`.

**Fix.** Any of these, in increasing order of effort and payoff:

1. **Trigger instead of generated column.** Recompute only when `raw_text` or `title`
   actually changed:

```sql
ALTER TABLE documents DROP COLUMN search_vector;
ALTER TABLE documents ADD COLUMN search_vector tsvector;

CREATE FUNCTION documents_refresh_search_vector() RETURNS trigger AS $$
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector('public.spanish_unaccent', coalesce(NEW.title, '')), 'A') ||
    setweight(to_tsvector('public.spanish_unaccent', coalesce(NEW.raw_text, '')), 'B');
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER documents_search_vector_trg
  BEFORE INSERT OR UPDATE OF title, raw_text ON documents
  FOR EACH ROW EXECUTE FUNCTION documents_refresh_search_vector();
```

   Note this also fixes the hand-rolled `pg_attrdef` introspection block at
   `db/migrations/001_init.sql:110-126`, which exists solely to rebuild this generated
   column.

2. **Move the lease off the fat row.** A `document_locks (document_id, locked_at,
   locked_by, attempts)` table means claiming never touches `documents` at all. This is
   the cleaner separation — queue state and record state are different concerns that
   currently share a row.

3. **Move `raw_text` and `search_vector` to a `document_text` side table.** The main
   row becomes narrow and cheap for every listing query as well.

---

### CW-24 — The Whisper fallback is broken in the shipped image

**Severity:** critical · **Area:** `services/extractor/requirements.txt`
· **▸ Measured 2026-09-20**

Every request that falls through to Whisper returns HTTP 500:

```
File "/app/app/main.py", line 168, in _whisper_model
    from faster_whisper import WhisperModel
  File ".../faster_whisper/utils.py", line 8, in <module>
    import requests
ModuleNotFoundError: No module named 'requests'
```

**Root cause — an undeclared dependency that used to arrive transitively.**

- `faster-whisper==1.1.1` imports `requests` in `utils.py` but does **not** declare it.
  Its declared deps are `ctranslate2`, `huggingface-hub>=0.13`, `tokenizers`,
  `onnxruntime`, `av`, `tqdm` — no `requests`.
- It relied on `huggingface-hub` to pull `requests` in transitively.
- The constraint has **no upper bound**, so the image resolved `huggingface_hub 1.32.0`.
- **huggingface_hub 1.x dropped `requests` in favour of `httpx`.**

The dependency therefore vanished without a single line of project source or
`requirements.txt` changing. Confirmed in the running container:

```
$ docker compose exec extractor pip list | grep -iE "requests|huggingface|faster"
faster-whisper    1.1.1
huggingface_hub   1.32.0
(no requests)
```

**Why it went unnoticed.** The Whisper path is reached only for caption-less videos —
~3% of traffic (CW-13 table) — and `wf-ingest-video` is disabled entirely, because all
four `YOUTUBE_CHANNEL_*` variables in `.env.example` are blank. Combined with CW-01
(no failure state) and CW-02 (fire-once), an affected video is orphaned silently with a
green status light.

**Fix.** One line:

```diff
  faster-whisper==1.1.1
+ requests==2.32.3          # undeclared dep of faster-whisper 1.1.1 via utils.py
```

Verified: installing `requests` into the running container made the import succeed and a
full transcription complete (see [Appendix C](#appendix-c--empirical-validation-2026-09-20)).
Pinning `huggingface-hub<1.0` instead also works, but keeps the latent trap.

**The deeper problem is reproducibility.** Direct dependencies are pinned exactly while
the transitive set floats, so `docker compose build` from identical source produces
different environments on different days — silently, and only for a code path that runs
3% of the time. This needs a lockfile:

```bash
pip install uv && uv pip compile requirements.in -o requirements.txt --generate-hashes
```

Add a smoke test that imports the heavy optional paths at build time, so the image fails
to build rather than failing in production:

```dockerfile
RUN python -c "from faster_whisper import WhisperModel; import pypdf, yt_dlp"
```

---

### CW-25 — Aborted transcriptions orphan uncancellable threads

**Severity:** critical · **Area:** `services/extractor/app/main.py:184`
· **▸ Measured 2026-09-20**

`_transcribe_audio` is the only long-running operation in the sidecar with **no timeout
and no cancellation path**, in contrast to `_run` directly above it:

```python
async def _run(*args, timeout: int = 900):
    ...
    except TimeoutError:
        process.kill()          # subprocess: bounded and killable

async def _transcribe_audio(path, language):
    ...
    return await asyncio.to_thread(run_model)    # thread: neither
```

`asyncio.to_thread` dispatches to a `ThreadPoolExecutor`. Cancelling the awaiting
coroutine — which is exactly what a client disconnect does — abandons the future but
cannot interrupt the thread. It runs to completion regardless.

**Measured.** A transcription was started and the client aborted at 40 s, simulating
n8n's 30-minute timeout:

```
baseline CPU      2.99%
client gone       16:49:09
  +12s            CPU=386.63%  MEM=1.190GiB
  +36s            CPU=389.96%  MEM=1.189GiB
  +72s            CPU=385.97%  MEM=1.361GiB
returned to idle  16:54:26   -> 317s of orphaned work past the abort
final             CPU=0.09%
```

The thread ran the **entire** job to completion (~357 s total, matching the 344 s
standalone run) — it was not reaped or degraded, it simply finished and discarded the
result. Memory *grew* while no client was attached.

**It is also completely silent.** Grepping the extractor log for the abandoned request
returned nothing: no error, no warning, no line at all. n8n records a timeout, the
sidecar records nothing, and the CPU burn is untraceable to a request.

**Why it compounds.** For a 249-minute caption-less session: n8n hangs up at 30 min, the
thread keeps going ~27 min more, and CW-01's unbounded retry fires a *new* request on the
next tick. Each retry adds ~3.9 cores and ~1.3 GiB of permanently-orphaned work. Three
overlapping retries saturate a 12-thread host, with no concurrency cap (CW-13) and no
container limit.

**Fix.** Three independent changes, all small:

```python
# 1. Bound it. asyncio.wait_for alone does NOT stop the thread, so this must be
#    paired with (2) — otherwise you return an error while the CPU keeps burning.
text = await asyncio.wait_for(_transcribe_audio(...), timeout=1500)

# 2. Run Whisper as a subprocess via _run(), which already kills on timeout.
#    This is the only change that actually reclaims the CPU.
await _run("python", "-m", "app.transcribe_worker", str(path), language, timeout=1500)

# 3. Gate concurrency so retries cannot stack.
_TRANSCRIBE_SEM = asyncio.Semaphore(int(os.getenv("MAX_CONCURRENT_TRANSCRIBE", "1")))
```

Add a duration pre-check that refuses work guaranteed to be abandoned — at the measured
0.23x realtime against a 1500 s budget, anything over ~108 minutes of audio cannot
finish, and should return 413 immediately rather than burning an hour to produce nothing:

```python
if (info.get("duration") or 0) * 0.25 > timeout_budget:
    raise HTTPException(413, "Audio too long for the transcription budget")
```

---

### CW-26 — Channel→body attribution is impossible as designed

**Severity:** critical · **Area:** `n8n/workflows/wf-ingest-video.json`, node `Configurar feeds`
· **▸ Measured 2026-09-20**

The feed map assumes **one channel per body**:

```js
[ { body_id: '2e3f84bb-…', channel_id: $env.YOUTUBE_CHANNEL_CAMARA },
  { body_id: '4b8ea427-…', channel_id: $env.YOUTUBE_CHANNEL_SENADO },
  … ].filter(f => f.channel_id)
```

Every video from a feed is written with that feed's `body_id`. But the channel that
actually carries national plenary sessions — **Canal Congreso Colombia**,
`UCJfKMFp7dtO8mpHT56X0kJQ` — carries *both* national bodies:

```
9_IILEt6W1s | PLENARIA DEL SENADO DE LA REPÚBLICA - 16 DE SEPTIEMBRE DE 2026
DL6lHbtaSbc | PLENARIA DE LA CÁMARA DE REPRESENTANTES - 16 DE SEPTIEMBRE DE 2026
M8Bungfrkhs | COMISIÓN PRIMERA DE LA CÁMARA DE REPRESENTANTES - 16 de Septiembre de 2026
```

Same channel, same day, two different bodies. Whichever single `body_id` is configured,
**every** video from that channel is filed under it — so half the national sessions would
be attributed to the wrong legislative body. For an archive whose organising principle is
"what did *this body* do", that is a correctness failure, not a cosmetic one.

A further wrinkle: sessions live on the channel's **`/streams`** tab (they are live
broadcasts), not `/videos`. The RSS feed the workflow uses does include them, so
discovery works — but any future switch to `/videos` listing would silently miss every
session.

**Fix.** Attribution must come from the title, not the channel. Extend the feed config to
carry a body *resolver* rather than a fixed id:

```js
const BODY = {
  senado:  '4b8ea427-3af9-4989-8ae5-36e688871955',
  camara:  '2e3f84bb-5dcc-47fa-af76-e90ad9e96ef1',
};
function resolveBody(title, fallbackBodyId) {
  const t = title.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  if (/\bSENADO\b/.test(t)) return BODY.senado;
  if (/\bCAMARA\b|\bREPRESENTANTES\b/.test(t)) return BODY.camara;
  return fallbackBodyId;   // single-body channels keep working unchanged
}
```

Videos that resolve to neither should be rejected rather than defaulted — see
[CW-28](#cw-28--no-relevance-filter-on-video). Note this belongs in the sidecar per
[CW-08](#cw-08--business-logic-is-trapped-in-json-string-literals), not in another
JSON string literal.

---

### CW-27 — Video ingest has no cursor, so outages lose videos permanently

**Severity:** critical · **Area:** `n8n/workflows/wf-ingest-video.json`

**Status, verified 2026-10-23: addressed in code.** `/channel-videos` combines a bounded
uploads-playlist listing (100 entries by default, configurable up to 300) with RSS
timestamps and fallback. Every ingest uses that wider listing; cursor metadata retains
listed IDs and flags missing overlap with the previous run. The default age cutoff is
30 days. Outages beyond the configured listing window still require operator attention;
the implementation does not claim an exhaustive historical backfill. Parser, database,
and extractor regressions cover listing failures, first-seen times, and gap reporting.

The WordPress and Senado workflows both read and write `source_cursors`.
`wf-ingest-video` touches it **not at all** — its only Postgres nodes are
`Insertar videos nuevos` and `Guardar transcripción`. There is no cursor read, no cursor
write, and no `last_success_at` for any video feed.

Discovery is therefore bounded entirely by what YouTube's RSS endpoint returns:

```
https://www.youtube.com/feeds/videos.xml?channel_id=…   ->  15 most recent items, no pagination
```

Measured, Canal Congreso publishes roughly 10+ items/day across streams and programming.
At 15 items of history, an outage longer than **~36 hours** pushes videos out of the feed
window before they are ever seen. They are then unreachable: nothing re-scans, there is
no backfill path, and — because no cursor is written — no evidence a gap exists.

This is the same class of defect as
[CW-05](#cw-05--wordpress-cursor-mixes-date-and-modified-skipping-documents), and worse
in one respect: the WP cursor at least *records* a position that could be rewound.

It also means the `source-panel` on the homepage shows nothing for video feeds, because
that panel is driven entirely by `source_cursors`.

**Fix.**

1. Give each video feed a `source_cursors` row keyed `(body_id, 'youtube:<channel_id>')`,
   written on every run with `last_seen_at`, `last_success_at`, and a zero-result error
   mirroring the Senado alarm.
2. Add a reconciliation workflow — weekly is enough — that lists deeper history via the
   channel's uploads playlist rather than RSS, and inserts anything missing:

```bash
yt-dlp --flat-playlist --playlist-end 200 --print "%(id)s|%(title)s" \
  "https://www.youtube.com/channel/<id>/streams"
```

3. Surface video feeds in the source panel so a stalled feed is visible.

---

### CW-33 — The title classifier fails closed, deleting documents silently

**Severity:** critical · **Area:** `wf-extract` → `Aplicar clasificación`

```js
const docType = allowed.find(value => raw.includes(value)) || 'irrelevant';
```

`wf-summarize` claims with `d.doc_type <> 'irrelevant'`, and nothing ever revisits an
irrelevant row. So every classifier failure — an empty response, a chatty preamble, a
refusal, a retry budget exhausted — resolves to `irrelevant` and **removes the document
from the archive permanently**, with no error, no retry and no way to find it again.

This is the only defect in this document that destroys content rather than costing
money or time. It is also the only one the failure path in
[CW-01](#cw-01--no-failure-path-anywhere-in-the-pipeline) cannot catch, because nothing
fails: the node returns a valid label and the row proceeds happily to a state that
excludes it forever.

Two further problems in the same line:

- `raw` is lowercased but never unaccented. `resolución` does not contain `resolucion`,
  so the accented spelling — the one a Spanish-language model actually returns — falls
  into the black hole.
- `find` + `includes` returns the *first array element* appearing anywhere in the
  response. `"una agenda o acta"` classifies as `agenda`, because `agenda` is earlier in
  the array, not because it matched better.

**▸ Measured.** The real node code, run against nine plausible model responses:

| Model returns | Before | After |
|---|---|---|
| `acta` | `acta` | `acta` |
| `resolución` | **`irrelevant`** | `resolucion` |
| `Resolución.` | **`irrelevant`** | `resolucion` |
| `una agenda o acta` | **`agenda`** | retry (2 labels) |
| `` (empty) | **`irrelevant`** | retry (0 labels) |
| `Lo siento, no puedo clasificar esto.` | **`irrelevant`** | retry (0 labels) |
| `La etiqueta es: ponencia` | `ponencia` | `ponencia` |
| `irrelevant` | `irrelevant` | `irrelevant` |
| truncated at `max_tokens` | **`irrelevant`** | retry (truncation) |

Five of nine silently dropped the document. The accent case is not hypothetical: the
prompt lists unaccented labels, but nothing constrains the model to echo them, and the
node had no system prompt at all.

**Two more paths default into the same hole**, both also fixed:

- `Guardar extracción`'s parameters end with `$json.doc_type || 'irrelevant'`.
- `d.doc_type <> 'irrelevant'` evaluates to `NULL` — and therefore excludes — for any
  document whose `doc_type` is `NULL`. `IS DISTINCT FROM` is what `web/lib/db.ts`
  already uses for the same test.

**Fix.** Applied: accent-stripped whole-token matching, exactly one label required,
anything else throws into `Registrar fallo` so the lease retries it. `irrelevant` now
means the model said irrelevant, never that the model failed.

---

### CW-35 — Cold-start ingestion cannot complete, and retries forever

**Severity:** critical · **Area:** `wf-ingest-wp`, `db/migrations/001_init.sql` · **FIXED**

**▸ Measured.** `source_cursors.last_seen_at` defaults to the epoch, so the first run of
`wf-ingest-wp` against a fresh database asks the Cámara for every PDF published since
1970:

```
GET /wp-json/wp/v2/media?mime_type=application/pdf&after=1970-01-01T00:00:00.000Z
    &orderby=date&order=asc&per_page=100
x-wp-total: 8673        x-wp-totalpages: 87
```

The node paginates all 87 pages at the configured 1.1-second interval. Observed twice —
once through n8n, once by walking the pages directly — the site fails partway:

```
page 10 ok (24s) · page 20 ok (49s) · page 30 ok (74s)
FIRST FAILURE at page 39 -> HTTP 500 after 98s and 39 requests
```

The response body is a WordPress fatal-error page: *"Ha habido un error crítico en esta
web."* Individual pages fetched in isolation return 200 — it is the sustained crawl that
breaks it.

**Consequence.** The execution dies. Nothing partial is committed, so `last_seen_at`
stays at 1970, `last_success_at` and `last_error` stay `NULL`, and **zero documents are
ingested**. The next hourly run repeats exactly the same doomed crawl. A fresh
deployment never ingests anything, and the operator sees no error anywhere.

Confirmed directly after the failed run:

| | |
|---|---|
| `last_seen_at` | `1970-01-01 00:00:00+00` |
| `last_success_at` | `NULL` |
| `last_error` | `NULL` |
| `count(*) FROM documents` | `0` |

Seeding the cursor to 14 days ago and re-running succeeded immediately: 99 documents
across three bodies, all three cursors advanced. So the pipeline works — it just cannot
start.

This also violates the politeness property the wiki treats as a correctness
requirement: the cold start is a full-archive crawl of a government server, repeated
every hour, forever.

**Fix.** Applied, in three parts, and verified against a wiped database.

1. `004_bounded_cold_start.sql` defaults `last_seen_at` to `now() - interval '30 days'`
   and moves any existing epoch cursor that has never succeeded into the same window.
2. The feed is now filtered on `modified_after` and ordered by `modified`, the same axis
   the cursor advances on. That also closes
   [CW-05](#cw-05--wordpress-cursor-mixes-date-and-modified-skipping-documents): the old
   query filtered on `date` while advancing by `modified_gmt`, and a page cap would have
   turned that mismatch into large permanent gaps.
3. A per-run page cap (`WP_MAX_PAGES_PER_RUN`, default 10) bounds any single execution.
   Because the cursor resumes exactly where the run stopped, a capped run is one slice
   of an incremental catch-up rather than a lost run — which is also what makes a
   deliberate backfill safe: move a cursor back by hand and it walks forward a slice an
   hour, isolated from live polling exactly as the architecture intends.

**▸ Measured, on a wiped database and volume.** Cold start now completes in **12
seconds**, ingests **192 documents** across three bodies, and advances all three
cursors. A second run is a confirmed no-op. For the Cámara the first window is 143 items
over 2 pages, against 8,673 over 87 before.

The ingest workflows also record failures now, which is the reason this defect went
unnoticed: a failed cold start was indistinguishable from an ingest that found nothing.

---

### CW-36 — The video RSS parser has never worked

**Severity:** critical · **Area:** `wf-ingest-video` → `Interpretar entradas RSS`

**▸ Measured.** The node runs in `runOnceForEachItem` mode and returns an *array*:

```js
return entries.map(match => { ... }).filter(item => item.json.external_id);
```

In that mode a Code node must return a single `{json: {...}}`. n8n reads the array
itself as the item and fails:

```
A 'json' property isn't an object [item 0]
In the returned data, every key named 'json' must point to an object.
```

One RSS document contains many `<entry>` elements, so this is inherently a one-to-many
transform and belongs in `runOnceForAllItems`. As written the node cannot succeed on
any input, which means **no video has ever been ingested by this workflow**. It fails on
the first feed, before any database write.

That makes the video findings downstream of it — [CW-02](#cw-02--videos-get-exactly-one-transcription-attempt-ever),
[CW-24](#cw-24--the-whisper-fallback-is-broken-in-the-shipped-image),
[CW-26](#cw-26--channelbody-attribution-is-impossible-as-designed),
[CW-27](#cw-27--video-ingest-has-no-cursor-so-outages-lose-videos-permanently) — latent
rather than active: nothing reached them.

**Fix.** Applied: mode changed to `runOnceForAllItems`, iterating input items and
resolving the feed config through `itemMatching()`, since the HTTP node replaces the
item json with `{ rss }`. After the fix, 45 videos were ingested across three channels
on the first run. The Asamblea de Bolívar channel returned 0, confirming
[CW-29](#cw-29--the-asamblea-de-bolívar-channel-is-empty).

---

### CW-40 — A provider rate limit permanently fails good documents

**Severity:** critical · **Area:** `wf-extract`, `wf-summarize`, `wf-digest` · **FIXED**

**▸ Measured.** A model-provider 429 is a statement about the account, not about the row
being processed. The pipeline treated it as the latter. `retryOnFail` retried three
times five seconds apart — entirely inside the provider's rate-limit window — and then
the error output consumed one of the row's three attempts. Three rate-limit events, and
a perfectly good document is marked `failed` forever.

Rate limits arrive in bursts, so three in a row is the ordinary case rather than bad
luck. Observed live: a batch of classifier calls hit a provider quota and **every
document in the batch lost an attempt to it**, none of them for any reason to do with
the document.

There was also no backoff of any kind. Each tick claimed a fresh batch and sent it at a
provider that had already said no, which is the same impoliteness
[CW-39](#cw-39--video-ingest-has-no-throttle-and-trips-youtube-bot-detection) describes
for YouTube, aimed at a metered API.

**Fix.** Applied as `005_model_backoff.sql` plus workflow changes, in three parts:

1. **A rate limit no longer costs an attempt.** `Registrar fallo` classifies the error —
   HTTP 429/529/503, or a body matching rate-limit/quota/overloaded — and hands back the
   attempt taken at claim time, releasing the lease so the row is retried normally.
   Non-rate-limit failures are unchanged and still go terminal at three.
2. **The backoff is account-wide, because the limit is.** `model_provider_state` is a
   shared circuit breaker: each consecutive rate-limit event doubles `cooldown_until`
   (1 → 2 → 4 … capped at 30 minutes), and every claim query in the three model-calling
   workflows is gated on `NOT model_cooling_down()`. While the breaker is open the
   pipeline idles instead of hammering.
3. **A successful model call clears it.** With one correction found in testing: the
   first version cleared the breaker in `Guardar extracción`, which also runs for the
   many documents typed by regex that never call the model at all. The regex path was
   therefore cancelling a cooldown the classifier had just opened. The reset is now
   conditional on the item having actually gone through the classifier.

Verified end to end against a provider returning real 429s:

| | |
|---|---|
| Documents failed by a rate limit | 7, then 8 on a second run |
| Attempts consumed by those failures | **0 of 15** |
| Breaker after 7 consecutive events | open, backoff capped at 30 minutes |
| Documents claimed while the breaker was open | **0** |
| Non-rate-limit failure at `attempts = 3` | still goes terminal |

The cooldown is surfaced on the homepage next to the backlog, so an operator can tell
"the queue is not moving" apart from "the queue is not moving because the provider is
throttling us".

### CW-45 — Any 429 or 503 during extraction pauses all LLM work

**Severity:** critical · **Area:** `wf-extract` · **FIXED**

`Registrar fallo` takes the error output of nine nodes, but CW-40's rate-limit test looked
only at the error: any 429/529/503, or rate-limit wording, called
`provider_rate_limited('llm')`. A government site answering 503 to `Descargar PDF`, or
the extractor's own "saturated" 429 to `OCR sidecar`, opened the LLM pause, which backs
off to 30 minutes and gates extraction, summaries and the digest.

**Fix.** `Registrar fallo` reads `$prevNode.name` and only `Clasificar título económico`
can be rate-limited. Other 429/503s are ordinary failures that cost an attempt.

**▸ Measured** in an isolated n8n 2.38.7 by `scripts/test-database.js --n8n`: one
execution, three documents failing at three different nodes, and only the classifier's
429 opened the breaker. `n8n/tests/extract-failure-routing.test.js` fails 31 checks
against the previous workflow.

### CW-46 — One OCR-heavy batch saturates the extractor

**Severity:** critical · **Area:** `wf-extract`, extractor · **FIXED**

A claim takes up to 10 documents and the HTTP Request node sends all of them at once,
while the extractor accepts `EXTRACTOR_MAX_CONCURRENT_JOBS` (2) and answers the rest
429. Before CW-45 that opened the LLM pause. The obvious fix does not work: in n8n
2.38.7 the node's *batching* option only staggers request starts and never waits for a
response. Overlapping two-minute executions would saturate the extractor anyway.

n8n's `retryOnFail` made it worse. It retries only when the *first* item of the main
output is an error, and then re-runs the whole node, so every OCR job in the batch ran
again, including the ones that had already finished.

**Fix.** An extractor 429 from `OCR sidecar` is its own outcome: the attempt is refunded
and the lease shortened, so the row is reclaimed in about five minutes rather than being
re-downloaded on every tick. `retryOnFail` is removed from `OCR sidecar`.

**Still open.** Since CW-48 the node is `Extraer texto en sidecar` and n8n no longer
downloads anything. A surplus OCR document is still downloaded once by the extractor
before being refused; the extractor could refuse earlier when it is already full. The
same first-item retry behavior still applies to the classifier, where a re-run costs
less but still repeats work.

---

## Structural

### CW-08 — Business logic is trapped in JSON string literals

**Severity:** structural

The following all live as `jsCode` strings inside workflow exports, where they cannot
be linted, type-checked, unit-tested, or meaningfully diffed:

| Logic | Location |
|---|---|
| Document type classifier (7 regexes) | `wf-extract.json` → `Evaluar texto y título` |
| Bill number parser (4 patterns, 2 prefixes) | `wf-bills.json` → `Derivar identidad y etapa` |
| Legislative stage state machine | same node |
| Spanish date parser | same node |
| Corporation/committee extractor | same node |
| YouTube RSS parser (hand-rolled XML regex) | `wf-ingest-video.json` → `Interpretar entradas RSS` |
| Joomla URL normalizer + date parser | `wf-ingest-senado.json` → `Normalizar enlaces Senado` |
| WordPress media normalizer + cursor math | `wf-ingest-wp.json` → `Normalizar lote` |
| Chunking strategy | `wf-summarize.json` → `Crear fragmentos` |
| ~250 lines of SQL across 14 nodes | all workflows |

`Derivar identidad y etapa` encodes real domain knowledge about Colombian legislative
procedure — the difference between *ponencia para primer debate* and *primer debate*,
the `P.A.` / `PL` / `AC` / `ORD` numbering conventions. That knowledge is a string
inside a JSON file with no test.

`Interpretar entradas RSS` parses XML with `matchAll(/<entry>([\s\S]*?)<\/entry>/g)`.
Regex XML parsing is fragile against namespace changes, attribute reordering, and CDATA
edge cases — and YouTube's feed format is outside your control.

**Fix.** Move the parsing/classification logic into the extractor sidecar as importable,
tested Python (it already has FastAPI, a test harness, and a container). n8n keeps
scheduling, HTTP, and SQL; it stops owning domain logic. Concretely, add endpoints:

```
POST /classify        { title, text } -> { doc_type, confidence }
POST /parse-bills     { title, text, published_at } -> { bills[], session_date, corporation }
POST /parse-feed      { kind, payload } -> { documents[] }
```

Each becomes a plain function with a table-driven test suite covering real fixtures
from all four bodies. Reduces the workflow JSON by roughly half and makes the riskiest
code reviewable.

---

### CW-09 — Testing is effectively absent

**Severity:** structural

The entire test suite:

```python
# services/extractor/tests/test_main.py
def test_parse_vtt_removes_timing_tags_and_duplicates() -> None: ...
```

One test, covering `parse_vtt` — the lowest-risk pure function in the codebase.

Not tested:

- `_validate_url` (`services/extractor/app/main.py:52`) — the SSRF boundary, the single
  most security-critical function present. No test for scheme rejection, IP-literal
  rejection, suffix-match correctness, or the redirect re-validation loop.
- `_require_api_key` — including the fail-open branch described in CW-13.
- `_download` — size-limit enforcement, redirect cap, `content-length` spoofing.
- Every n8n code node (CW-08) — structurally untestable where they currently live.
- Every SQL statement — the claim queries, the CTE upserts, the dedupe branch.
- The web layer entirely.

`make test` runs `pytest` on that one file and then `cd web && npm test`, which is:

```json
"test": "tsc --noEmit"
```

A type check, not a test. The `make test` target currently provides false confidence.

**Fix.** In priority order:

1. `test_validate_url.py` — a parametrized table covering `http://`, IP literals
   (v4 and v6), `evil-camara.gov.co` (must reject), `www.camara.gov.co` (must accept),
   trailing-dot hosts, and a redirect chain that ends off-allowlist.
2. `test_download.py` with a stub server — oversize body with a lying `content-length`,
   7-hop redirect chain, timeout.
3. Move code-node logic per CW-08, then table-test each parser against captured
   fixtures from all four bodies.
4. A `docker compose`-based integration test that runs the migration twice, seeds one
   document, and asserts the second pipeline pass is a no-op. This is the check
   `wiki/Quality-Attributes.md` already names as "the key regression test" and which
   does not exist.

---

### CW-10 — No version control

**Severity:** structural

```
$ git status
fatal: not a git repository (or any parent up to mount point /)
```

477 MB on disk, including committed `.next/` build output (which `.gitignore` already
anticipates excluding — the file exists and lists `.next/`, but nothing enforces it).

Everything in CW-08 — the regexes, the SQL, the prompts, the stage machine — exists in
exactly one mutable copy with no history, no blame, no revert, and no review surface.

**Fix.**

```bash
git init && git add -A && git commit -m "Initial import"
```

The existing `.gitignore` is already correct for this tree. Verify `.env` is untracked
before the first push.

---

### CW-11 — No migration framework

**Severity:** structural

`db/migrations/001_init.sql` is a single file made idempotent by hand: `IF NOT EXISTS`
guards, `DO $$ ... EXCEPTION WHEN duplicate_object` blocks for every enum, and an
`ON CONFLICT DO UPDATE` reseed of `bodies`.

Lines 110–126 go further and introspect the catalog to detect a stale `search_vector`
definition:

```sql
SELECT pg_get_expr(def.adbin, def.adrelid) INTO generated_expression
FROM pg_attrdef def JOIN pg_attribute attribute ON ...
WHERE def.adrelid = 'documents'::regclass AND attribute.attname = 'search_vector';

IF generated_expression NOT LIKE '%spanish_unaccent%' THEN
  DROP INDEX IF EXISTS documents_search_idx;
  ALTER TABLE documents DROP COLUMN search_vector;
  ALTER TABLE documents ADD COLUMN search_vector ... ;
END IF;
```

That is a migration runner, reimplemented for one column. It is clever and it is a
warning sign. There is no `schema_migrations` table, no ordering, no down path, and
nowhere for `002` to go. The fixes in this document require at least three new
migrations (CW-01 columns, CW-04 column, CW-07 trigger).

**Fix.** Adopt a minimal runner before writing `002`. Options that fit this stack:

- **`migra`/`sqitch`/`dbmate`** — dbmate is a single Go binary, reads plain `.sql`
  files with `-- migrate:up` / `-- migrate:down` markers, and needs no application
  runtime. Best fit here given the polyglot repo.
- **Plain convention** — a `schema_migrations(version text primary key, applied_at
  timestamptz)` table plus a ten-line `psql` wrapper in `scripts/`.

Keep `001_init.sql` as-is for fresh volumes (the Docker entrypoint depends on it), and
have the runner record `001` as applied when it finds the schema already present.

---

### CW-37 — n8n blocks `$env` by default, and the README does not say so

**Severity:** structural · **Area:** `n8n/README.md`

**▸ Measured.** Every workflow reads `$env` — `APP_USER_AGENT`, `EXTRACTOR_URL`,
`ANTHROPIC_API_KEY`, the channel ids. Recent n8n blocks `$env` inside expressions by
default, so on a clean install following the README exactly, all seven fail at the first
node that touches it:

```
access to env vars denied
ExpressionError: access to env vars denied
```

Nothing in `n8n/README.md` mentions `N8N_BLOCK_ENV_ACCESS_IN_NODE`. The documented setup
procedure cannot work.

**Fix.** Applied: `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` added to the required environment
block in `n8n/README.md`, with a note about the CLI task-broker port collision when
running `n8n execute` alongside a live instance.

---

### CW-38 — Error items from Postgres nodes carry no paired-item data

**Severity:** structural · **Area:** all failure handlers

**▸ Measured.** This constrains how any failure path in n8n can be written, so it is
worth stating separately from the handlers themselves. When a Postgres node fails with
`onError: continueErrorOutput`, the item it emits on the error branch contains only:

```
keys on the item json: ['error', 'message']
pairedItem present: False
```

No identity, and no paired-item link back to the claim. So `$('Reclamar documento').item`
— the natural way to ask "which row was this?" — throws, and the failure handler becomes
the thing that fails:

```
Paired item data for item from node 'Guardar extracción' is unavailable.
```

HTTP nodes do not have this problem: a failing `Clasificar título económico` correctly
attributed its 401 to the right seven rows.

**Fix.** Applied, in two parts. Handlers degrade to `NULL` rather than throwing, so a
lost identity costs one unrecorded message instead of an execution. And a
`Recuperar leases vencidos` sweeper runs before each claim, recording any row still
locked past its lease — which needs no paired-item data at all. That sweeper is what
actually makes the wiki's claim true: *"leases make abandoned work retryable"*.

### CW-47 — Leases identify the workflow, not the run

**Severity:** structural · **Area:** `wf-extract`, `wf-bills`, `wf-summarize`, `wf-ingest-video` · **FIXED**

Every claim stamped `locked_by` with the workflow's name, and every write matched on it.
A run that outlived its lease looked exactly like the run that reclaimed the row. Its
late success or failure landed on the new lease and released it, and the new holder's
result was then rejected because the row was no longer locked. The source-revision
guard did not help, because both runs had the same revision. A worst-case `wf-extract` run
(download retries, a 900 s OCR call, classifier retries) is around 24 minutes against a
20-minute lease. `wf-ingest-video` was worse: `Guardar transcripción` and its
`Registrar fallo` did not check the lease at all.

**Fix.** Claims write `'<workflow>:' + $execution.id`, and every write in the four
workflows matches that exact value, including `Guardar transcripción`, its session
insert and the video `Registrar fallo`. Migration `014_per_run_leases.sql` gives
`lock_summary_subject` the lease as an argument, so summary checkpoints follow the same
rule. The sweeps match `split_part(locked_by, ':', 1)`, which also covers leases left in
the old form. The stale run's work is discarded: it was already counted against the row
when its lease expired.

Verified by `n8n/tests/lease-token.test.js`, which fails 37 checks against the previous
workflows. `scripts/test-database.js` adds two checks:
- **Against Postgres:** a stale run cannot save, fail, checkpoint or write bills, and
  the holder's writes still land.
- **In isolated n8n 2.38.7:** both real executions use their own `<workflow>:<id>` token.

**Not changed.** The lease windows themselves (20, 30 and 40 minutes). A slow
`wf-extract` run still loses its result once it passes 20 minutes. The difference is
that the loss is now clean and goes to the stale run instead of the current one.

---

## Security

### CW-12 — Extractor authentication fails open

**Severity:** high · **Area:** `services/extractor/app/main.py:70`

```python
def _require_api_key(x_api_key: str | None = Header(default=None)) -> None:
    expected = os.getenv("EXTRACTOR_API_KEY", "")
    if expected and x_api_key != expected:
        raise HTTPException(status_code=401, detail="Invalid API key")
```

If `EXTRACTOR_API_KEY` is unset or empty, `expected` is falsy and **the check is
skipped entirely** — both `/pdf-text` and `/transcript` become unauthenticated. A
misconfiguration silently removes the only access control on the service rather than
preventing it from starting.

Two further problems:

- `x_api_key != expected` is a non-constant-time comparison, leaking key material by
  timing.
- `docker-compose.yml` defaults the value to the literal `change-me-too`. An
  unconfigured deployment ships with a publicly known key.

**Fix.**

```python
import hmac

@lru_cache(maxsize=1)
def _expected_api_key() -> str:
    key = os.getenv("EXTRACTOR_API_KEY", "")
    if len(key) < 32:
        raise RuntimeError("EXTRACTOR_API_KEY must be set to at least 32 characters")
    return key

def _require_api_key(x_api_key: str | None = Header(default=None)) -> None:
    if not x_api_key or not hmac.compare_digest(x_api_key, _expected_api_key()):
        raise HTTPException(status_code=401, detail="Invalid API key")
```

Call `_expected_api_key()` once at startup so a misconfigured container fails to boot
rather than serving open. Remove the default from `docker-compose.yml` so the variable
is required.

---

### CW-13 — No rate limiting on CPU-unbounded endpoints

**Severity:** high · **Area:** `services/extractor/app/main.py`

`/pdf-text` spawns `ocrmypdf --deskew --rotate-pages --optimize 1` with a 900-second
timeout. `/transcript` spawns `yt-dlp` plus `faster-whisper` with a 900-second timeout.
Both accept up to `MAX_DOWNLOAD_MB` (default 100 MB) of input. Neither has any
concurrency cap, request quota, or queue.

**▸ Measured 2026-09-20 — scope narrowed, magnitude confirmed.** The original framing
treated `/transcript` as uniformly expensive. It is not — the split is stark:

| path | share of traffic | cost per request |
|---|---|---|
| captions | 96.7% | **3–5 s**, negligible CPU (incl. a 294-min video) |
| Whisper | 3.3% | **~389% CPU, 1.36 GiB**, 0.23x realtime |

So the DoS concern does not apply to the common path at all. It applies squarely to the
Whisper path, where it is now measured rather than asserted: a single transcription
consumes ~3.9 cores of a 12-thread host. Four concurrent requests saturate it.

This interacts badly with [CW-25](#cw-25--aborted-transcriptions-orphan-uncancellable-threads):
because orphaned threads keep running after a client gives up, CW-01's unbounded retry
can stack them. Three overlapping retries on one long video saturate the box, and no
container resource limit exists to contain it. The semaphore proposed below is therefore
load-bearing, not hygiene.

Anyone who can reach the port — and port `8099` is published to the host in
`docker-compose.yml` — can pin every core on the box with a handful of concurrent
requests. The allowlist limits *what* can be fetched, not *how often*.

There are also no container resource limits, so the sidecar can starve Postgres and the
web tier on the same host.

**Fix.**

1. A process-wide `asyncio.Semaphore` sized to available cores, wrapping `_ocr` and
   `_transcribe_audio`; return `429` when saturated rather than queueing unboundedly.
2. `deploy.resources.limits` (cpus, memory) on the extractor service in Compose.
3. Drop the host port publish for `8099` — only n8n needs it, over the shared network.
4. Consider a per-key token bucket if the key is ever shared beyond n8n.

---

### CW-14 — Web tier connects as the owning role

**Severity:** medium · **Area:** `docker-compose.yml`, `web/lib/db.ts:12`

```yaml
DATABASE_URL: ${DATABASE_URL:-postgresql://congreso:congreso@postgres:5432/congreso_watch}
```

`congreso` is `POSTGRES_USER` — the database owner. The web tier performs zero writes;
every statement in `web/lib/db.ts` is a `SELECT`. It is running with DDL rights on the
system of record for no reason.

`wiki/Quality-Attributes.md` files read-only credentials under "production hardening".
It is two statements:

```sql
CREATE ROLE congreso_web LOGIN PASSWORD '...';
GRANT CONNECT ON DATABASE congreso_watch TO congreso_web;
GRANT USAGE ON SCHEMA public TO congreso_web;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO congreso_web;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO congreso_web;
```

**Fix.** Add the role to the migration, add `WEB_DATABASE_URL` to `.env.example`, point
the `web` service at it.

---

### CW-15 — Postgres published to the host

**Severity:** medium · **Area:** `docker-compose.yml`

```yaml
postgres:
  ports:
    - "5432:5432"
```

Nothing outside the Compose network requires this. `README.md` uses it for
`PUBLIC_DATABASE_URL` in the verification steps and for the Socrata backfill — both
developer conveniences.

**Fix.** Bind to loopback only (`127.0.0.1:5432:5432`) at minimum, or move the port
publish into a `docker-compose.override.yml` that is not used in deployment. Same for
extractor `8099` per CW-13.

### CW-48 — n8n downloads PDFs without the extractor's protections

**Severity:** security · **Area:** `wf-extract`, extractor · **FIXED**

`Descargar PDF` fetched `file_url` straight from the feed in n8n: no host allowlist, no
HTTPS requirement, no redirect re-check and no size cap, with the whole body held as
n8n binary data. The extractor's download policy applied only to the second download it
made for OCR, so every OCR'd PDF was fetched twice and only one fetch was protected.
n8n's HTTP Request node has no maximum-size option, so the download could not be made
safe where it was.

**Fix.** `wf-extract` sends the claimed `file_url` to the extractor's `/pdf-text` for
every document. The extractor downloads it once under its policy, hashes the bytes while
streaming (it used to read the file back into memory to hash it), reads the text layer
and runs OCR only below `OCR_TEXT_THRESHOLD`. Seven nodes are gone: download, hash,
pdf.js extraction, the OCR branch and its two normalisers. With them goes the only
`require('crypto')`, so `NODE_FUNCTION_ALLOW_BUILTIN=crypto` is no longer needed.

pypdf is stricter than pdf.js, so two extractor changes come with the move. A body that
does not start like a PDF (an error page served as 200) is refused with 422 before it can
take an OCR slot. A PDF that pypdf cannot parse goes to OCR instead of failing outright.

Every `file_url` in the live archive (193 rows on three hosts) is HTTPS and allow-listed,
and every ingest adapter builds HTTPS URLs on allow-listed hosts.

**▸ Measured** in isolated n8n 2.38.7 by `scripts/test-database.js --n8n`. The mock
extractor records every path requested of it, and n8n asked it for no document directly.
The success path stored the extractor's hash, OCR flag and page count. New extractor
tests cover the streamed hash, the size cap, redirect re-checks, error-page refusal and
the parse-error fallback.

**Trade-off.** Text extraction is not counted against the job limit, so a batch of ten
large text-layer PDFs is parsed concurrently in the extractor, as it used to be in n8n.

### CW-49 — The Whisper audio download is unbounded

**Severity:** security · **Area:** extractor `/transcript`, `wf-ingest-video` · **FIXED**

When captions were missing, `/transcript` downloaded the audio and expanded it to WAV
for up to 15 minutes before the job limit applied. The download was not counted against
`EXTRACTOR_MAX_CONCURRENT_JOBS`, not cancelled on client disconnect, and not covered by
`MAX_DOWNLOAD_MB`. A multi-hour session became several GB of PCM in a temporary
directory, only for Whisper to time out on it: at the measured speed, the 1500 s budget
covers about 100 minutes of audio (CW-25 already suggested refusing longer audio).

Reproducing the kill path found a second problem. `_run` killed only the child it
started. A grandchild (ffmpeg under yt-dlp, tesseract under ocrmypdf) survived holding
the output pipe, so the `communicate()` after the kill blocked until the grandchild
finished. A test with a `sleep 60` grandchild took the full 60 s to return.

**Fix.**
- **Job slot first:** the slot is taken before the audio download, so a saturated
  extractor answers 429 without fetching anything.
- **Duration cap:** yt-dlp's `--match-filter "duration <= N"` refuses, in the same
  request, audio longer than the Whisper budget. N is `WHISPER_TIMEOUT_SECONDS / 0.25`,
  or `MAX_WHISPER_AUDIO_SECONDS` if set. Live streams have no duration and are refused
  the same way. Both return 413.
- **Size cap:** the temporary directory is polled and the process group killed past
  `MAX_AUDIO_MB` (200). That is the hard bound: yt-dlp's `--max-filesize` only checks
  the declared size.
- **No WAV:** faster-whisper decodes the downloaded opus or m4a itself. Checked in the
  shipped image: both decode to 16 kHz.
- **Cancellation:** the download runs under the disconnect watcher. Every child runs in
  its own process group, and a timeout, disconnect or size breach kills the whole group.
- **`wf-ingest-video`:**
  - An extractor 429 refunds the attempt without opening the YouTube breaker. That
    breaker had opened on *any* 429, but YouTube throttling actually arrives as the
    extractor's 422 carrying yt-dlp's message.
  - `retryOnFail` is removed from `Obtener transcripción`. As in CW-46, a first-item
    failure re-ran every call in the batch, including finished Whisper jobs.

Verified by 10 new extractor tests, two of which use real process trees: the old `_run`
fails the process-group tests and took 120 s to do so. A `wf-ingest-video` routing test
covers the 429/422 split, and the database harness checks the refund and breaker
behaviour against Postgres.

**Not changed.** A video refused for length is charged an attempt on each hourly run and
fails after three. A live stream refused this way can therefore be failed before it
ends. n8n's 30-minute timeout on `Obtener transcripción` is still shorter than a full
download plus Whisper; when it fires, the extractor now cancels the work rather than
finishing it unattended.

---

## Minor

### CW-16 — `bills.titulo` is never populated by the live pipeline

**Area:** `n8n/workflows/wf-bills.json`, node `Guardar proyectos y sesión`

```sql
INSERT INTO bills (body_id, numero, estado, first_seen_at, last_movement_at)
SELECT $2::uuid, item->>'numero', item->>'stage', ...
ON CONFLICT (body_id, numero) DO UPDATE SET
  estado = EXCLUDED.estado,
  last_movement_at = GREATEST(bills.last_movement_at, EXCLUDED.last_movement_at)
```

`titulo` is absent from both the column list and the conflict update. Every bill
discovered by the pipeline has `titulo IS NULL` permanently.

The UI renders that as `"Título no publicado"` in two places
(`web/app/page.tsx`, `web/app/proyecto/[numero]/page.tsx`). Only Cartagena bills that
happen to be covered by the Socrata backfill — which *does* set `titulo` — will ever
show a title. The "Proyectos en movimiento" panel will look broken for everything
national.

**Fix.** `Derivar identidad y etapa` already has the document title and the first 8,000
characters of text in scope. Capture the clause following the bill number as a
provisional title, write it, and use `coalesce(bills.titulo, EXCLUDED.titulo)` so a
better title never gets overwritten by a worse one.

---

### CW-17 — `estado` and `last_movement_at` can disagree

**Area:** `n8n/workflows/wf-bills.json`

```sql
estado = EXCLUDED.estado,                                              -- unconditional
last_movement_at = GREATEST(bills.last_movement_at, EXCLUDED.last_movement_at)  -- monotonic
```

`last_movement_at` refuses to move backwards; `estado` does not. A late-arriving older
document — which the `ORDER BY published_at ASC` claim makes likely during backfill —
rewinds the displayed stage while the date stays put. The bill page then shows
"ETAPA ACTUAL · radicación" dated three months after second debate.

**Fix.** Make `estado` follow the same monotonic rule:

```sql
estado = CASE WHEN EXCLUDED.last_movement_at >= coalesce(bills.last_movement_at, '-infinity')
              THEN EXCLUDED.estado ELSE bills.estado END
```

Better still, derive `estado` in the read path as the `stage` of the most recent
`bill_events` row and stop storing it denormalized.

---

### CW-18 — `force-dynamic` on the most cacheable workload imaginable

**Area:** all five pages under `web/app/`

```
web/app/page.tsx:8:                export const dynamic = "force-dynamic";
web/app/buscar/page.tsx:5:         export const dynamic = "force-dynamic";
web/app/cuerpo/[slug]/page.tsx:7:  export const dynamic = "force-dynamic";
web/app/sesion/[id]/page.tsx:6:    export const dynamic = "force-dynamic";
web/app/proyecto/[numero]/page.tsx:6: export const dynamic = "force-dynamic";
```

This is a public, read-only, append-only archive of government PDFs updated hourly at
best. Every single page view runs four uncached queries against the system of record
(`getHomeData` issues four in `Promise.all`). There is no ISR, no `revalidate`, no CDN
layer, and the connection pool is capped at `max: 10`.

**Fix.** `export const revalidate = 60` on the homepage and body pages;
`revalidate = 300` on session and bill detail. Keep `force-dynamic` only on `/buscar`,
where the query string is unbounded. This is strictly better on every axis and costs
one line per file.

---

### CW-19 — Every schedule fires on the hour

**Area:** all ingest workflows

```
wf-ingest-wp      "0 * * * *"  ×3 triggers (Cámara, Asamblea, Concejo)
wf-ingest-senado  hourly
wf-ingest-video   hourly
```

Five executions start simultaneously at `:00`, hitting four government servers plus
YouTube at once, then going quiet for 59 minutes.

`wiki/Quality-Attributes.md` argues at length that politeness toward source systems is
a correctness property — "aggressive crawling risks blocking the system and harming
public access." A synchronized thundering herd is the opposite of that argument.

**Fix.** Stagger: `7 * * * *`, `19 * * * *`, `31 * * * *`, `43 * * * *`, `53 * * * *`.
Zero cost, honours the stated principle.

---

### CW-20 — Timezone split between storage and display

**Area:** `wf-digest.json`, `web/lib/db.ts`, `web/lib/format.ts`

`CURRENT_DATE` in `Recopilar actividad diaria`, in the digest insert, and in the agenda
query (`WHERE s.session_date >= CURRENT_DATE`) evaluates in the Postgres session
timezone — UTC by default, as the `postgres:16-alpine` image is not configured
otherwise. The UI formats everything in `America/Bogota`:

```js
const dateFormatter = new Intl.DateTimeFormat("es-CO", { ..., timeZone: "America/Bogota" });
```

Bogotá is UTC−5 year-round. Between 19:00 and 23:59 local, `CURRENT_DATE` has already
rolled over. A session at 19:30 on the 3rd is filed as the 4th and disappears from
"próximas agendas" a day early; the 06:00 digest's `CURRENT_DATE` is correct only
because 06:00 Bogotá is 11:00 UTC.

**Fix.** Set `TZ` / `PGTZ=America/Bogota` on the Postgres service, or replace every
`CURRENT_DATE` with `(now() AT TIME ZONE 'America/Bogota')::date`. The latter is
explicit and survives an image change.

---

### CW-21 — Outdated model identifier as the default in three places

**Area:** `.env.example`, `n8n/README.md`, three workflow expressions

```
ANTHROPIC_MODEL=claude-sonnet-4-5
ANTHROPIC_CLASSIFIER_MODEL=claude-haiku-4-5
```

and `$env.ANTHROPIC_MODEL || 'claude-sonnet-4-5'` hardcoded as the fallback in
`Resumir fragmento`, `Consolidar resumen`, and both claim queries in `wf-summarize`.

Current models are the Claude 5 family: `claude-sonnet-5`, `claude-opus-5`. Note the
model string is part of the `summaries` uniqueness key `(subject_type, subject_id,
model, input_sha256)`, so changing it correctly triggers re-summarization of everything
— budget for that before flipping it.

**Fix.** Update `.env.example` and `n8n/README.md`. Consider removing the inline
fallbacks entirely so a missing variable fails loudly rather than silently selecting a
model nobody chose.

---

### CW-22 — Database errors render as 404s

**Area:** `web/app/cuerpo/[slug]/page.tsx`, `sesion/[id]`, `proyecto/[numero]`

```tsx
const body = await getBody(slug).catch(() => null);
if (!body) notFound();
```

`getBody`, `getSession` and `getBill` have no internal error handling (unlike
`getHomeData`, which distinguishes the two with its `available` flag). Any connection
failure, timeout, or malformed-UUID cast error becomes an indistinguishable "not
found". A user told a real record does not exist will not retry; an operator watching
for 5xx will see nothing.

Note `getSession` casts `$1::uuid` — a non-UUID path segment raises
`invalid input syntax for type uuid` at the database, which is caught and shown as 404.
Functionally acceptable, but it means every crawler hitting `/sesion/foo` costs a
round trip.

**Fix.** Distinguish the cases:

```tsx
const result = await getBody(slug);        // throws on infrastructure failure
if (!result) notFound();                    // null means genuinely absent
```

Let the error boundary render a 500, and add a UUID-shape guard before the query in
`getSession`.

---

### CW-23 — Documentation outweighs implementation roughly 7:1

**Area:** `wiki/`

```
wiki words:  5,508  (9 documents + 5 ADRs)
code lines:    724  (extractor + web lib + pages + backfill)
```

The ratio itself is not the problem. The problem is that the wiki documents behaviour
the system does not have — CW-01 is contradicted directly by the resilience table in
`wiki/Quality-Attributes.md`, and the "architectural verification checklist" at the end
of that file lists eight checks, none of which exist as executable tests (CW-09).

Aspirational architecture documentation ages into misinformation, and it is more
dangerous than no documentation because it is trusted.

**Fix.** Either implement the claims or mark them as intended-not-implemented. The
verification checklist should become the integration test suite proposed in CW-09 —
it is a good list, which makes its absence in code more conspicuous.

---

### CW-28 — No relevance filter on video

**Severity:** minor (cost) · **Area:** `n8n/workflows/wf-ingest-video.json`
· **▸ Measured 2026-09-20**

Documents get a two-stage relevance filter: a regex classifier in `Evaluar texto y
título`, then an LLM classifier, with an `irrelevant` bucket that `wf-summarize` excludes
via `d.doc_type <> 'irrelevant'`.

Videos get nothing. Every item in the RSS feed is inserted, transcribed and summarized.
The `videos` table has no `doc_type` column and no equivalent filter anywhere.

Measured against 60 recent items from Canal Congreso's `/streams` tab:

| bucket | n |
|---|---:|
| English dubs (duplicate content, re-transcribed and re-summarized) | 18 |
| Comisión sessions | 16 |
| Plenaria Senado | 10 |
| foros / eventos / otro | 9 |
| Plenaria Cámara | 6 |
| 24/7 live signal (`SEÑAL EN VIVO`) | 1 |

Only **32/60** are attributable Spanish legislative sessions. The `/videos` tab is worse
— 59/60 are TV programming (`Noticiero del Senado`, `Frecuencia Legislativa`,
`In a Nutshell`, a national songwriting contest).

Two costs. The 18 English dubs are the *same sessions* in another language, so they pay
full transcription and summarization for content already in the archive, then appear as
duplicate entries. And the `SEÑAL EN VIVO` item is a perpetual live stream — yt-dlp on a
24/7 broadcast is an unbounded operation, which meets the orphaned-thread problem in
[CW-25](#cw-25--aborted-transcriptions-orphan-uncancellable-threads).

**Fix.** Filter at discovery, before anything is inserted:

```js
const t = title.toUpperCase();
if (/SEÑAL EN VIVO/.test(t)) return null;                       // perpetual stream
if (/\b(PLENARY|HOUSE OF REPRESENTATIVES|SENATE|BEFORE THE)\b/.test(t)
    && !/PLENARIA|CÁMARA|SENADO|COMISIÓN/.test(t)) return null; // English dub
if (!/PLENARIA|COMISIÓN|SESIÓN|AUDIENCIA/.test(t)) return null; // not a session
```

Also reject `is_live` items outright, and add a `relevance` column to `videos` so
rejections are auditable rather than invisible.

---

### CW-29 — The Asamblea de Bolívar channel is empty

**Severity:** minor · **Area:** deployment configuration · **▸ Measured 2026-09-20**

`@asambleadebolivar` resolves to `UCX3zzBbab5HVCRXhLO1fzQg`, but:

```
$ yt-dlp --flat-playlist ".../channel/UCX3zzBbab5HVCRXhLO1fzQg/videos"
ERROR: [youtube:tab] UCX3zzBbab5HVCRXhLO1fzQg: This channel does not have a videos tab

$ curl ".../feeds/videos.xml?channel_id=UCX3zzBbab5HVCRXhLO1fzQg"   ->  0 <entry> elements
```

One of the four tracked bodies has no video source at all. That may simply be the truth
about this body, but it is not recorded anywhere, and `wiki/` implies four video feeds.

The `.filter(f => f.channel_id)` guard handles a *blank* env var correctly. It does not
handle a *configured but dead* channel: that polls an empty feed hourly, forever, writing
no error — unlike the Senado workflow, which has an explicit zero-result alarm. Given
[CW-27](#cw-27--video-ingest-has-no-cursor-so-outages-lose-videos-permanently) (no cursor
at all for video), there is nowhere for such an alarm to even be written today.

**Fix.** Leave `YOUTUBE_CHANNEL_ASAMBLEA_BOLIVAR` blank and say so explicitly in
`n8n/README.md` and the wiki. Once CW-27 lands, add the same zero-result alarm the Senado
ingest has, so a channel that goes quiet is distinguishable from one that was never live.

---

### CW-30 — Every caption track is downloaded twice

**Severity:** minor · **Area:** `services/extractor/app/main.py:252`
· **▸ Measured 2026-09-20**

```python
"--sub-langs", f"{payload.language}.*,{payload.language}",
```

For `language="es"` this matches both `es` and `es-orig`, and YouTube serves both.
Measured across 12 videos: **12.2 MB downloaded, 6.1 MB (50%) redundant**, and the parsed
text was **byte-identical in 12/12 cases**.

The sidecar then picks the first file from `sorted(directory.glob("*.vtt"))`. That yields
`media.es-orig.vtt` before `media.es.vtt` because `-` (0x2D) sorts before `.` (0x2E) —
which happens to be the *better* track (raw ASR rather than a processed/translated one).
**Correct by accident**, and it would silently flip if the naming or language ever
changed.

**Fix.** Request one track and choose it explicitly:

```python
"--sub-langs", f"{lang}-orig,{lang}",
# then prefer -orig deliberately, not by byte ordering:
caption_files = sorted(directory.glob("*.vtt"),
                       key=lambda p: (0 if "-orig" in p.name else 1, p.name))
```

---

### CW-31 — No way to force or redo a transcription

**Severity:** minor · **Area:** `services/extractor/app/main.py`

`/pdf-text` accepts `force_ocr: bool` to bypass the text-layer heuristic.
`/transcript` has no equivalent — it always tries captions first and returns them if
non-empty.

That means there is no way to re-transcribe a video whose auto-captions are poor, and
YouTube auto-captions on chamber audio are exactly where quality varies most: crosstalk,
poor microphones, and proper nouns. The measured sample was **0% manual captions and
100% auto** across all 60 videos, so every transcript in the archive is machine-generated
with no recourse.

It also blocks operational work: there is no way to benchmark Whisper against captions on
the same video, which is why the 0.23x realtime figure in
[Appendix C](#appendix-c--empirical-validation-2026-09-20) still includes model-download
time — no clean warm-cache measurement was obtainable.

**Fix.** Mirror the `/pdf-text` shape:

```python
class TranscriptRequest(BaseModel):
    url: HttpUrl
    language: str = Field(default="es", pattern=r"^[a-zA-Z-]{2,12}$")
    force_whisper: bool = False
```

Store `transcript_source` (the column already exists) so caption-derived and
Whisper-derived transcripts stay distinguishable in the UI, the same way `ocr_used` is
disclosed for documents.

---

### CW-32 — `stop_reason` is never checked, and the error message misdirects

**Severity:** minor · **Area:** `wf-summarize`, `wf-digest`, `wf-extract`

`stop_reason` appears nowhere in any workflow. Four nodes ask for JSON under a token
ceiling and parse the result with a bare `JSON.parse`:

| Node | `max_tokens` |
|---|---|
| `wf-summarize` → `Resumir fragmento` | 1400 |
| `wf-summarize` → `Consolidar resumen` | 1800 |
| `wf-digest` → `Redactar digest` | 900 |
| `wf-extract` → `Clasificar título económico` | 40 |

When the model hits the ceiling the JSON is truncated and `JSON.parse` throws
`Claude devolvió JSON inválido`. Under [CW-01](#cw-01--no-failure-path-anywhere-in-the-pipeline)
the row then retries forever, and no retry can help: the model did not produce bad JSON,
it ran out of budget, and it will run out again identically at temperature 0.

The diagnostic is worse than the defect. The error logs `raw.slice(0, 200)` — the
**first** 200 characters — and a truncated JSON object is always perfectly well-formed
at the head. The operator sees valid JSON inside an "invalid JSON" error and has no
indication that length is the problem.

**Severity note.** Minor rather than critical because the consequence is bounded once
CW-01's attempt counter exists, and because **how often this actually fires is
unmeasured**. It is listed at all because when it does fire it is a poison pill whose
error message points away from the cause.

**Fix.** Applied: `stop_reason === 'max_tokens'` is now its own failure class with its
own message, and parse failures log the tail rather than the head. The cheap way to
learn the real frequency is to record `stop_reason` for a week and count.

---

### CW-34 — A reduce-step failure discards every paid map call

**Severity:** minor · **Area:** `wf-summarize`

`summaries` holds one row per subject, written only after the reduce step succeeds. The
per-chunk summaries live in n8n execution memory and nowhere else. A failure at chunk 16
of 16 — or at the consolidation call that follows — discards all sixteen paid calls, and
the retry pays for every one of them again.

Bounded at three attempts once [CW-01](#cw-01--no-failure-path-anywhere-in-the-pipeline)
lands, which is why this is minor rather than critical; before that fix it was unbounded,
because the same document was reclaimed every 30 minutes forever.

**Fix.** Applied as migration `003_summary_chunks.sql`: each partial is checkpointed the
moment it validates, keyed on `(subject_type, subject_id, input_sha256, model,
chunk_index)`. `Crear fragmentos` skips indices already stored, so a retry resumes rather
than restarts, and a `¿Fragmento pendiente?` branch skips the map stage entirely when
every chunk is already checkpointed. The checkpoint is dropped once the consolidated
summary is saved. Keying on the input hash and the model means a content change or a
model change correctly invalidates it — the same invariant `summaries` already uses.

---

### CW-39 — Video ingest has no throttle and trips YouTube bot detection

**Severity:** minor · **Area:** `wf-ingest-video` · **FIXED**

**▸ Measured.** The workflow calls `/transcript` once per new video with no delay
between calls. A single run over 45 videos was enough to get this IP blocked:

```
WARNING: [youtube] Unable to download webpage: HTTP Error 429: Too Many Requests
ERROR:   [youtube] Sign in to confirm you're not a bot. Use --cookies-from-browser ...
```

Every subsequent transcript request failed, including ones that had succeeded minutes
earlier on the same video. `wiki/Quality-Attributes.md` mandates "a request interval of
roughly one second or more" for government servers, but nothing throttles YouTube, which
is the more aggressive of the two about automation.

This also bounds [Appendix C](#appendix-c--empirical-validation-2026-09-20)'s 96.7%
caption hit rate more tightly than that appendix did: the figure holds for paced,
one-off requests, not for a batch run, and a datacenter IP will hit this sooner.

**Fix.** Applied. Fixing it properly required fixing
[CW-02](#cw-02--videos-get-exactly-one-transcription-attempt-ever) first: transcription
was driven by the insert's `RETURNING`, so capping a batch would have left every
remaining video without a transcript forever. Transcription is now a claim, like every
other processing stage.

- **Capped** at 5 videos per execution, claimed from `videos` rather than taken from the
  insert, so the remainder simply drains on later runs.
- **Paced** at one request every 3 seconds via the HTTP node's batching option — which
  is exactly what n8n's own error message had been suggesting all along.
- **Backed off**, sharing the provider breaker from
  [CW-40](#cw-40--a-provider-rate-limit-permanently-fails-good-documents) under the
  `youtube` key (migration `006_provider_state.sql` generalises it beyond model
  providers). A 429 or bot check hands the attempt back and opens the breaker; the claim
  is gated on `NOT provider_cooling_down('youtube')`.
- `maxTries` on the transcript call dropped from 3 to 2, since hammering a throttled
  host is the problem rather than the cure.

**▸ Measured.** Three consecutive runs over the same 45-video backlog:

| Run | Transcribed | Errors | YouTube failures |
|---|---|---|---|
| 1 | 5 | 0 | 0 |
| 2 | 10 | 0 | 0 |
| 3 | 15 | 0 | 0 |

Fifteen paced requests where 45 in a burst had previously earned an IP-wide bot check.
Runs 2 and 3 transcribing videos ingested in run 1 is the part that was impossible
before.

Rate-limit detection was checked against the real error bodies captured when this was
first observed — a genuine 429 plus bot check is detected, while an upcoming live
stream, "no audio", "no transcript" and a sidecar timeout correctly are not, so those
still consume an attempt and go terminal.

One incidental observation: the longest transcript pulled in these runs was **172,010
characters**, against the 192,000-character ceiling in
[CW-03](#cw-03--long-documents-are-silently-truncated-at-192k-chars). That is closer to
the cap than anything in Appendix C saw, and narrows the margin that finding rested on.

---

### CW-41 — The provider switch is all-or-nothing, which is the wrong granularity

**Severity:** minor · **Area:** `wf-extract`, `wf-summarize`, `wf-digest` · **FIXED**

The four model calls now switch provider together on `LLM_BASE_URL` (see
[CW-42](#cw-42--the-pipeline-was-welded-to-one-vendors-api-shape)). That is the right
default, but measurement says the two call sites want different providers.

**▸ Measured**, Gemma 4 26B-A4B q4_0 under koboldcpp on this machine (Ryzen 5 5600G,
RX 6600 8 GB):

| Call site | Prompt size | Result |
|---|---|---|
| `Clasificar título económico` | ~60 tokens | **10/10 correct**, 2.1s avg |
| `Resumir fragmento` | 4,185 tokens | **321s**, and still hit the token ceiling |

The classifier is the high-volume call and it runs free, unmetered and correctly on
hardware that is already sitting there — including the accented `resolución` case from
[CW-33](#cw-33--the-title-classifier-fails-closed-deleting-documents-silently). The
summariser is 2.7x over the 120s `options.timeout` these nodes ship with, on a chunk that
is not unusually large. Splitting them is worth real money on a free tier with a daily
token cap; today it requires hand-editing three nodes to a second base URL.

**Fix.** Applied. `LLM_CLASSIFIER_BASE_URL` / `LLM_CLASSIFIER_API_KEY` override
`LLM_BASE_URL` / `LLM_API_KEY` for the classifier alone, falling back to them when unset.

Two details matter more than the variables:

- **`LLM_CLASSIFIER_MODEL` stops falling back to `LLM_MODEL`** once a distinct endpoint is
  configured. A fallback would send one vendor's model name to another vendor — harmless
  on koboldcpp, a 404 on Cerebras. Absent, it throws a named error instead.
- **The breaker key follows the endpoint.** A distinct classifier endpoint keys on
  `llm-classifier` (migration `008_classifier_provider_key.sql`); the same endpoint keys
  on `llm` as before, leaving that row idle. The key is now a bound query parameter rather
  than a literal, so the three call sites in `wf-extract` derive it from the environment.
  Sharing one row would have meant a hosted daily cap pausing a local classifier that has
  no cap, and a local engine falling over pausing hosted summarisation — a working half
  stopped by the broken half, in both directions.

**▸ Verified** in n8n 2.38.7 with the classifier pointed at local koboldcpp and
`LLM_BASE_URL` pointed at a stub that recorded every request and answered 429:

| Check | Result |
|---|---|
| `wf-extract` classifies via the local endpoint | `doc_type = irrelevant`, `finish_reason=stop` |
| Requests the classifier sent to the hosted stub | **0** |
| Hosted breaker open → does extraction still run? | yes, classified normally |
| Hosted breaker open → does summarisation stop? | yes, 0 claimed of 3 ready |
| Stub's 429s open which row? | `llm` only; `llm-classifier` stayed at 0 failures |
| Attempts burned by those 429s | **0** (CW-40 hand-back intact) |
| Classifier breaker open → `wf-extract` claims | **0**, document left `new` at 0 attempts |

`n8n/tests/provider-split.test.js` covers the key-selection matrix, including the
same-URL-twice case that must *not* split.

**Two hazards found while measuring, both already handled in the parsers:**

- At koboldcpp's default prefill batch size, the first 4,181-token prompt **wedged the
  GPU**: `radv/amdgpu: The CS has been cancelled because the context is lost` /
  `ggml_vulkan: device lost on Vulkan0`. The kernel recovered the ring, but the Vulkan
  context was gone for the life of the process. `--blasbatchsize 256` avoided it. The
  small classifier prompts never triggered it.
- **A wedged engine answers HTTP 200**, with `finish_reason=error` and an empty body — no
  error status, nothing for a retry policy or the breaker to react to. Every subsequent
  request answers the same way until the process restarts. The parsers now name that case
  explicitly; before, it surfaced as "JSON invalido", which reads like a prompt problem
  and invites exactly the wrong fix.

---

### CW-42 — The pipeline was welded to one vendor's API shape

**Severity:** minor · **Area:** `wf-extract`, `wf-summarize`, `wf-digest` · **FIXED**

All four model calls hardcoded `https://api.anthropic.com/v1/messages`, the `x-api-key` /
`anthropic-version` header pair, the `system`-as-top-level-field request shape, and
`content[0].text` / `stop_reason` on the way back. Changing providers meant editing eight
places and getting all eight consistent, with nothing to catch a mismatch.

This is not a portability nicety. It is what made the free-tier exhaustion during the
CW-40 work unrecoverable in the moment: there was no way to fail over to another provider
without editing the workflows.

**Fix.** Applied. One variable decides:

- `LLM_BASE_URL` **empty** → Anthropic, byte-identical to before.
- `LLM_BASE_URL` **set** → OpenAI `chat/completions` against Groq, Cerebras, a local
  koboldcpp, or anything else that speaks that dialect, with `Bearer $LLM_API_KEY`.
  `LLM_MODEL` becomes required and its absence throws a named error rather than sending a
  request with no model.

The prompt, `max_tokens` and `temperature` are identical on both paths — only the envelope
differs. The parsers accept either response shape, treat `stop_reason=max_tokens` and
`finish_reason=length` as the same truncation condition, and read token usage under either
vendor's field names.

Migration `007_llm_provider_key.sql` re-keys the breaker row from `anthropic` to `llm`,
carrying any live cooldown across, because a row named after one vendor would have had to
be renamed on every switch — and the old vendor's cooldown would have been silently
inherited by the new one.

**▸ Verified.** `wf-extract` ran end to end in n8n 2.38.7 against a local koboldcpp and
classified a real document through the OpenAI path (`doc_type = irrelevant`, breaker
untouched, attempts reset). The Anthropic branch cannot be exercised without a key, so it
is covered instead by `n8n/tests/provider-request.test.js`, which evaluates the shipped
expressions under both settings and asserts the two branches send the same prompt;
`n8n/tests/provider-response.test.js` runs the four parsers against both response shapes
and the degenerate ones. 23 parser assertions, 60 request assertions, all passing. These
are the first automated tests over the workflow JSON.

A free tier's daily cap is a 429, which the CW-40 breaker already absorbs: the pipeline
pauses instead of failing a day's documents. That bounds the damage; it does not do the
work.

---

### CW-43 — Summaries are attributed to a model that may not have written them

**Severity:** critical · **Area:** `wf-summarize` · **FIXED**

Found while verifying [CW-41](#cw-41--the-provider-switch-is-all-or-nothing-which-is-the-wrong-granularity).
Three Postgres nodes bound the model identity as
`$env.ANTHROPIC_MODEL || 'claude-sonnet-4-5'` — a constant, independent of which provider
actually did the work. Harmless while Anthropic was the only option; a correctness bug the
moment `LLM_BASE_URL` became a switch.

That string is not a label. It is part of two keys:

- `summaries` is claimed against `NOT EXISTS (... s.model = $1 ...)`, so a Llama-written
  summary recorded as `claude-sonnet-4-5` would suppress re-summarisation under Anthropic
  forever, and the archive would credit a model that never saw the document.
- `summary_chunks` is unique on `(subject_type, subject_id, input_sha256, model,
  chunk_index)`. With a constant model, switching providers mid-document lets partial
  chunks written by one model be picked up and consolidated by another — silently, since
  the checkpoint's whole invariant is that a model change invalidates it. That invariant
  is what [CW-34](#cw-34--a-reduce-step-failure-discards-every-paid-map-call)'s resume
  rests on.

**Fix.** Applied. The three bindings resolve the same way the request body does:
`$env.LLM_BASE_URL ? $env.LLM_MODEL : ($env.ANTHROPIC_MODEL || 'claude-sonnet-4-5')`. The
downstream nodes were already carrying the value forward as `$json.model` rather than
re-deriving it, and `n8n/tests/summary-model-identity.test.js` now asserts they keep doing
so — a second derivation is exactly how the two could drift apart.

Note this does **not** trigger [CW-21](#cw-21--outdated-model-identifier-as-the-default-in-three-places)'s
re-summarisation cost for anyone staying on Anthropic: the recorded string only changes
if the provider actually changes, in which case re-summarising is the correct outcome.

**▸ Verified.** With `LLM_MODEL=hosted-model-stub`, `Cargar fragmentos previos` reported
`model='hosted-model-stub'`; before the fix the same run reported `claude-sonnet-4-5`.

---

### CW-44 — An empty claim still produces an error item

**Severity:** minor · **Area:** all claim-based workflows · **OPEN**

Observed on every idle `wf-extract` run. The Postgres node answers a zero-row
`UPDATE ... RETURNING` with `{"success": true}` rather than no items at all, so the
placeholder flows into `Descargar PDF`, which fails with `URL parameter must be a string,
got undefined` and routes to `Registrar fallo`.

The consequences are currently nil — `Registrar fallo` updates `WHERE id = $1::uuid` with
a null id and matches nothing, and the message does not match the rate-limit patterns, so
no breaker opens. But "nothing to do" is the normal state of a scheduled pipeline, and it
should not be indistinguishable from a failure in the execution log. It also means a real
first-node failure has to be picked out of a stream of routine ones.

**Fix.** Guard the claim outputs with an IF on a real identifier (`$json.id` present)
before the work begins, in each of the claim-based workflows. Not attempted here: it
touches every workflow's topology, and nothing currently depends on it being wrong.

### CW-50 — `force_ocr` cannot re-OCR pages that already have text

**Severity:** minor · **Area:** `services/extractor/app/main.py` · **FIXED**

`_ocr` always passed `--skip-text`, so ocrmypdf left alone every page that already had
text. Forcing OCR is meant for a PDF whose text layer is wrong, and that PDF has text on
every page. The request therefore returned the bad layer unchanged, reported
`ocr_used: true`, and gave no sign that nothing had been read.

**Fix.** `force_ocr` now runs `--force-ocr`, which rasterises and re-reads every page.
The automatic path, where the text layer is merely too short, keeps `--skip-text`.
`--redo-ocr` is not used: it replaces only hidden OCR text and keeps visible text, which
is where a broken font encoding lives.

**▸ Measured** with the real ocrmypdf 16.7 and Tesseract in the extractor test image:
- **Fixture:** an image-only "scan" of `PRESUPUESTO GENERAL DE LA NACION`, with an
  invisible garbled text layer laid over it.
- **`--skip-text`:** returns the garbled layer, exactly as before.
- **`--force-ocr`:** returns the text in the image.

### CW-51 — Smaller inconsistencies: listings, the digest, default passwords, pytest

**Severity:** minor · **Area:** `web/lib/db.ts`, `wf-digest`, `docker-compose.yml`, `scripts/migrate.sh`, extractor image · **FIXED**

Five separate problems, fixed together.

1. **Listings disagreed.** The home feed showed rows with text that were not
   `irrelevant`. Search showed `irrelevant` rows, and body pages listed rows still `new`
   or already `failed`. **Fix:** all three now use one `listed` clause.
2. **The digest used stale summaries.** It took a document's latest summary without
   checking that it matched the current file. **Fix:** it now matches
   `input_sha256 = sha256`, as the site does.
3. **The digest left out videos and counted duplicates.** **Fix:** videos are included,
   with summaries matched to the current transcript, and duplicates are excluded.
4. **The digest lost the day if the LLM was paused at 06:00.** The pause check sat in
   the collector and the trigger fired once, so a paused or failed run meant no digest
   at all. **Fix:**
   - the trigger runs hourly from 06:00 to 23:00;
   - the collector returns only bodies without today's digest;
   - the window is fixed to the 24 hours ending at 06:00 Bogotá, so a retry summarises
     exactly what the 06:00 run would have;
   - nothing runs before 06:00;
   - retries stop for the day after three failures since 06:00 that were not rate
     limits. Without this cap, a failure that repeats every hour (a draft the validator
     always rejects) would cost up to eighteen LLM calls a day per body. `Registrar fallo`
     marks each `ingestion_runs` row with `metadata.rate_limited`, so rate-limited runs,
     which the pause already holds back, do not count.
   The collector is still a SELECT by n8n's own rule (`WITH ... SELECT`), so an empty
   result still produces no items.
5. **Compose fell back to published passwords.** It used `congreso` and `congreso_web`
   when they were unset, while `EXTRACTOR_API_KEY` was already required. `migrate.sh` also
   defaulted `WEB_DB_PASSWORD`, and 012 re-syncs the role's password on every replay. A
   missing variable therefore quietly reset `congreso_web` to the published value. The
   local stack (`/home/anxiarch/gov-track`) was running on the default owner password.
   **Fix:** both passwords are required (`:?`) in Compose, and `migrate.sh` refuses to run
   without `WEB_DB_PASSWORD` or with a published one (`congreso_web`, `change-me*`).
   `.env.example` ships both passwords blank, so `cp .env.example .env` no longer gets
   past the check with a placeholder; the README generates them. Postgres applies `POSTGRES_PASSWORD` only when it creates a
   volume, so changing it on an existing volume means `ALTER ROLE` first.
6. **pytest shipped in the runtime image.** **Fix:** it moved to `requirements-dev.txt`,
   installed only in the Dockerfile's `test` stage. `import pytest` fails in the
   runtime image.

Verified by `scripts/test-database.js`:
- **Listings:** search and body pages, through the real web data layer.
- **Digest collector, with `now()` pinned:** the window edges, current versus stale
  summaries, videos, duplicates, an existing digest, the pause and its retry, nothing
  before 06:00, and the three-failure cap, with failures recorded by `Registrar fallo`.

**Not changed.** Compose can only require a value, not reject a weak one: a password typed
by hand is not checked. A digest save that fails can lose its `body_id` (Postgres error
items carry no pairedItem) and then does not count towards the cap.

**Deploy note.** Migration 014 (CW-47) removes the four-argument `lock_summary_subject`.
Deactivate `wf-summarize` before migrating and reactivate it after importing the new export;
see [Deployment and operations](wiki/Deployment-and-Operations.md#upgrading-to-migration-014-per-run-leases).

---

## Appendix A — Failure-path patch

Concrete remediation for [CW-01](#cw-01--no-failure-path-anywhere-in-the-pipeline) and
[CW-02](#cw-02--videos-get-exactly-one-transcription-attempt-ever). Not applied.

### A.1 — Migration `002_failure_tracking.sql`

```sql
BEGIN;

ALTER TABLE documents ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE videos    ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;

ALTER TABLE documents ADD COLUMN IF NOT EXISTS last_failed_at timestamptz;
ALTER TABLE videos    ADD COLUMN IF NOT EXISTS last_failed_at timestamptz;

-- Partial indexes so claim queries stay cheap as the failed set grows.
CREATE INDEX IF NOT EXISTS documents_claimable_idx
  ON documents (status, published_at DESC)
  WHERE status <> 'failed';

CREATE INDEX IF NOT EXISTS videos_claimable_idx
  ON videos (status, published_at DESC)
  WHERE status <> 'failed';

-- Operator view: everything currently stuck, and why.
CREATE OR REPLACE VIEW pipeline_failures AS
  SELECT 'document' AS kind, d.id, b.short_name AS body, d.title,
         d.status, d.attempts, d.last_failed_at, d.error_message
  FROM documents d JOIN bodies b ON b.id = d.body_id
  WHERE d.status = 'failed' OR d.attempts >= 2
  UNION ALL
  SELECT 'video', v.id, b.short_name, v.title,
         v.status, v.attempts, v.last_failed_at, v.error_message
  FROM videos v JOIN bodies b ON b.id = v.body_id
  WHERE v.status = 'failed' OR v.attempts >= 2;

COMMIT;
```

`MAX_ATTEMPTS = 3` is assumed throughout below. Make it an n8n environment variable if
you want it tunable without editing workflow JSON.

### A.2 — Claim queries: count the attempt on claim, not on success

The attempt must be recorded when work *starts*, because a crashed execution never
reaches a success handler. Applies to `wf-extract`, `wf-summarize` (both claims), and
`wf-bills`.

```sql
-- wf-extract · Reclamar documento
WITH candidate AS (
  SELECT id FROM documents
  WHERE status = 'new'
    AND attempts < 3
    AND (locked_at IS NULL OR locked_at < now() - interval '20 minutes')
  ORDER BY published_at DESC NULLS LAST, created_at DESC
  FOR UPDATE SKIP LOCKED LIMIT 10
)
UPDATE documents d
SET locked_at = now(), locked_by = 'wf-extract', attempts = d.attempts + 1
FROM candidate c WHERE d.id = c.id
RETURNING d.id, d.title, d.file_url, d.body_id, d.source_url, d.attempts;
```

Changes from current: `attempts < 3` guard, `attempts + 1` increment, `DESC` ordering
per CW-06, `LIMIT 10` per CW-06, `attempts` returned so the error handler knows whether
this was the last try.

Apply the same three edits to:

- `wf-summarize` → `Reclamar documento extraído` (30-minute lease)
- `wf-summarize` → `Reclamar video transcrito` (30-minute lease)
- `wf-bills` → `Reclamar documento resumido` (20-minute lease)

### A.3 — The shared failure-handler node

Add one Postgres node per workflow, named `Registrar fallo`, wired to the **error
output** of every fallible node. Query:

```sql
UPDATE documents SET
  status = CASE WHEN attempts >= 3 THEN 'failed'::document_status ELSE status END,
  error_message = left($2, 2000),
  last_failed_at = now(),
  locked_at = NULL,
  locked_by = NULL
WHERE id = $1::uuid
RETURNING id, status, attempts;
```

`queryReplacement`:

```
={{ [ $('Reclamar documento').item.json.id,
      `${$json.error?.name || 'Error'}: ${$json.error?.message || JSON.stringify($json).slice(0,500)}` ] }}
```

Note the lease is released immediately rather than left to expire — a failed attempt
should be retryable on the next tick, not 20 minutes later. The `attempts` counter,
not the lease, is now what bounds retries.

The video equivalent targets `videos` with the same shape.

### A.4 — Wiring the error outputs

For each node listed below, set in the node JSON:

```json
"onError": "continueErrorOutput",
"retryOnFail": true,
"maxTries": 2,
"waitBetweenTries": 3000
```

then connect its **second** main output to `Registrar fallo`.

| Workflow | Nodes needing an error output |
|---|---|
| `wf-extract` | `Descargar PDF`, `Extraer texto n8n`, `OCR sidecar`, `Clasificar título económico`, `Aplicar clasificación` |
| `wf-summarize` | `Resumir fragmento`, `Validar resumen parcial`, `Consolidar resumen`, `Preparar guardado` |
| `wf-bills` | `Derivar identidad y etapa`, `Guardar proyectos y sesión` |
| `wf-digest` | `Redactar digest`, `Validar digest` |
| `wf-transcribe` (new, CW-02) | `Obtener transcripción`, `Guardar transcripción` |

`retryOnFail` handles transient 429s and network blips in-execution; `Registrar fallo`
handles everything that survives that. The two are complementary — without
`retryOnFail`, a single rate-limit response burns one of three permanent attempts.

Connections JSON for one example — note output index `1` is the error branch:

```json
"OCR sidecar": {
  "main": [
    [ { "node": "Normalizar OCR",   "type": "main", "index": 0 } ],
    [ { "node": "Registrar fallo",  "type": "main", "index": 0 } ]
  ]
}
```

### A.5 — Make the JSON parsers fail cleanly

`Validar resumen parcial`, `Preparar guardado` and `Validar digest` currently throw a
bare `Error`, which kills the execution before any handler runs. With A.4 in place the
throw is caught by the error output — but the message should carry enough to diagnose:

```js
let partial;
try {
  partial = JSON.parse(raw);
} catch (cause) {
  throw new Error(
    `Claude devolvió JSON inválido (chunk ${$json.chunk_index}/${$json.chunk_total}, ` +
    `${raw.length} chars): ${raw.slice(0, 300)}`
  );
}
```

Consider also a repair pass before giving up — trimming to the outermost `{...}` pair
recovers the majority of real-world malformed-JSON responses:

```js
const repaired = raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1);
```

### A.6 — New workflow `wf-transcribe.json` (CW-02)

```
Cada 10 minutos
  → Reclamar video sin transcripción   (postgres, claim + attempts, 45-min lease)
  → Obtener transcripción              (httpRequest, sidecar, 1800s, error → Registrar fallo)
  → Guardar transcripción              (postgres, sets status='extracted', clears lease)
```

Claim query as given in [CW-02](#cw-02--videos-get-exactly-one-transcription-attempt-ever).
`wf-ingest-video` is then truncated after `Insertar videos nuevos` — it discovers and
inserts only, and the transcribe node and its downstream are deleted from that file.

This also fixes the inline-blocking problem: transcription no longer sits inside the
hourly discovery run.

### A.7 — Surfacing failures in the web UI

`getHomeData` already computes a per-body source panel. Extend the `sources` query:

```sql
count(d.id) FILTER (WHERE d.status = 'failed')::int AS failed_count,
```

and add to the `SourceStatus` type in `web/lib/types.ts`:

```ts
failed_count: number;
```

Then in the `source-panel` block of `web/app/page.tsx`, the badge already branches on
`source.last_error`; add the failed count so a stuck pipeline is visible without a
psql session. Pair with the backlog gauge from CW-06.

### A.8 — Ordering

1. `002_failure_tracking.sql` — additive, safe to apply live.
2. Claim query edits (A.2) — safe; `attempts` defaults to 0 so nothing is
   retroactively excluded.
3. Error handler + wiring (A.3, A.4) — the substantive change; test one workflow
   end-to-end before doing the rest.
4. Parser hardening (A.5).
5. `wf-transcribe` split (A.6) — independent of 1–4, can proceed in parallel.
6. UI surfacing (A.7).

Steps 1–2 are worth doing immediately even if the rest waits: they stop the unbounded
retry loop and the associated API spend, which is the acute problem.

---

## Appendix B — What is working well

Recorded so it does not get refactored away by accident.

- **Idempotency is designed in, not bolted on.** The summary uniqueness key
  `(subject_type, subject_id, model, input_sha256)` is exactly right: re-running cannot
  re-bill for unchanged input, and a model change correctly invalidates.
- **Lease-based claiming with `FOR UPDATE SKIP LOCKED`** is the correct primitive at
  this scale. No broker, no Redis, no invented protocol. CW-06 is a tuning problem, not
  a design problem.
- **SSRF defence is above average** (`services/extractor/app/main.py:52`): HTTPS-only,
  IP-literal rejection, suffix-matched allowlist, and — the part most implementations
  miss — `follow_redirects=False` with full re-validation on every hop, plus a redirect
  cap and streaming size enforcement that does not trust `content-length`.
- **Bill numbering is consistent across two independently written codepaths.**
  `scripts/backfill_socrata.py:66` produces `PA-{:03d}-{year}`; the n8n regex builder
  produces the same. That is deliberate and it is what makes the backfill merge cleanly
  with live ingest.
- **The Senado adapter is correctly isolated.** Joomla HTML scraping is the most
  fragile input in the system, and it is the one that gets its own workflow, its own
  cursor, and a zero-result alarm that writes `last_error`. ADR-004 argues this well.
- **The extractor is genuinely stateless.** Temp directories are context-managed, the
  container runs as uid 10001 non-root, and the Whisper model is `lru_cache`'d rather
  than reloaded per request.
- **`n8n/README.md` is the best document in the repo.** Activation order,
  `NODE_FUNCTION_ALLOW_BUILTIN=crypto`, the Postgres node version pin with its reason,
  credential portability, and the first-run cursor seed. That is real operational
  knowledge written by someone who hit each of those problems.
- **The four-body seed uses fixed UUIDs** with `ON CONFLICT DO UPDATE`, which is what
  makes the workflow JSON portable across environments without credential or ID
  rewriting.

---

## Appendix C — Empirical validation (2026-09-20)

Everything above marked **▸ Measured** comes from this run. Executed against the running
Compose stack and live YouTube sources. Two findings revised the original review
*downward*; four new critical issues came out of it.

### C.1 — What was run

| step | method |
|---|---|
| Channel resolution | `yt-dlp -J` on handles, `ytsearch` for the rest |
| Discovery | `curl` on `feeds/videos.xml?channel_id=…` — the same endpoint `wf-ingest-video` uses |
| Caption availability | `yt-dlp -J`, inspecting `subtitles` / `automatic_captions` for `es*` |
| Caption download | the exact flags from `main.py:243-256`, including `--sub-langs "es.*,es"` |
| Parsing | the real `parse_vtt` extracted verbatim from `services/extractor/app/main.py` |
| End-to-end | `POST /transcript` against the running container |
| Whisper | forced via the one caption-less short video in the sample |
| Orphan behaviour | client aborted mid-transcription, container CPU/RSS sampled for 5 min |

Sample: 60 videos across three channels, history to 2019, 53 hours of material.

### C.2 — Channels as they actually exist

| body | channel | id | state |
|---|---|---|---|
| Cámara | Cámara de Representantes | `UCzescUFTh2jiZkYIx9uZtqA` | active |
| Cámara + Senado | **Canal Congreso Colombia** | `UCJfKMFp7dtO8mpHT56X0kJQ` | active — **carries both** ([CW-26](#cw-26--channelbody-attribution-is-impossible-as-designed)) |
| Concejo de Cartagena | Concejo Distrital de Cartagena | `UCX97c2GWfjPKBY5huL1QqcA` | active |
| Asamblea de Bolívar | asambleadebolivar | `UCX3zzBbab5HVCRXhLO1fzQg` | **empty** ([CW-29](#cw-29--the-asamblea-de-bolívar-channel-is-empty)) |

Plenary sessions live on the `/streams` tab, not `/videos`. RSS includes both.

### C.3 — Caption hit rate: 96.7%

| channel | n | manual | auto | none | hit |
|---|---:|---:|---:|---:|---:|
| canal-congreso | 20 | 0 | 20 | 0 | 100% |
| camara | 20 | 0 | 19 | 1 | 95% |
| concejo-cartagena | 20 | 0 | 19 | 1 | 95% |
| **total** | **60** | **0** | **58** | **2** | **96.7%** |

Zero manual captions anywhere — every transcript in the archive will be machine-generated
([CW-31](#cw-31--no-way-to-force-or-redo-a-transcription)).

End-to-end through the live sidecar, 4/4 returned `source=captions`:

```
QKyuouNbXfw  captions   5,847 chars   3s
ZbbFgGK-RQw  captions  16,018 chars   4s
2Z66hJzwQXE  captions  24,185 chars   4s
7J6LDTc-8tw  captions  53,792 chars   5s
```

**The two misses were not random.** One was a 25-min TV programme; the other a
**249-minute** Concejo session from 2020. Misses skew toward the videos most expensive to
fall back on.

### C.4 — Transcript size vs the 192k ceiling

Twelve videos parsed with the real `parse_vtt`:

```
video        min   chars    chunks  trunc   es-orig vs es
7Mr6D514DF8  215   148,934    14      -     identical
9LSOU2-UHEw  294   132,952    12      -     identical
mfBgKWpFVkc  208   112,816    10      -     identical
4Vr1_m1brAk  180   101,925     9      -     identical
…
over the 192,000-char ceiling: 0/12   (and 0/60 by duration extrapolation)
```

Speech density ~693 chars/min → ceiling ≈ 277 min of continuous speech. See the revision
in [CW-03](#cw-03--long-documents-are-silently-truncated-at-192k-chars). All 12 videos
produced two byte-identical VTTs
([CW-30](#cw-30--every-caption-track-is-downloaded-twice)).

### C.5 — Whisper: broken, then measured

Forcing the fallback returned HTTP 500 —
[CW-24](#cw-24--the-whisper-fallback-is-broken-in-the-shipped-image). After
`pip install requests` in the running container:

```
344s wall / 1500s audio = 0.23x realtime   (includes one-time ~480MB model download)
source=whisper  chars=19,045  HTTP=200
peak: ~389% CPU, 1.36 GiB RSS
→ 249-min caption-less session ≈ 57 min, against n8n's 30-minute timeout
```

Output was legible Spanish; 19,045 chars from 25 min is consistent with the ~693
chars/min caption rate, so the two paths agree on density.

### C.6 — Orphaned thread, confirmed

Client aborted at 40 s, simulating n8n's timeout:

```
baseline CPU      2.99%
client gone       16:49:09
  +12s            CPU=386.63%  MEM=1.190GiB
  +36s            CPU=389.96%  MEM=1.189GiB
  +72s            CPU=385.97%  MEM=1.361GiB
returned to idle  16:54:26   ->  317s past the abort
final             CPU=0.09%
log output for the abandoned request: NONE
```

Ran the full job to completion (~357 s, matching the 344 s standalone run) and discarded
the result — [CW-25](#cw-25--aborted-transcriptions-orphan-uncancellable-threads).

### C.7 — Confidence and limits

- **The 96.7% rate is an upper bound.** Measured from a residential IP. Caption fetching
  is the part of yt-dlp most affected by YouTube bot-detection; a datacenter deployment
  may do materially worse. Re-measure from the deployment host before relying on it.
- **The sample skews recent.** Only the Concejo set reaches back to 2019; the other two
  cover ~3 weeks. Older videos may have different caption coverage.
- **0.23x realtime is pessimistic**, including model download. No clean warm-cache figure
  was obtainable because `/transcript` has no `force_whisper`
  ([CW-31](#cw-31--no-way-to-force-or-redo-a-transcription)).
- **Single-host CPU figures.** AMD Ryzen 5 5600G, 12 threads, `WHISPER_MODEL=small`,
  `compute_type=int8`. Different hardware moves CW-13 and CW-25 proportionally.
- **Document truncation was NOT measured.** CW-03's document case — an OCR'd 400-page
  acta — remains untested and is the outstanding risk.

### C.8 — State of the environment

No project files were modified by this validation. The only mutation was
`pip install requests` **inside the running extractor container**, which is ephemeral and
reverted by:

```bash
docker compose up -d --build
```

Note that rebuilding also restores the CW-24 breakage until `requests` is added to
`requirements.txt`.

## October 1 review fixes — implementation complete, rollout blocked

The seven findings in the preproduction reset plan are addressed in code:
complete checkpoint sets gate consolidation and final persistence; bill stages use local
occurrence evidence and scheduled agenda wording; migration 013 adds source revisions,
atomic invalidation and evidence cleanup, with revision guards on success/failure writes;
bill pages use UUIDs; videos appear in activity/search/detail and link to sessions by explicit
identity; sessions render existing source summaries separately; forced Whisper bypasses
caption downloads; source-panel counts aggregate documents independently of cursors.

Verification: 20 extractor tests, 12 workflow test files, TypeScript, production build,
disposable Postgres migration application/replay and integration regressions, and isolated
n8n 2.38.7 complete/missing/partial-resume/full-resume runs with mocked model responses.
The database regressions cover stale success/failure writes, unchanged-byte summary reuse,
metadata preservation, derived bill/session cleanup, older events, equal numbers in separate
bodies, video search, multiple recordings, both source arrival orders, ambiguous identities,
canonical duplicate resolution and zero/one/multiple cursor counts. Production HTTP routes
were checked for UUID lookup/404 behavior, video details, session source summaries, and
video search. The explicit reset was tested in disposable Postgres and preserved the
four bodies, roles, schema, migration history, and a separate n8n database.

At the October 1 check, live rollout had **not** occurred. The local n8n installation restart-looped on a root-owned,
empty configuration mount and its configured database has no workflow tables. Existing
workflow IDs/credentials could not be recovered there. Archive data, seeded bodies, roles,
migration history, and the separate n8n database remained untouched. This is a historical
record; the current deployment and incremental recovery procedure follow below.

## October 23 integration and deployment state

Verified 2026-10-23: the pending October 2 work is preserved on
`codex/ingestion-reliability`, together with the four fixes prepared in the October 4
review workspace. The release includes ZIP/PDF extraction, a host-specific HTTP exception,
uploads-playlist discovery, live-broadcast deferral, WordPress reconciliation and title
decoding, joint-session visibility, and paced model fallback. Migrations 015 and 016 retain
their original contents; migration 017 adds shared video metadata/session refresh.

The additional fixes align accepted summary models across extraction and claims, repair
unlocked stranded summaries, advance WordPress cursors through excluded source items,
refresh video discovery evidence and session links without reprocessing, and close
upstream HTTP error responses without reading their bodies. Offline video recovery
previews by default and is idempotent when applied.

Read-only live checks found healthy application containers and a running desktop n8n.
Each of the seven workflow names has two imported copies, all inactive. The archive has
193 new documents, 25 new videos, 20 extracted videos, and zero summaries; the newest
document/video creation times are still September 21 UTC. Migrations through 016 are
recorded in the live database; 017 is pending. The earlier n8n restart-loop description
therefore no longer describes the running service, while pipeline activation is still
pending.

Use [the incremental recovery runbook](wiki/Review-Recovery-2026-10.md) for validation,
the current deployment record, and the remaining rollout steps.
