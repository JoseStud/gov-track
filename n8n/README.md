# n8n setup

The workflows in `workflows/` are inactive on import. Import all seven JSON files, attach one Postgres credential to every Postgres node, configure the environment variables below, test each workflow manually, and only then activate the schedules.

## Required n8n environment

```env
APP_USER_AGENT=CongresoWatch/0.1 (+https://your-domain.example/metodologia; mailto:contact@example.org)
EXTRACTOR_URL=http://extractor:8099
EXTRACTOR_API_KEY=use-the-same-secret-as-the-sidecar
OCR_TEXT_THRESHOLD=500

# Language model. These three are used only while LLM_BASE_URL is empty.
ANTHROPIC_API_KEY=...
ANTHROPIC_MODEL=claude-sonnet-4-5
ANTHROPIC_CLASSIFIER_MODEL=claude-haiku-4-5
# Set these instead to use any OpenAI-compatible provider. See "Choosing a language
# model provider" below.
LLM_BASE_URL=
LLM_API_KEY=
LLM_MODEL=
LLM_CLASSIFIER_MODEL=
# Optional: classifier on its own provider. See "Running the classifier on a different
# provider" below.
LLM_CLASSIFIER_BASE_URL=
LLM_CLASSIFIER_API_KEY=

SENADO_AGENDA_URL=https://www.secretariasenado.gov.co/index.php/orden-del-dia-senado
# Canal Congreso Colombia carries both chambers; see "YouTube channel IDs" below.
YOUTUBE_CHANNEL_CONGRESO=UCJfKMFp7dtO8mpHT56X0kJQ
YOUTUBE_CHANNEL_CAMARA=
YOUTUBE_CHANNEL_SENADO=
# Leave blank: the Asamblea de Bolívar has no videos on YouTube (CW-29).
YOUTUBE_CHANNEL_ASAMBLEA_BOLIVAR=
YOUTUBE_CHANNEL_CONCEJO_CARTAGENA=

# Required. n8n blocks $env access inside expressions by default, and every workflow
# here reads $env. Without this, all seven fail immediately with "access to env vars
# denied" -- before making a single request.
N8N_BLOCK_ENV_ACCESS_IN_NODE=false
```

Verified against n8n 2.38.7. If you run the workflows from the CLI rather than the
editor (`n8n execute --id=...`), note that the CLI starts its own task broker and will
collide with the running instance unless you give it a different port, e.g.
`N8N_RUNNERS_BROKER_PORT=5690`.

`n8n` runs outside this Compose project. It must be able to reach Postgres and the extractor. If n8n runs in another Docker Compose stack, attach both stacks to a shared external network or use host-accessible URLs.

## Choosing a language model provider

Four nodes call a model: `Clasificar título económico` (wf-extract), `Resumir fragmento`
and `Consolidar resumen` (wf-summarize), `Redactar digest` (wf-digest). They switch
together on a single variable.

**Leave `LLM_BASE_URL` empty** and they call Anthropic with `ANTHROPIC_API_KEY` /
`ANTHROPIC_MODEL` / `ANTHROPIC_CLASSIFIER_MODEL`, exactly as before.

**Set `LLM_BASE_URL`** and they speak OpenAI `chat/completions` to whatever is there,
authenticating with `Bearer $LLM_API_KEY`. `LLM_MODEL` becomes required — if it is missing
the node fails with a named error rather than sending a request with no model.

```env
LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_API_KEY=gsk_...
LLM_MODEL=llama-3.3-70b-versatile
LLM_CLASSIFIER_MODEL=llama-3.1-8b-instant   # optional; falls back to LLM_MODEL
```

The prompt, `max_tokens` and `temperature` are identical on both paths; only the envelope
differs (Anthropic takes `system` as a top-level field, OpenAI takes it as `messages[0]`).
`n8n/tests/provider-request.test.js` asserts that equivalence.

| Provider | `LLM_BASE_URL` | Notes |
|---|---|---|
| Anthropic | *(empty)* | Default. Paid. |
| Groq | `https://api.groq.com/openai/v1` | Free tier, daily token cap. Model list changes; pin and re-check. |
| Cerebras | `https://api.cerebras.ai/v1` | Free tier, fastest of these. Small model selection. |
| koboldcpp | `http://host.docker.internal:5001/v1` | Local, no key, no quota. **Classifier only — see below.** |

