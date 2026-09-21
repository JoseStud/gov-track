# Remediation plan — agentic workloads

**Created 2026-09-20. Applied 2026-09-20** — see [Status](#status) for what was
verified and what could not be. Companion to [open-issues.md](open-issues.md). Scope is the
unattended, model-driven half of the pipeline: `wf-extract`, `wf-summarize`,
`wf-digest`, and the extractor sidecar.

## Why these and not the other twenty-odd

The pipeline treats a model call like an HTTP call. It is not one. Four properties are
unhandled everywhere they appear:

| Property of model work | What the pipeline assumes | Issues it causes |
|---|---|---|
| Output is non-deterministic and can be malformed | Every response parses | CW-01, CW-32, CW-33 |
| Every attempt costs money | Retries are free | CW-01, CW-06, CW-34 |
| Every attempt can consume unbounded CPU/wall time | Work finishes or times out | CW-13, CW-25 |
| Failures are silent unless surfaced | Errors reach an operator | CW-01, CW-33 |

Everything below is one of those four. Issues outside that set — search, timezones,
caching, SSRF — are left in `open-issues.md`.

Three issues in this plan are new and not yet in `open-issues.md`; they were found while
checking how the model steps handle their own output. They are marked **NEW** and are
code-reading, not measurement, unlike the `▸ Measured` findings in Appendix C there.

---

## Ordering constraint

**CW-06's fix is actively harmful before CW-01's lands.** Raising the claim batch from
`LIMIT 1` to `LIMIT 10` multiplies the throughput of a pipeline that currently retries
poison pills forever. Ten times the throughput is ten times the burn. Phase 4 must come
last, and the phases are numbered in dependency order, not severity order.

---

## Initial deployment assessment

Run against a genuinely clean slate: `docker compose down -v` (volume destroyed), then
`up`, then the workflows, on 2026-09-20.

**Verdict: a fresh deployment now bootstraps and produces a working site. Before this
session it could not.** The pipeline was not slow or partially broken on first run — it
ingested nothing at all, recorded no error, and repeated the same failing crawl every
hour indefinitely ([CW-35](open-issues.md)). That is now fixed and verified.

### What a clean deploy does now, measured

| | |
|---|---|
| Services healthy from `up` | 18s |
| Migrations applied on the fresh volume | 001–004, automatically via `docker-entrypoint-initdb.d` |
| Bodies seeded | 4 |
| First ingest run | **12s, 192 documents** across three bodies, all cursors advanced |
| Second ingest run | confirmed no-op |
| Extraction | works, including the OCR path (4 documents with `ocr_used = true`) |
| Site | renders summaries, the backlog panel, and a source marked `REVISAR` |

### The project's own verification checklist

From `wiki/Quality-Attributes.md`, all eight items, actually executed:

| Check | Result |
|---|---|
| Apply the migration twice without error | **Pass** — all four migrations, twice each |
| Exactly four seeded bodies | **Pass** |
| Accented and unaccented queries return the same document | **Pass** — `sesión` and `sesion` both return 11 |
| Scanned acta → non-empty OCR text with `ocr_used = true` | **Pass** — 4 documents took the OCR path |
| Full pipeline twice, second run a no-op | **Pass** for ingest and extraction; summarization was re-verified earlier in the session, not on this clean run (free-tier model quota) |
| Interrupt a claimed job, let the lease expire, confirm retryable | **Pass** — lock released, `attempts` preserved, and now an error recorded, which the wiki claimed but no code did |
| Force a Senado zero-result run and confirm an error is visible | **Now passes** — it failed at the start of this assessment: the run died and wrote nothing. `last_error` and `ingestion_runs` are now written, and the homepage shows `REVISAR` |
| Web app without Postgres degrades gracefully | **Pass** — HTTP 200 with the degradation banner |

### Blockers and risks for a real deployment

1. **Senado ingests nothing.** `secretariasenado.gov.co` is unreachable — 90s timeouts
   from both host and container. External to this codebase, but one of four bodies
   currently contributes zero documents, and the site will show it as `REVISAR`
   indefinitely.
2. **Secrets are all defaults.** There is no `.env` in the tree, so the stack runs on
   Compose fallbacks including `EXTRACTOR_API_KEY=change-me-too`. That must be set
   before anything is exposed, along with the rest of
   [CW-12](open-issues.md)/[CW-14](open-issues.md)/[CW-15](open-issues.md), which this
   plan did not touch.
3. ~~**No backoff against the model provider.**~~ **Fixed** — see
   [CW-40](open-issues.md). A rate limit no longer consumes an attempt, a shared circuit
   breaker in `model_provider_state` gates every model-calling claim query with a
   doubling cooldown capped at 30 minutes, and the cooldown is visible on the homepage.
   Verified against a provider returning real 429s: 15 documents failed by rate limits
   across two runs consumed **0 attempts**, and **0** documents were claimed while the
   breaker was open.
4. **[CW-21](open-issues.md), the model identifiers, is still open on purpose.** The
   model string is part of the `summaries` uniqueness key, so changing it re-summarizes
   the whole archive at full cost. Budget it deliberately.
5. **[CW-03](open-issues.md)'s document truncation is still unmeasured**, and now more
   reachable than before: the OCR path demonstrably works, so long scanned actas will
   arrive.
6. **Asamblea de Bolívar's YouTube channel is empty** ([CW-29](open-issues.md)), so the
   video path covers three bodies, not four.
7. **A 45-video backlog now takes nine hourly runs to drain** at 5 per run. That is the
   deliberate trade for not tripping YouTube's bot detection, but it means a channel
   that posts heavily can stay behind. Raise the cap only alongside the pacing.

### Configuration a real deployment needs

Beyond the documented list in `n8n/README.md`:

```env
N8N_BLOCK_ENV_ACCESS_IN_NODE=false   # required; without it all seven workflows fail
WP_MAX_PAGES_PER_RUN=10              # per-run page cap added by the CW-35 fix
```

To backfill history deliberately, move a cursor back and let it walk forward:

```sql
UPDATE source_cursors SET last_seen_at = '2025-01-01' WHERE body_id = '<id>';
```

At 10 pages an hour the Cámara's 87-page archive takes about nine hours, paced, without
the full-archive crawl that CW-35 was about.

---

## Phase 0 — Preconditions and one-liners

- [x] **0.1 — `git init`** (CW-10). Phases 1–2 rewrite seven workflow JSON files with no
      undo. `.gitignore` already excludes `.env`, `node_modules/`, `postgres-data/`.
- [x] **0.2 — `requests==2.32.3` → `services/extractor/requirements.txt`** (CW-24).
      `faster-whisper==1.1.1` imports `requests` without declaring it, and relied on
      `huggingface-hub` to supply it; `huggingface_hub` 1.x dropped `requests` for
      `httpx`. Whisper is 100% broken in the shipped image without this line. Verified
      by container-local install during the Appendix C testing; that install was
      reverted by the rebuild.
- [x] **0.3 — `retryOnFail` on the five model/sidecar HTTP nodes.** No schema change.
      Today a single 429 or 529 kills the execution mid map/reduce and discards every
      paid call made so far in it.

      | Workflow | Node |
      |---|---|
      | `wf-extract` | `Descargar PDF`, `OCR sidecar`, `Clasificar título económico` |
      | `wf-summarize` | `Resumir fragmento`, `Consolidar resumen` |
      | `wf-digest` | `Redactar digest` |
      | `wf-ingest-video` | `Obtener transcripción` |

**Explicitly deferred: CW-21 (model identifiers).** The model string is part of the
`summaries` uniqueness key `(subject_type, subject_id, model, input_sha256)`, so moving
to `claude-sonnet-5` re-summarizes the entire archive at full cost. That is a budgeted
decision for the operator, not a cleanup, and it should happen only once the cost
controls in Phases 2 and 4 exist. Left untouched by this plan on purpose.

---

## Phase 1 — Make failure a first-class state

CW-01 and CW-02. The keystone: nearly everything downstream depends on a row being able
to stop being retried.

- [x] **1.1 — `db/migrations/002_failure_tracking.sql`.** `attempts` and
      `last_failed_at` on `documents` and `videos`; partial indexes so claim queries
      stay cheap as the failed set grows; a `pipeline_failures` view for operators.
- [x] **1.2 — Count the attempt on claim, not on success.** A crashed execution never
      reaches a success handler, so incrementing there means a crash loop is free. All
      four claim queries: `wf-extract`, both claims in `wf-summarize`, `wf-bills`.
      Adds an `attempts < 3` guard and returns `attempts` so the error handler knows
      whether this was the last try.
- [x] **1.3 — A `Registrar fallo` node per workflow**, wired to the error output of
      every fallible node. Writes `error_message`, sets `last_failed_at`, releases the
      lease, and transitions to `status = 'failed'` at `attempts >= 3`.
- [x] **1.4 — Exclude `status = 'failed'` from every claim query.**
- [x] **1.5 — Surface it.** Backlog and failure counts in the homepage source panel.
      A queue that grows without bound is currently invisible; so is a poison pill.

---

## Phase 2 — Handle the model's non-determinism

Where the real work is. All three are new findings.

### 2.1 — Check `stop_reason` **(NEW — CW-32)**

`stop_reason` appears nowhere in any workflow. Four nodes ask for JSON under a token
ceiling and parse the result with a bare `JSON.parse`:

| Node | `max_tokens` |
|---|---|
| `wf-summarize` → `Resumir fragmento` | 1400 |
| `wf-summarize` → `Consolidar resumen` | 1800 |
| `wf-digest` → `Redactar digest` | 900 |
| `wf-extract` → `Clasificar título económico` | 40 |

When the model hits the ceiling the JSON is truncated, `JSON.parse` throws
`Claude devolvió JSON inválido`, and under CW-01 the row retries forever. The diagnostic
is worse than the bug: the error logs `raw.slice(0, 200)` — the **first** 200 characters,
which in a truncation are always perfectly well-formed. The operator sees valid JSON in
an "invalid JSON" error.

- [x] Treat `stop_reason === "max_tokens"` as its own failure class with a distinct
      message, separate from a genuine parse failure.
- [x] Log the tail of the response, not the head, on parse failure.

*Untested.* Whether truncation actually fires at 1400 tokens on dense legislative chunks
is unknown. The cheap test is to record `stop_reason` and count over a week.

### 2.2 — Stop the classifier failing closed **(NEW — CW-33)**

`wf-extract` → `Aplicar clasificación`:

```js
const docType = allowed.find(value => raw.includes(value)) || 'irrelevant';
```

`wf-summarize` claims with `d.doc_type <> 'irrelevant'`. So any classifier hiccup — an
empty response, a chatty preamble, a refusal, a timeout that `retryOnFail` exhausts —
resolves to `irrelevant` and **permanently removes the document from the archive**, with
no error, no retry, and no way to find it again. This is the only defect in the plan that
silently destroys content rather than costing money.

Two further problems in the same line:

- `raw` is lowercased but never unaccented. A returned `resolución` does not contain
  `resolucion`, so it falls into the black hole.
- `find` + `includes` returns the *first array element* appearing anywhere in the
  response. `"una agenda o acta"` classifies as `agenda`, because `agenda` is earlier in
  the array — not because it matched better.

- [x] Unparseable → `null` and throw, so it becomes a Phase 1 failure record.
      `irrelevant` must mean the model said irrelevant, never that the model failed.
- [x] Normalize accents before matching; match the whole response, not a substring.
- [x] Give the classifier a system prompt constraining it to a bare label.

### 2.3 — Persist map-step partials **(NEW — CW-34)**

`summaries` holds one row per subject, written only after the reduce step succeeds. The
map results live in n8n execution memory and nowhere else. A failure at chunk 16 of 16
discards all sixteen paid calls — and under CW-01 the row is reclaimed 30 minutes later
and all sixteen are paid again, forever.

- [x] New table `summary_chunks`, unique on
      `(subject_type, subject_id, input_sha256, model, chunk_index)`.
- [x] Insert each partial as soon as it validates.
- [x] `Crear fragmentos` skips chunk indices already stored, so a retry resumes rather
      than restarts.
- [x] Delete the chunk set once the consolidated summary is saved.

Keying on `input_sha256` and `model` means a content change or a model change correctly
invalidates the cache — the same invariant `summaries` already uses.

---

## Phase 3 — Bound the expensive work

- [x] **3.1 — CW-25: move Whisper into a subprocess.** The `asyncio.wait_for` fix
      sketched in Appendix A is a trap: it returns an error to the caller but does not
      stop the thread. Measured, the CPU kept burning for 317s after the client
      disconnected, with memory still growing and zero log output. `asyncio.to_thread`
      runs on a `ThreadPoolExecutor` and is uncancellable by construction. Only running
      the model in a child process — via the existing `_run()` helper, which already
      does `process.kill()` on timeout — actually reclaims the CPU.
- [x] **3.2 — CW-13: concurrency limit on the sidecar.** A semaphore around the OCR and
      transcription paths; return 429 when saturated rather than queueing unboundedly.
      Measured cost of one Whisper run: ~389% CPU, 1.36 GiB, 0.23x realtime.
- [x] **3.3 — CW-31: `force_whisper` on `/transcript`**, mirroring `/pdf-text`'s
      `force_ocr`. Currently there is no way to re-transcribe a video with poor
      auto-captions, and every transcript in the archive is machine-generated (measured:
      0% manual captions across 60 videos). Also unblocks the warm-cache benchmark that
      Appendix C could not obtain.

**Not doing: CW-03's ceiling.** Video is a confirmed near-miss — 0 of 60 exceed the
192k-char cap, ceiling ~277 minutes of speech. The document path is the unmeasured risk
and the entire reason the cap exists. An OCR'd 400-page acta answers it; changing the
number without that measurement is guessing. Left open.

---

## Phase 4 — Throughput

- [x] **4.1 — CW-06: raise the claim batch.** `wf-extract` and `wf-bills` to 10;
      `wf-summarize` to **3, not 10** — it is the only stage with a per-item model cost,
      and 3 subjects x 2 claims x up to 16 chunks is already 96 calls per tick.
      `FOR UPDATE SKIP LOCKED` is already in every claim query and is pointless at
      `LIMIT 1` — with a single worker there is never contention to skip. The correct
      primitive is present and unused.
- [x] **4.2 — Flip claim ordering to `DESC`.** All three processing workflows drain
      oldest-first while the homepage renders newest-first, so under any backlog the
      view the product is built around is the last to fill.

Last on purpose. See [Ordering constraint](#ordering-constraint).

---

## Status

All five phases applied, on branch `fix/agentic-workloads`, one commit per phase.
`git init` was step 0.1, so the baseline is commit 1 and every change is reversible.

### What was verified, and how

| Change | Verification | Level |
|---|---|---|
| Migrations 002/003 | Applied twice against the running Postgres; idempotent | **Executed** |
| Claim / failure / checkpoint SQL | One transaction exercising claim → checkpoint → replay → resume → fail → terminal → success, rolled back | **Executed** |
| Claim query plans | `EXPLAIN` on all four: index scans on the new partial indexes, no seq scans | **Executed** |
| CW-24 (`requests`) | `import faster_whisper` in the rebuilt image | **Executed** |
| CW-25 (orphans) | Client abort mid-transcription, `docker stats` until idle | **Measured** |
| CW-13 (concurrency) | 3 concurrent jobs against a limit of 2 | **Measured** |
| CW-31 (`force_whisper`) | Live call returning `source=whisper` on a captioned video | **Measured** |
| Classifier logic | The real node code run in Node against nine model responses | **Executed** |
| Web tier | `tsc --noEmit` and `next build` | **Executed** |
| Every workflow | Imported into n8n 2.38.7 and executed individually against live Postgres + extractor | **Executed** |
| Model success paths (`Resumir fragmento`, `Consolidar resumen`, `Redactar digest`) | Run against a real model through an Anthropic→Gemini translating proxy | **Executed** |
| Web tier with real data | Homepage rendered real summaries and the health panel | **Executed** |

### Workflow test results

All seven were imported into a throwaway n8n 2.38.7 on the project's Docker network and
executed one at a time, against the live Postgres and extractor. This replaced the
"nothing was verified" caveat this document previously carried.

| Workflow | Result |
|---|---|
| `wf-ingest-wp` | **Fails on a cold start** ([CW-35](open-issues.md)); passes with a realistic cursor — 99 documents, all three cursors advanced |
| `wf-ingest-senado` | **Blocked upstream.** `secretariasenado.gov.co` times out from host and container alike. Workflow behaved correctly; recorded nothing |
| `wf-extract` | **Passes** after two fixes. 10 claimed, 2 extracted, 1 ghost row, 7 correctly recorded Anthropic 401s |
| `wf-ingest-video` | **Never worked** ([CW-36](open-issues.md)). After the fix: 45 videos across 3 channels, failure isolation verified |
| `wf-bills` | **Passes.** Claimed, derived a session, flagged `bill_events_processed` |
| `wf-summarize` | **Passes end to end** against a real model, including a natural mid-run failure and its resume (below) |
| `wf-digest` | **Passes.** Digest row written with a real Spanish title, tl_dr and one highlight |

Five bugs surfaced, two of them introduced by this plan. Both of mine were in changes
that looked obviously correct on paper:

- `Evaluar texto y título` read `$json.title`, but `Extraer texto n8n` replaces the item
  json, so `title` was `undefined` and **every document failed**. The `.first()` I
  removed in Phase 4 was working around exactly this; `.item` is the right fix.
- `Guardar extracción` ended up assigning `error_message` twice after the Phase 1 edit,
  which Postgres rejects outright. The query already set it at the end.

Three were pre-existing and are now filed as CW-35 through CW-39.

**CW-34's fix is verified end to end**, and this is the cleanest result of the run.
Comparing the two executions:

```
cold run:    Crear fragmentos -> ¿Fragmento pendiente? -> Resumir fragmento  (paid call)
resume run:  Crear fragmentos -> ¿Fragmento pendiente? -> Agrupar fragmentos
                               -> Reunir fragmentos -> Consolidar resumen
```

With the chunks already checkpointed, `Resumir fragmento` **did not execute at all**.
The map stage was skipped and the stored partials were read back — which is the whole
point of the checkpoint.

**The design flaw the testing caught** is [CW-38](open-issues.md): an n8n error item
from a Postgres node carries no `pairedItem`, so `$('...').item` throws and the failure
handler becomes the thing that fails. This document previously listed that as the risk
to check first, and it turned out to be real. Handlers now degrade to `NULL` rather than
throwing, and a `Recuperar leases vencidos` sweeper catches anything whose identity was
lost, because it needs no paired-item data at all.

### The model paths, and how they were tested

Claude on Vertex is listed for this GCP project but its only supported action is
`requestAccess`, so it is not usable without enabling it in Model Garden. Rather than
leave these untested, the workflows were run against **Gemini on its free tier, behind a
translating proxy that speaks the Anthropic Messages API**. The point of the proxy is
that the nodes were *not* modified: they kept sending Anthropic-shaped requests and kept
parsing `content[0].text` and `stop_reason`, so what ran is the shipped code. Only the
URL differed, and only in the imported test copies — the repo files still point at
`api.anthropic.com`.

What that establishes: the request bodies are well-formed enough for a real model to
answer, the map/reduce fan-out and regrouping work, the validators accept real model
output including markdown-fenced JSON, the summaries and digests are written correctly,
`attempts` resets on success, and the chunk checkpoint is cleaned up. What it does not
establish is anything Anthropic-specific about the wire format beyond the fields these
workflows read.

**The best evidence came from a failure nobody staged.** On the first full run, Gemini
returned a transient **503** on one of three `Consolidar resumen` calls — the reduce
step, after the map calls had been paid for. The run recorded it and moved on. On the
next run:

```
¿Fragmento pendiente?   outputs = [2, 1]     <- 2 to the map branch, 1 skipped
Resumir fragmento       ran with 2 items, not 3
```

The document whose reduce had failed resumed from its checkpoint, skipped its paid map
call entirely, and completed. That is precisely the scenario
[CW-34](open-issues.md) describes, occurring naturally and handled correctly. Before the
checkpoint existed, that 503 would have discarded the map work and re-paid for it on
every retry, forever, because there was also no attempt limit.

### Corrections the work forced

- **CW-25's fix was wrong the first time, and measurement caught it.** Moving Whisper
  into a subprocess and adding a `CancelledError` branch to `_run` was not enough: the
  orphan still ran **101 seconds** past the client abort. Uvicorn does not cancel the
  handler task when a client disconnects, so `CancelledError` never fired and the job
  simply finished. The fix that works polls `request.is_disconnected()` and cancels the
  task explicitly. Re-measured: **317s → 7s**. The plan's own framing — that
  `asyncio.wait_for` is a trap because it returns without stopping the work — turned out
  to apply to the first replacement too.
- **CW-33 was worse than described.** Two more paths defaulted into the same black hole:
  the `|| 'irrelevant'` fallback in `Guardar extracción`'s parameters, and
  `wf-summarize` claiming on `doc_type <> 'irrelevant'`, which is `NULL` — and therefore
  excludes — for any document with no `doc_type` at all.
- **Phase 4 was more invasive than "change 1 to 10".** `Calcular SHA-256` matched claims
  by array position, which silently attributes one document's hash and title to another
  row as soon as an item is dropped by an error output. Fixed with `itemMatching()`.
- **Warm-cache Whisper is faster than reported.** `force_whisper` made the measurement
  possible: 969s of audio in 163s, **0.17x realtime**, against the 0.23x in Appendix C
  that included the model download. A 249-minute caption-less session is therefore
  ~42 minutes, not ~57 — still over the 30-minute n8n timeout, so CW-02's conclusion is
  unchanged.

### Found while applying, fixed in passing

An upstream 404 escaped `_download` as an unhandled `httpx.HTTPStatusError` and surfaced
as a **500**. With Phase 0.3's `retryOnFail` now in place, a permanently missing file
would have looked like a transient server fault and been retried as one. Mapped to
422 for 4xx and 502 for 5xx.

### Deliberately not done

- **CW-21, the model identifiers.** Still `claude-sonnet-4-5` / `claude-haiku-4-5`
  everywhere. The model string is part of the `summaries` uniqueness key, so changing it
  re-summarizes the entire archive at full cost. That is the operator's budget decision,
  and nothing here should make it silently.
- **CW-03's chunk ceiling.** Video is a measured near-miss; the document case is still
  unmeasured, and an OCR'd 400-page acta is what would answer it. Changing the number
  without that measurement is guessing.
- **CW-09, testing.** Three tests now cover the extractor changes, but the Dockerfile
  still does not copy `tests/` into the image, so they only run against a bind mount or
  a local environment. The wider testing gap is untouched.

### Operational note

`EXTRACTOR_MAX_CONCURRENT_JOBS` defaults to 2 and `WHISPER_TIMEOUT_SECONDS` to 1500,
chosen to expire just inside `wf-ingest-video`'s 1800000 ms node timeout so the
extractor returns a real 504 rather than having the caller give up on it. Both belong in
`.env` for a real deployment. There is no `.env` in this working tree, so the stack is
running on the Compose defaults — including `EXTRACTOR_API_KEY=change-me-too`.

---

## Provider portability (2026-09-20, follow-up)

Prompted by a shortlist of free providers — Groq, Cerebras, and "look for local
koboldcpp". koboldcpp was found installed at `~/koboldcpp` with Gemma 4 26B-A4B q4_0, not
running.

The shortlist could not be acted on as-is. All four model calls were welded to the
Anthropic request and response shape across eight places, so "use Groq instead" meant
eight coordinated edits with nothing to catch a mismatch. That is the same weld that made
the Gemini free-tier exhaustion during the CW-40 work unrecoverable in the moment. So the
portability came first ([CW-42](open-issues.md#cw-42--the-pipeline-was-welded-to-one-vendors-api-shape)),
and the provider choice became a variable rather than a rewrite.

`LLM_BASE_URL` empty keeps Anthropic exactly as it was; set, it sends OpenAI
`chat/completions` to Groq, Cerebras or a local engine. One variable, because two
half-configured ones is the failure mode worth designing out. Migration
`007_llm_provider_key.sql` re-keys the breaker row from `anthropic` to `llm` — the role,
not the vendor — carrying any live cooldown across so a switch cannot hand the new
provider a free pass.

### What the measurement changed

The intent was to move the pipeline to a free provider. What the numbers support is
moving *half* of it:

| Call site | Prompt | koboldcpp result |
|---|---|---|
| `Clasificar título económico` | ~60 tokens | 10/10 correct, 2.1s avg |
| `Resumir fragmento` | 4,185 tokens | 321s, still hit the token ceiling |

The classifier is the high-volume call and it runs free, unmetered, and correctly on
hardware already sitting idle. The summariser is 2.7x past the 120s timeout these nodes
ship with, on a chunk that is not unusually large — and that is before the RAM question:
koboldcpp holds ~14 GB on a 31 GB box that also runs the extractor's Whisper path.

Splitting them is not possible today — `LLM_BASE_URL` moves all four nodes together —
and is filed as [CW-41](open-issues.md#cw-41--the-provider-switch-is-all-or-nothing-which-is-the-wrong-granularity)
rather than bolted on, because a real split also needs a second breaker key: a local
engine's failures should not pause hosted summarisation.

Groq and Cerebras are configured but **unverified**. Both need an account key that does
not exist on this machine, and no key was requested. What is verified is the shape they
will be called with.

### Two hazards the local engine exposed

- The first 4,181-token prompt **wedged the GPU** at koboldcpp's default prefill batch
  size (`radv/amdgpu: The CS has been cancelled because the context is lost`). The kernel
  reset the ring; the Vulkan context stayed gone for the life of the process.
  `--blasbatchsize 256` avoided it, and the small classifier prompts never triggered it.
- **A wedged engine answers HTTP 200** with `finish_reason=error` and an empty body. No
  error status, nothing for `retryOnFail` or the breaker to react to, and every later
  request answers identically until the process restarts. Previously this surfaced as
  "JSON invalido" — which reads like a prompt problem and invites exactly the wrong fix.
  The parsers now name it.

### Verification

`wf-extract` ran end to end in n8n 2.38.7 against local koboldcpp and classified a real
document through the OpenAI path — `doc_type = irrelevant`, breaker untouched, attempts
reset. That also confirms `specifyHeaders: "json"` works in this n8n version, which is
what lets the header set switch cleanly instead of sending both vendors' headers with one
side blanked.

The Anthropic branch cannot be exercised without a key. It is covered instead by two new
dependency-free test files — the first automated tests over the workflow JSON in this
repo:

- `n8n/tests/provider-request.test.js` — evaluates the shipped `url` / `jsonHeaders` /
  `body` expressions under Anthropic, an OpenAI-compatible provider, and a misconfigured
  one, and asserts the two working branches send the **same** prompt, `max_tokens` and
  `temperature`. That equivalence is the whole safety property of the switch.
- `n8n/tests/provider-response.test.js` — runs the four parsers against both response
  shapes, both spellings of truncation, a wedged engine, an empty answer and a two-label
  answer.

60 request assertions and 23 parser assertions, all passing. Migration 007 was applied
twice against the live database to confirm idempotency, with a live cooldown seeded
beforehand to confirm it carries across the rename.

---

## Splitting the provider (2026-09-20, CW-41)

`LLM_CLASSIFIER_BASE_URL` / `LLM_CLASSIFIER_API_KEY` override `LLM_BASE_URL` /
`LLM_API_KEY` for the classifier alone. That is the configuration the previous section's
measurements pointed at: the cheap, high-volume call on free local hardware, the expensive
one hosted.

Two decisions did more work than the variables themselves.

**`LLM_CLASSIFIER_MODEL` stops falling back to `LLM_MODEL`** once a distinct endpoint is
configured, and throws a named error when absent. Falling back would send one vendor's
model name to another vendor — which koboldcpp ignores and Cerebras 404s, i.e. the
failure would be invisible exactly where the local engine is in play.

**The breaker key follows the endpoint** rather than the pipeline. A distinct classifier
endpoint keys on `llm-classifier` (migration `008`); the same endpoint keys on `llm` and
leaves that row idle. This required turning the key from a SQL literal into a bound query
parameter across three `wf-extract` nodes — parameterised rather than interpolated, so
the SQL stays static. Without it, the split would have been cosmetic: a hosted daily cap
would still pause a local classifier that has no cap, and a local engine falling over
would still pause hosted summarisation.

### Verified, with a stub standing in for the hosted side

The hosted endpoint was pointed at a local process that recorded every request and
answered 429, so a leak could not pass silently.

| Check | Result |
|---|---|
| `wf-extract` classifies via the local endpoint | `doc_type = irrelevant` |
| Requests the classifier sent to the hosted stub | **0** |
| Hosted breaker open → extraction still runs? | yes |
| Hosted breaker open → summarisation stops? | yes, 0 claimed of 3 ready |
| The stub's 429s opened which row? | `llm` only; `llm-classifier` untouched |
| Attempts burned by those 429s | **0** |
| Classifier breaker open → `wf-extract` claims | **0**, document left `new` at 0 attempts |

### A correctness bug the switch exposed

`summaries.model` and `summary_chunks.model` were bound to
`$env.ANTHROPIC_MODEL || 'claude-sonnet-4-5'` regardless of who did the work. That string
is not a label: it is part of the claim predicate and part of the chunk uniqueness key.
Under a switched provider it would have suppressed re-summarisation forever under a false
attribution, and — worse — allowed partial chunks written by one model to be consolidated
by another, silently defeating the invariant CW-34's resume rests on.

Filed and fixed as CW-43, with `n8n/tests/summary-model-identity.test.js` asserting both
that the identity follows the configured provider and that the downstream nodes keep
carrying it forward rather than re-deriving it. Verified live: the same run that reported
`claude-sonnet-4-5` before the fix reports `hosted-model-stub` after.

This is the second time a change in this area turned up a defect that only became live
once something adjacent became configurable. It is worth assuming there are more.

### Observed, not fixed

Every idle claim emits `{"success": true}` from the Postgres node rather than no items,
which flows into the next node and fails there. Consequences today are nil, but it makes
"nothing to do" indistinguishable from a failure in the execution log. Filed as CW-44;
fixing it touches every workflow's topology and nothing depends on it being wrong.
