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
YOUTUBE_CHANNEL_CAMARA=
YOUTUBE_CHANNEL_SENADO=
YOUTUBE_CHANNEL_ASAMBLEA_BOLIVAR=
YOUTUBE_CHANNEL_CONCEJO_CARTAGENA=
NODE_FUNCTION_ALLOW_BUILTIN=crypto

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
2. `wf-extract.json` — claims one PDF, hashes it, tries n8n extraction, sends short/empty results to OCR, then classifies the title. The `crypto` built-in is required by its Code node. A PDF byte-identical to one already extracted is saved as status `duplicate` with `metadata.duplicate_of` pointing at the original; no claim picks it up. Saves take one advisory lock, so two executions extracting the same bytes at once produce one `extracted` row and one `duplicate` instead of a unique-key failure. Requires migration `009`.
3. `wf-summarize.json` — map/reduce structured Spanish summaries for documents and videos. Its uniqueness key prevents repeat model charges for the same input hash/model. Input is capped at 16 overlapping chunks, which reach **183,000 characters**; anything longer is summarized from that prefix only, and every summary records its coverage in `summaries.metadata` (`truncated`, `chars_total`, `chars_covered`) so the cut is never silent. Requires migration `010`.
4. `wf-bills.json` — derives project identities and procedural events and links agendas/actas into sessions. It also takes a provisional `bills.titulo` from the clause after the bill number when that clause opens with the usual formula ("por medio de la cual…", "por el cual…"), and never overwrites a title already stored. `estado` only moves forward in time with `last_movement_at`, so an older document processed late cannot rewind a bill's stage. Bare `PL 045/2024C` is recognised only with its chamber marker, because agendas also write Gaceta numbers as `PL 250/2026`.
5. `wf-digest.json` — runs at 06:00 America/Bogota.

Postgres runs in UTC, so the workflows never use `CURRENT_DATE` or `now()::date`: "today" is `(now() AT TIME ZONE 'America/Bogota')::date`, publication dates are converted to Bogotá before being cut to a day, and a calendar date stored in a `timestamptz` is anchored at Bogotá midnight. Otherwise anything after 19:00 Bogotá lands on the next day.
6. `wf-ingest-senado.json` — isolated Joomla ingest. A zero-link run writes an error to `source_cursors`, which the web UI surfaces.
7. `wf-ingest-video.json` — enable only after channel IDs have been resolved and entered.

The JSON files default to timezone `America/Bogota` and are deliberately inactive.

The exports use Postgres node version 2.7 because it correctly expands array-valued query parameters. Upgrade n8n before importing if that node version is unavailable in the instance.

## YouTube channel IDs

Use immutable channel IDs (`UC…`), not handles. Open each official channel, inspect its page source or YouTube RSS link, and enter the corresponding value. Leave an unresolved ID blank; that feed will be skipped.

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