### Free tiers and the breaker

A daily token cap is a 429, and the circuit breaker added for CW-40 already handles it:
the `llm` row in `provider_state` opens, the claim queries stop claiming, and no row burns
an attempt while it is open. Exhausting a free tier therefore pauses the pipeline instead
of marking a day's documents as failed. It does *not* make the work happen — it just means
you lose the day rather than the documents.

### koboldcpp, measured on this machine

Gemma 4 26B-A4B q4_0 on a Ryzen 5 5600G + RX 6600, via `~/koboldcpp/start-gemma.sh`:

- **Classifier: good.** 10/10 correct on real Colombian document titles (including the
  accented `resolución` that used to be dropped silently), 2.1s average. This is the
  high-volume call, and it is free and unmetered here.
- **Summariser: not viable.** One 12,000-character chunk took **321s** and still hit the
  token ceiling — versus the `options.timeout` of 120s these nodes ship with. A two-chunk
  document would not finish.
- **At the default prefill batch size it wedged the GPU**: `radv/amdgpu: The CS has been
  cancelled because the context is lost` on the first 4,181-token prompt. `--blasbatchsize
  256` avoided it. Tiny classifier prompts never triggered it.
- **A wedged engine answers 200 OK** with `finish_reason=error` and an empty body — it
  does not return an HTTP error. The parsers now name that case explicitly instead of
  reporting it as malformed JSON.

So the useful local configuration is the classifier only — which is what the split below
is for.

One more constraint: koboldcpp holds ~14 GB of RAM on a 31 GB box, and the extractor's
Whisper path wants its own. They have not been measured running at the same time.

### Running the classifier on a different provider

`LLM_CLASSIFIER_BASE_URL` overrides `LLM_BASE_URL` for the classifier alone. This is the
configuration the measurements above point at — the cheap, high-volume call on free local
hardware, the expensive one hosted:

```env
LLM_CLASSIFIER_BASE_URL=http://host.docker.internal:5001/v1
LLM_CLASSIFIER_MODEL=koboldcpp/gemma-4-26B_q4_0-it
# summariser and digest, hosted:
LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_API_KEY=gsk_...
LLM_MODEL=llama-3.3-70b-versatile
```

Leaving `LLM_BASE_URL` empty in that example is also valid: the classifier runs locally
and the summariser stays on Anthropic.

Two things change when a distinct classifier endpoint is configured:

- **`LLM_CLASSIFIER_MODEL` becomes required** and no longer falls back to `LLM_MODEL`.
  A fallback would send one vendor's model name to another vendor — harmless on koboldcpp,
  a 404 on Cerebras.
- **The classifier gets its own circuit-breaker row**, `llm-classifier` (migration
  `008_classifier_provider_key.sql`). Sharing one row would mean a hosted daily cap
  pausing a local classifier that has no cap, and a local engine falling over pausing
  hosted summarisation. The web UI names whichever half is paused rather than saying
  "Modelo" for both.

Point both variables at the same URL and nothing splits: the classifier keys on `llm`
like everything else, and `llm-classifier` stays idle.

## Credential

Create one **Postgres** credential, for example `Congreso Watch Postgres`:

- Host: `postgres` when n8n shares the Docker network; otherwise the database host.
- Database: `congreso_watch`.
- User/password: the values from the root `.env`.
- SSL: off for the local Compose network; require SSL in production.

Assign this credential to every node whose type is Postgres. No credential identifiers are embedded in the JSON so imports remain portable.

## Workflows and activation order

