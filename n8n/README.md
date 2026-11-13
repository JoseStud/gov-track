# n8n setup

The workflows in `workflows/` are inactive on import. Import all seven JSON files, attach one Postgres credential to every Postgres node, configure the environment variables below, test each workflow manually, and only then activate the schedules.

For an existing archive, follow [the October recovery runbook](../wiki/Review-Recovery-2026-10.md)
for migration order, imports, and recovery. Desktop deployment state was verified 2026-10-23.

## Required n8n environment

```env
APP_USER_AGENT=CongresoWatch/0.1 (+https://your-domain.example/metodologia; mailto:contact@example.org)
EXTRACTOR_URL=http://extractor:8099
EXTRACTOR_API_KEY=use-the-same-secret-as-the-sidecar

# Language model. These three are used only while LLM_BASE_URL is empty.
ANTHROPIC_API_KEY=...
ANTHROPIC_MODEL=claude-sonnet-4-5
ANTHROPIC_CLASSIFIER_MODEL=claude-haiku-4-5
# Set these instead to use any OpenAI-compatible provider. See "Choosing a language
# model provider" below.
LLM_BASE_URL=
LLM_API_KEY=
LLM_MODEL=
LLM_REASONING_EFFORT=     # optional, OpenAI path only; see the Gemini note below
# Optional, for free tiers. See "Free tiers and the breaker" below.
LLM_FALLBACK_MODELS=      # comma-separated, same endpoint and key, tried in order
LLM_REQUEST_INTERVAL_MS=0 # space model calls out; 0 sends a run's calls together
LLM_CLAIM_LIMIT=3         # documents (and videos) the summariser claims per run
LLM_CLASSIFIER_MODEL=
# Optional: classifier on its own provider. See "Running the classifier on a different
# provider" below.
LLM_CLASSIFIER_BASE_URL=
LLM_CLASSIFIER_API_KEY=

# Plain http: the Senado refuses every connection on 443 (measured 2026-10-02). An https
# value here fails every run with a 90 s timeout. See "Senado over plain HTTP" below.
SENADO_AGENDA_URL=http://www.secretariasenado.gov.co/index.php/orden-del-dia-senado
# Once a day each WordPress feed reaches back this many days behind its cursor; 0 = off.
WP_RECONCILE_DAYS=30
# Canal Congreso Colombia carries both chambers; see "YouTube channel IDs" below.
YOUTUBE_CHANNEL_CONGRESO=UCJfKMFp7dtO8mpHT56X0kJQ
# See "YouTube channel IDs": the only source of the Comisiones Económicas Conjuntas, and a
# second recording of every Cámara plenary.
YOUTUBE_CHANNEL_CAMARA=UCzescUFTh2jiZkYIx9uZtqA
YOUTUBE_CHANNEL_SENADO=
# Leave blank: the Asamblea de Bolívar has no videos on YouTube (CW-29).
YOUTUBE_CHANNEL_ASAMBLEA_BOLIVAR=
YOUTUBE_CHANNEL_CONCEJO_CARTAGENA=UCX97c2GWfjPKBY5huL1QqcA
# How far back each channel listing reaches, and the oldest video ingested.
YOUTUBE_LIST_LIMIT=100
YOUTUBE_MAX_AGE_DAYS=30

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

The `max_tokens` ceilings (6000 per chunk and for the consolidation, 3000 for the digest) are
sized for thinking models. Gemini 3 Flash cannot turn thinking off, and its thinking tokens
count against `max_tokens`: at the old 1400 one agenda chunk spent ~1350 on thinking and
returned 50 tokens of a truncated JSON object, which the validator rejects. A ceiling is not
a charge, so the higher values cost nothing on a response that fits.

The ceiling alone is not enough: with default thinking, gemini-3.5-flash spent ~5200 tokens
thinking on the same chunk and was truncated even at 6000. Set `LLM_REASONING_EFFORT`, which
is sent as `reasoning_effort` on OpenAI-path calls (never to Anthropic, and never to a
separate `LLM_CLASSIFIER_BASE_URL`). `minimal` works on gemini-3.5-flash; 3.7 and 3.8 reject
it with a 400 and need `low`.

| Provider | `LLM_BASE_URL` | Notes |
|---|---|---|
| Anthropic | *(empty)* | Default. Paid. |
| Groq | `https://api.groq.com/openai/v1` | Free tier, daily token cap. Model list changes; pin and re-check. |
| Cerebras | `https://api.cerebras.ai/v1` | Free tier, fastest of these. Small model selection. |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | Free tier (AI Studio key; free-tier input may be used to improve Google's products). Frequent 503 "high demand", which the breaker treats like a 429. |
| koboldcpp | `http://host.docker.internal:5001/v1` | Local, no key, no quota. **Classifier only — see below.** |

### Free tiers and the breaker

A daily token cap is a 429, and the circuit breaker added for CW-40 already handles it:
the `llm` row in `provider_state` opens, the claim queries stop claiming, and no row burns
an attempt while it is open. Exhausting a free tier therefore pauses the pipeline instead
of marking a day's documents as failed. It does *not* make the work happen — it just means
you lose the day rather than the documents.

Gemini's free tier, measured: **20 requests a day per model**, counted separately for each
model, answered past that with a 429 whose body names the quota
(`GenerateRequestsPerDayPerProjectPerModel-FreeTier`) and still says "retry in 40s".
Migration 015 and the settings above are built around that:

- **The breaker reads the error body.** A quota id containing "per day" (Gemini's, or
  Groq's "tokens per day") holds the breaker until five minutes past midnight Pacific,
  when Gemini resets, instead of probing every 30 minutes all day. A "retry in N s" or
  `retryDelay` longer than the backoff is respected. Other 429s and 503s back off 1, 2, 4,
  8, 16, then 30 minutes, as before.
- **`LLM_FALLBACK_MODELS`** lists further models on the same endpoint. Each model gets its
  own breaker row, `llm:<model>`, and a claim takes the first model whose row is closed;
  every call of that run uses it, and the summary is recorded under it. With no fallbacks
  the single model keeps the `llm` row. A run that falls back mid-document maps that
  document again with the new model: checkpoints are per model.
- **`LLM_REQUEST_INTERVAL_MS`** sets n8n's batching on the three summariser and digest
  calls, so a run's chunks go out one at a time at that spacing. Without it, n8n sends
  every item of a run at once: three documents of 16 chunks was 48 simultaneous requests.
- **`LLM_CLAIM_LIMIT`** caps the subjects per run (default 3, as before).
- **One summariser run at a time.** A paced run can outlast the five-minute schedule; the
  claim now waits while another execution holds a live lease, so runs never overlap and
  double the rate. A lease kept only as a failure's retry delay does not count.
- The model calls no longer set n8n's `retryOnFail`. With `continueErrorOutput` it never
  fired, and if it had it would have resent every item of the batch.

The configuration in use: one model for the classifier, the summaries and the digest.
gemini-3.5-flash-lite's free tier, measured on 2026-10-01 by exhausting it: 15 requests a
minute and 500 a day (`GenerateRequestsPerMinutePerProjectPerModel-FreeTier=15`,
`GenerateRequestsPerDayPerProjectPerModel-FreeTier=500`), where the Flash models stop at
20 a day. Keep the summariser and the classifier together under 15 a minute: each paces
itself at LLM_REQUEST_INTERVAL_MS, so 15000 is 8 a minute combined. On real inputs it
classified 6/6 titles correctly and returned complete, parseable JSON for a chunk, a
consolidation and a digest, each in under 6 s.

```env
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
LLM_API_KEY=...            # https://aistudio.google.com/apikey
LLM_MODEL=gemini-3.5-flash-lite
LLM_REASONING_EFFORT=low
LLM_REQUEST_INTERVAL_MS=15000
LLM_CLAIM_LIMIT=1
# LLM_CLASSIFIER_BASE_URL unset: the classifier shares the model, its quota and the
# `llm` breaker, and is paced by LLM_REQUEST_INTERVAL_MS like the other calls.
```

Measured demand (four weeks of ingest to 2026-09-21, sizes from 58 extracted documents):
about 7 documents a day costing ~22 calls, ~4.75 videos costing ~30, up to 4 digests,
and ~7 classifier calls, so ~63 calls a day. The classifier's `max_tokens` is 1000 for the
same reason as the summariser's ceilings: at 40, thinking consumed the whole budget and
returned "pon", "act" or nothing.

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

1. `wf-ingest-wp.json` — one workflow, three staggered schedules. The HTTP node paginates the WordPress REST feed and waits 1.1 seconds between pages. It takes PDFs, and ZIPs whose file name says attendance or votes (`asistencia`, `votación`): the Cámara publishes each plenary's attendance and roll-call votes only as a ZIP of PDFs, which the extractor's `/pdf-text` unpacks and reads (each PDF page by page, OCR'd where scanned, joined under its file name). `wf-extract` files them as `doc_type = 'votacion'`. Its other ZIPs (acta annexes, conflict-of-interest registers) are not taken. Titles are stored as text: the HTML entities WordPress puts in `title.rendered` are decoded (migration `016` decodes the ones already stored), and the Cámara's `EN-PROCESO.pdf` placeholders are skipped. See "WordPress reconcile sweep" below.
2. `wf-extract.json` — claims up to ten PDFs and sends each URL to the extractor's `/pdf-text`, which downloads and hashes the file and runs OCR itself when the text layer is short (CW-48); n8n never fetches the PDF. It then classifies titles it cannot recognise. A PDF byte-identical to one already extracted is saved as status `duplicate` with `metadata.duplicate_of` pointing at the original; no claim picks it up. Saves take one advisory lock, so two executions extracting the same bytes at once produce one `extracted` row and one `duplicate` instead of a unique-key failure. Requires migration `009`.
3. `wf-summarize.json` — requires migration `014`; deactivate it before migrating an existing install and reactivate it after importing this export ([upgrade steps](../wiki/Deployment-and-Operations.md#upgrading-to-migration-014-per-run-leases)). Map/reduce structured Spanish summaries for documents and videos. Its uniqueness key prevents repeat model charges for the same input hash/model. Input is capped at 16 overlapping chunks, which reach **183,000 characters**; anything longer is summarized from that prefix only, and every summary records its coverage in `summaries.metadata` (`truncated`, `chars_total`, `chars_covered`) so the cut is never silent. Requires migration `010`.
4. `wf-bills.json` — derives project identities and procedural events and links agendas/actas into sessions. It also takes a provisional `bills.titulo` from the clause after the bill number when that clause opens with the usual formula ("por medio de la cual…", "por el cual…"), and never overwrites a title already stored. `estado` only moves forward in time with `last_movement_at`, so an older document processed late cannot rewind a bill's stage. Bare `PL 045/2024C` is recognised only with its chamber marker, because agendas also write Gaceta numbers as `PL 250/2026`.
5. `wf-digest.json` — runs hourly from 06:00 to 23:00 America/Bogota and writes each body's digest once per day. A run that finds the LLM paused, or fails, leaves that body for the next hour, up to three failures a day that were not rate limits. Every run summarises the same fixed window: the 24 hours ending at 06:00. Items are the window's documents and videos, each with the summary of its current file or transcript.

Postgres runs in UTC, so the workflows never use `CURRENT_DATE` or `now()::date`: "today" is `(now() AT TIME ZONE 'America/Bogota')::date`, publication dates are converted to Bogotá before being cut to a day, and a calendar date stored in a `timestamptz` is anchored at Bogotá midnight. Otherwise anything after 19:00 Bogotá lands on the next day.
6. `wf-ingest-senado.json` — isolated Joomla ingest. A zero-link run writes an error to `source_cursors`, which the web UI surfaces. Its first successful run keeps only the cursor's 30-day window rather than the whole first page. Requires the extractor's `HTTP_DOWNLOAD_HOSTS` (see "Senado over plain HTTP").
7. `wf-ingest-video.json` — enable only after channel IDs have been resolved and entered. Discovery goes through the extractor's `/channel-videos`, so the extractor must be rebuilt first. Each channel keeps a `source_cursors` row per body, and an empty feed writes an error there the same way the Senado ingest does (see "Video feed cursors" below).

### Senado over plain HTTP

`secretariasenado.gov.co` refuses every connection on port 443 — measured 2026-10-02 from
two networks, `ECONNREFUSED` — and serves the agenda listing and its PDFs on port 80 only.
Before this was handled, every Senado run timed out after 90 s and no Senado document was
ever ingested. Two settings make it work:

- `SENADO_AGENDA_URL` in n8n starts with `http://`. PDF links are resolved against it, so
  they are stored as `http://` too.
- The extractor's `HTTP_DOWNLOAD_HOSTS` names `secretariasenado.gov.co` (the Compose default).
  Every other host stays HTTPS-only. An `https://` URL on a named host is still fetched over
  TLS, and a redirect up to `https://` is followed, so once the site serves TLS again it is
  enough to switch `SENADO_AGENDA_URL` back.

Downloads from this host are unauthenticated: a network in between could alter them. The
archive keeps the SHA-256 of every file it extracted, which is what to compare against if
that is ever in doubt.

### WordPress reconcile sweep

The WordPress cursor only moves forward on `modified`, so a PDF that was not in the feed when
the cursor passed it was never asked for again. The 2026-10-02 audit found one: Cámara media
`241741` (*Plenaria-Orden del Dia-Proyectos (2026-09-02)*, modified 2026-08-28) was missing
from a run that stored both of its neighbours, and the same query returns it today. Making
an attachment visible (detaching it from an unpublished post) does not change its modified
time, and the Cámara serves its REST API through a response cache; either explains it.

Once every 23 hours, each WordPress feed's request starts `WP_RECONCILE_DAYS` (default 30)
back from now instead of at the cursor. Already-stored PDFs are a no-op in the upsert. What
the sweep finds behind the cursor is counted in
`source_cursors.metadata.last_reconcile.recovered`; a non-zero value is a document the
incremental feed had skipped. The sweep fits inside `WP_MAX_PAGES_PER_RUN` (about three pages
for the Cámara's 30 days).

The JSON files default to timezone `America/Bogota` and are deliberately inactive.

The hourly ingest schedules are staggered on off-round minutes so no two sources are hit at
once: `:07` Cámara, `:19` Asamblea, `:31` Concejo (all `wf-ingest-wp`), `:43` Senado, `:53`
video. Keep them apart if you add a source; `n8n/tests/ingest-schedules.test.js` fails on a
shared minute or a `:00` start.

The exports use Postgres node version 2.7 because it correctly expands array-valued query parameters. Upgrade n8n before importing if that node version is unavailable in the instance.

## YouTube channel IDs

Use immutable channel IDs (`UC…`), not handles. Open each official channel, inspect its page source or YouTube RSS link, and enter the corresponding value. Leave an unresolved ID blank; that feed will be skipped.

| Channel | ID | Carries |
|---|---|---|
| Canal Congreso Colombia | `UCJfKMFp7dtO8mpHT56X0kJQ` | Senado and Cámara plenaries and commissions |
| Cámara de Representantes | `UCzescUFTh2jiZkYIx9uZtqA` | Cámara plenaries, and the Comisiones Económicas Conjuntas, which Canal Congreso did not carry once from 2026-08-22 to 2026-10-01 |
| Concejo Distrital de Cartagena | `UCX97c2GWfjPKBY5huL1QqcA` | Concejo plenaries |

Measured 2026-10-02 against each channel's full listing. Canal Congreso carries every Cámara
plenary, and the Cámara's own channel carries them too, under different video ids. Enabling
`YOUTUBE_CHANNEL_CAMARA` therefore adds the Comisiones Económicas Conjuntas (the 2027 budget
debates) *and* a second recording of each plenary. Both recordings attach to the same
session, but each is transcribed and summarised; nothing is deduplicated across channels. It
is enabled in the example configuration: the joint budget committees are worth that cost.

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
carries `metadata.attribution = 'joint'` plus both ids in `metadata.joint_body_ids`. A title
that names neither chamber but is a session of both counts as naming both: `CONGRESO PLENO`
(the 20 July installation, the Contralor and CNE elections), `CONJUNTAS` (*Comisiones
Primeras Conjuntas*) and `BICAMERAL`. Session identity records the Congreso pleno as its own
corporation, `congreso pleno`. A joint video is listed on every chamber's page and goes into
every chamber's digest. Every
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

Sessions are live broadcasts and live on the channel's `/streams` tab, not `/videos`. The
uploads listing that `/channel-videos` reads (`playlist?list=UU…`) holds both.

### How videos are discovered

n8n no longer reads YouTube itself. `Listar videos del canal` asks the extractor's
`/channel-videos` for each channel, which combines two sources:

- the channel's uploads listing through yt-dlp, `YOUTUBE_LIST_LIMIT` entries deep (default
  100; about three weeks of Canal Congreso), with titles requested in Spanish. Without
  `lang=es` YouTube hands yt-dlp machine-translated English titles for some videos;
- the RSS feed, which only holds the 15 newest entries but has their exact publication times.

RSS alone was not enough. On Canal Congreso its 15 entries covered under a day (2026-10-01
07:33 to 2026-10-02 04:40), so any n8n outage longer than that lost sessions for good. The
Cámara's feed answers 404 or 500 every time, and the Concejo's did so on one of two requests
the same day. Either source failing leaves the other; the run records `listing_ok`, `rss_ok`
and their `errors` in `metadata.last_run`.

A listed video has no publication time unless RSS still holds it. It then gets the date its
title names, at 12:00 Bogotá (sessions name their date), or the time it was first seen;
`videos.metadata.published_at_source` says which (`rss`, `title`, `discovered`). Videos older
than `YOUTUBE_MAX_AGE_DAYS` (default 30) are not ingested (`too_old`), so a first run does not
queue months of a quiet channel for transcription. The first run still queues what the window
holds: on 2026-10-02 that was 32 Canal Congreso sessions, 14 Cámara and 5 Concejo.

A broadcast still on air is in the listing from the moment it starts. The extractor answers
its transcript request with 409 and the attempt is handed back, so a six-hour plenary is
transcribed once it ends instead of failing three times while it runs.

## Which videos are ingested

Only legislative sessions are transcribed and summarised (CW-28). Every RSS entry is checked
on its accent- and case-folded title before anything is inserted, and an entry that fails is
not written to `videos` at all:

| Reason | Rule | Example |
|---|---|---|
| `live` | The 24/7 channel signal — a perpetual stream yt-dlp would never finish | `CANAL CONGRESO COLOMBIA SEÑAL EN VIVO` |
| `english` | English words (`COMMISSION`, `PLENARY`, `SENATE`, English month names, …) and no Spanish session or body word | `SEVENTH COMMISSION SENATE OF THE REPUBLIC - September 23, 2026` |
| `programme` | Starts with a channel programme's name, including those that contain a session word | `Comisiones al día I …`, `ANTES DE LA PLENARIA - …`, `FL 25 de sept I …`, `#NCR Emisión …` |
| `not_session` | None of `PLENARIA`, `COMISIÓN(ES)`, `SESIÓN(ES)`, `AUDIENCIA` | `FORO VÍA AL LLANO - …`, `XXXIII CONCURSO NACIONAL DE LA CANCIÓN INÉDITA …` |
| `unattributed` | On the shared channel, a session whose title names neither chamber (CW-26) | `COMISIÓN ORDENAMIENTO TERRITORIAL - 23 de Septiembre de 2026` |
| `too_old` | Published, by RSS time or by the date in its title, more than `YOUTUBE_MAX_AGE_DAYS` ago | `Sesión Plenaria del Concejo Distrital de Cartagena - marzo 30 de 2026` |

Measured on the 60 newest items of Canal Congreso's `/streams` tab (2026-09-26): 31
ingested (18 Senado, 7 Cámara, 6 joint sessions), 20 English titles, 6 unattributed, 2
non-session events, 1 live signal. The 20 English titles were not dubs: that listing was taken
without `lang=es`, and each is YouTube's translation of a Spanish session title on the same
video id (`H9rkd9nFLAA` is *PLENARIA DE LA CÁMARA DE REPRESENTANTES - 15 DE SEPTIEMBRE DE
2026*). The RSS feed always gave the Spanish titles, so no session was lost to the rule, and
`/channel-videos` now asks for Spanish. Its RSS feed the same day: 5 of 15 ingested, 7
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

A rejected item is logged on the first run that lists it, not again while it stays in the
listing: each run compares against the ids the previous run saw. Videos ingested before this
filter existed stay in `videos`; it does not delete. The 24/7 live signal is recognised by its
title only. A title that YouTube serves only in English would be dropped.

## Video feed cursors

The channel listing reaches `YOUTUBE_LIST_LIMIT` entries back and no further, so the video
ingest keeps the evidence the WordPress and Senado ingests already keep (CW-27). On every run,
each channel writes:

- a `source_cursors` row per body it files videos for, keyed `(body_id, 'youtube:<channel_id>')`
  — one row for a body's own channel, one each for the Senado and Cámara on
  `YOUTUBE_CHANNEL_CONGRESO`. `last_seen_at` is the newest video filed for that body,
  `last_success_at` the last run that got a non-empty feed, and `metadata.last_run` the
  counts from that run, with every listed id (`listed_ids`). The homepage source panel groups every cursor by body, so a video
  feed's `last_error` shows on its body's row with no web change; it does not yet list video
  feeds separately.
- an `ingestion_runs` row (`workflow = 'wf-ingest-video'`, `body_id` NULL for the shared
  channel) with entries seen, videos inserted, and every item that was not ingested and why,
  in `metadata.rejected_items`.

Two conditions are raised in `last_error`, which the source panel shows as needing review:

| Condition | `last_error` | `last_success_at` |
|---|---|---|
| The channel listed no entries at all — a dead, wrong or never-used channel (CW-29) | `El feed de YouTube no devolvió entradas; revisar el canal` | not advanced |
| None of the ids this run listed was listed by the previous run: more videos arrived than the listing holds, so some were never seen | `Posible hueco: …; subir YOUTUBE_LIST_LIMIT …` (also recorded in `metadata.last_gap`, and the run's status is `gap`) | advanced |
| `/channel-videos` failed (both the listing and RSS, or the extractor is down) | the HTTP error, via `Registrar fallo de feed` | not advanced |

Gaps are judged by ids, not times: most listed entries carry no time, and the uploads listing
is not strictly in time order. A failed listing affects only its own channel; the other feeds
and the transcription claim still run. To recover after a gap, raise `YOUTUBE_LIST_LIMIT`
(up to 300) for one run.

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