1. `wf-ingest-wp.json` — one workflow, three staggered schedules. The HTTP node paginates the WordPress REST feed and waits 1.1 seconds between pages.
2. `wf-extract.json` — claims up to ten PDFs and sends each URL to the extractor's `/pdf-text`, which downloads and hashes the file and runs OCR itself when the text layer is short (CW-48); n8n never fetches the PDF. It then classifies titles it cannot recognise. A PDF byte-identical to one already extracted is saved as status `duplicate` with `metadata.duplicate_of` pointing at the original; no claim picks it up. Saves take one advisory lock, so two executions extracting the same bytes at once produce one `extracted` row and one `duplicate` instead of a unique-key failure. Requires migration `009`.
3. `wf-summarize.json` — requires migration `014`; deactivate it before migrating an existing install and reactivate it after importing this export ([upgrade steps](../wiki/Deployment-and-Operations.md#upgrading-to-migration-014-per-run-leases)). Map/reduce structured Spanish summaries for documents and videos. Its uniqueness key prevents repeat model charges for the same input hash/model. Input is capped at 16 overlapping chunks, which reach **183,000 characters**; anything longer is summarized from that prefix only, and every summary records its coverage in `summaries.metadata` (`truncated`, `chars_total`, `chars_covered`) so the cut is never silent. Requires migration `010`.
4. `wf-bills.json` — derives project identities and procedural events and links agendas/actas into sessions. It also takes a provisional `bills.titulo` from the clause after the bill number when that clause opens with the usual formula ("por medio de la cual…", "por el cual…"), and never overwrites a title already stored. `estado` only moves forward in time with `last_movement_at`, so an older document processed late cannot rewind a bill's stage. Bare `PL 045/2024C` is recognised only with its chamber marker, because agendas also write Gaceta numbers as `PL 250/2026`.
5. `wf-digest.json` — runs hourly from 06:00 to 23:00 America/Bogota and writes each body's digest once per day. A run that finds the LLM paused, or fails, leaves that body for the next hour, up to three failures a day that were not rate limits. Every run summarises the same fixed window: the 24 hours ending at 06:00. Items are the window's documents and videos, each with the summary of its current file or transcript.

Postgres runs in UTC, so the workflows never use `CURRENT_DATE` or `now()::date`: "today" is `(now() AT TIME ZONE 'America/Bogota')::date`, publication dates are converted to Bogotá before being cut to a day, and a calendar date stored in a `timestamptz` is anchored at Bogotá midnight. Otherwise anything after 19:00 Bogotá lands on the next day.
6. `wf-ingest-senado.json` — isolated Joomla ingest. A zero-link run writes an error to `source_cursors`, which the web UI surfaces.
7. `wf-ingest-video.json` — enable only after channel IDs have been resolved and entered. Each channel keeps a `source_cursors` row per body, and an empty feed writes an error there the same way the Senado ingest does (see "Video feed cursors" below).

The JSON files default to timezone `America/Bogota` and are deliberately inactive.

The hourly ingest schedules are staggered on off-round minutes so no two sources are hit at
once: `:07` Cámara, `:19` Asamblea, `:31` Concejo (all `wf-ingest-wp`), `:43` Senado, `:53`
video. Keep them apart if you add a source; `n8n/tests/ingest-schedules.test.js` fails on a
shared minute or a `:00` start.

The exports use Postgres node version 2.7 because it correctly expands array-valued query parameters. Upgrade n8n before importing if that node version is unavailable in the instance.

## YouTube channel IDs

Use immutable channel IDs (`UC…`), not handles. Open each official channel, inspect its page source or YouTube RSS link, and enter the corresponding value. Leave an unresolved ID blank; that feed will be skipped.

A feed is a **channel**, not a body. The national plenaries and commissions are broadcast on
one shared channel, **Canal Congreso Colombia** (`UCJfKMFp7dtO8mpHT56X0kJQ`), which carries
the Senado *and* the Cámara — the same day's Senado and Cámara plenaries sit side by side in
its feed. Put that channel in `YOUTUBE_CHANNEL_CONGRESO`, not in `YOUTUBE_CHANNEL_SENADO`.
Every video's body is then taken from its title (CW-26):

| Variable | Body of a video |
|---|---|
| `YOUTUBE_CHANNEL_CONGRESO` | From the title: `SENADO` -> Senado, `CÁMARA` / `REPRESENTANTES` -> Cámara. A title naming neither is **not ingested** — there is no correct body to file it under. |
| `YOUTUBE_CHANNEL_CAMARA`, `YOUTUBE_CHANNEL_SENADO` | From the title when it names a chamber, otherwise the channel's own body. Only for a chamber's *own* channel. |
| `YOUTUBE_CHANNEL_ASAMBLEA_BOLIVAR`, `YOUTUBE_CHANNEL_CONCEJO_CARTAGENA` | Always the channel's body. Titles are not consulted — "Cámara" there is the Cámara de Comercio. |

Matching ignores accents and case (`CÁMARA`, `Cámara`, `CAMARA` are the same). A joint
session that names both chambers — *Comisiones Económicas Conjuntas Senado y Cámara* — is
filed once, under the channel's own body if it has one and otherwise under the Senado, and
carries `metadata.attribution = 'joint'` plus both ids in `metadata.joint_body_ids`. Every
video records how it was attributed in `videos.metadata.attribution` (`title`, `channel` or
`joint`).

If the same channel ID is entered under two variables it is polled once, as a shared channel.
That covers an existing deployment that put Canal Congreso in `YOUTUBE_CHANNEL_SENADO`; moving
it to `YOUTUBE_CHANNEL_CONGRESO` is still the right configuration, because a chamber variable
falls back to that chamber for any title that names neither.

The feed only re-files a video it can still see — the 15 most recent. Videos filed under the
Senado before this change, and already out of the window, can be moved once by hand:

```sql
UPDATE videos SET body_id = '2e3f84bb-5dcc-47fa-af76-e90ad9e96ef1',
  metadata = metadata || '{"attribution": "title", "refiled": "CW-26"}'::jsonb
WHERE body_id = '4b8ea427-3af9-4989-8ae5-36e688871955'
  AND translate(upper(title), 'ÁÉÍÓÚ', 'AEIOU') ~ '\m(CAMARA|REPRESENTANTES)\M'
  AND translate(upper(title), 'ÁÉÍÓÚ', 'AEIOU') !~ '\mSENADO\M';
```

**Leave `YOUTUBE_CHANNEL_ASAMBLEA_BOLIVAR` blank.** The Asamblea Departamental de Bolívar has
no video source: `@asambleadebolivar` resolves to `UCX3zzBbab5HVCRXhLO1fzQg`, but that channel
has no videos tab and its RSS feed returns zero entries (measured 2026-09-20, CW-29). Of the
four bodies, three have video: the Senado and Cámara through Canal Congreso (and optionally
the Cámara's own channel), and the Concejo de Cartagena through its own channel. The
Asamblea's documents still come in through `wf-ingest-wp`. If the channel is entered anyway it
is polled every hour and raises the zero-result alarm below on every run — which is the
intended way to notice if it ever starts publishing, but otherwise just noise on the
Asamblea's row of the source panel.

Sessions are live broadcasts and live on the channel's `/streams` tab, not `/videos`. The RSS
feed includes them; a listing of `/videos` would miss every session.

## Which videos are ingested

Only legislative sessions are transcribed and summarised (CW-28). Every RSS entry is checked
on its accent- and case-folded title before anything is inserted, and an entry that fails is
not written to `videos` at all:

| Reason | Rule | Example |
|---|---|---|
| `live` | The 24/7 channel signal — a perpetual stream yt-dlp would never finish | `CANAL CONGRESO COLOMBIA SEÑAL EN VIVO` |
| `english` | English words (`COMMISSION`, `PLENARY`, `SENATE`, English month names, …) and no Spanish session or body word — a dub of a session already ingested in Spanish | `SEVENTH COMMISSION SENATE OF THE REPUBLIC - September 23, 2026` |
| `programme` | Starts with a channel programme's name, including those that contain a session word | `Comisiones al día I …`, `ANTES DE LA PLENARIA - …`, `FL 25 de sept I …`, `#NCR Emisión …` |
| `not_session` | None of `PLENARIA`, `COMISIÓN(ES)`, `SESIÓN(ES)`, `AUDIENCIA` | `FORO VÍA AL LLANO - …`, `XXXIII CONCURSO NACIONAL DE LA CANCIÓN INÉDITA …` |
| `unattributed` | On the shared channel, a session whose title names neither chamber (CW-26) | `COMISIÓN ORDENAMIENTO TERRITORIAL - 23 de Septiembre de 2026` |

Measured on the 60 newest items of Canal Congreso's `/streams` tab (2026-09-26): 31
ingested (18 Senado, 7 Cámara, 6 joint sessions), 20 English dubs, 6 unattributed, 2
non-session events, 1 live signal. Its RSS feed the same day: 5 of 15 ingested, 7
programmes, 3 unattributed. These titles, with their expected outcomes, are the fixture in
`n8n/tests/fixtures/video-titles.txt`.

Rejections are not written to `videos`, so nothing is transcribed for them, but they are
not invisible either: each run's `ingestion_runs.metadata.rejected_items` lists every one
with its id, title and reason, and `source_cursors.metadata.last_run.rejected` holds the
counts. To review what was filtered:

```sql
SELECT r.started_at, i->>'reason' AS reason, i->>'title' AS title, i->>'external_id' AS id
FROM ingestion_runs r, jsonb_array_elements(r.metadata->'rejected_items') i
WHERE r.workflow = 'wf-ingest-video' AND r.started_at > now() - interval '1 day'
ORDER BY r.started_at DESC;
```

The same items reappear in every run while they stay in the 15-item window, so expect
repeats. Videos ingested before this filter existed stay in `videos`; it does not delete.
The RSS feed does not say whether an item is live, so the live signal is recognised by its
title only. A session title in English only, with no Spanish counterpart, would be dropped
as a dub.

## Video feed cursors

YouTube's RSS feed returns the 15 newest items and cannot be paged, so the video ingest keeps
the evidence the WordPress and Senado ingests already keep (CW-27). On every run, each
channel writes:

- a `source_cursors` row per body it files videos for, keyed `(body_id, 'youtube:<channel_id>')`
  — one row for a body's own channel, one each for the Senado and Cámara on
  `YOUTUBE_CHANNEL_CONGRESO`. `last_seen_at` is the newest video filed for that body,
  `last_success_at` the last run that got a non-empty feed, and `metadata.last_run` the
  counts from that run. The homepage source panel groups every cursor by body, so a video
  feed's `last_error` shows on its body's row with no web change; it does not yet list video
  feeds separately.
- an `ingestion_runs` row (`workflow = 'wf-ingest-video'`, `body_id` NULL for the shared
  channel) with entries seen, videos inserted, and every item that was not ingested and why,
  in `metadata.rejected_items`.

Two conditions are raised in `last_error`, which the source panel shows as needing review:

| Condition | `last_error` | `last_success_at` |
|---|---|---|
| The feed returned no entries at all — a dead, wrong or never-used channel (CW-29) | `El feed de YouTube no devolvió entradas; revisar el canal` | not advanced |
| Even the oldest entry is newer than the newest one the previous run saw: more videos arrived than the 15-item window holds, so some were never seen | `Posible hueco: …; reconciliar` (also recorded in `metadata.last_gap`, and the run's status is `gap`) | advanced |
| The RSS request failed (DNS, 404, timeout) | the HTTP error, via `Registrar fallo de feed` | not advanced |

A failed RSS request now affects only its own channel; the other feeds and the transcription
claim still run.

There is no automated reconciliation yet. When a gap is reported, list the deeper history of
the channel's `/streams` tab and compare against `videos`:

```bash
yt-dlp --flat-playlist --playlist-end 200 --print '%(id)s|%(title)s' \
  "https://www.youtube.com/channel/<channel_id>/streams"
```

## First-run test

Set the Asamblea cursor before running the WordPress workflow:

```sql
INSERT INTO source_cursors (body_id, source, last_seen_at)
VALUES ('74f1b0dc-d3f6-47eb-8617-5f957c63d45d', 'wp-media', '2026-09-01T00:00:00Z')
ON CONFLICT (body_id, source) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at;
```

Run each workflow manually and inspect executions. Re-run the chain: the expected result is no new document rows and no new summary row for an unchanged `(subject, model, input_sha256)` tuple.

## Failure recovery

Claims expire after 20–30 minutes, so a stopped execution becomes retryable. To release a specific item immediately:

```sql
UPDATE documents SET locked_at = NULL, locked_by = NULL WHERE id = '<uuid>';
```

Do not point the WordPress workflow at the Gaceta JSF app. That source is intentionally deferred.
