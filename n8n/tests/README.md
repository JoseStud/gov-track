# Workflow tests

Plain `node`, no dependencies, no n8n required. Run from anywhere:

    node n8n/tests/provider-request.test.js
    node n8n/tests/provider-response.test.js
    node n8n/tests/provider-split.test.js
    node n8n/tests/summary-model-identity.test.js
    node n8n/tests/ingest-schedules.test.js
    node n8n/tests/video-ingest.test.js
    node n8n/tests/document-ingest.test.js
    node n8n/tests/claim-guard.test.js
    node n8n/tests/summary-coverage.test.js
    node n8n/tests/extract-duplicate.test.js
    node n8n/tests/bill-title.test.js
    node n8n/tests/timezone.test.js
    node n8n/tests/extract-failure-routing.test.js
    node n8n/tests/lease-token.test.js
    node n8n/tests/review-recovery.test.js

All read the workflow JSON in `../workflows` directly, so they test what actually ships
rather than a copy.

**`provider-request.test.js`** evaluates the `url`, `jsonHeaders` and `body` expressions of
the four model-calling nodes under three settings — Anthropic (no `LLM_BASE_URL`), an
OpenAI-compatible provider, and a misconfigured one — and asserts that the two working
branches send the *same* prompt, `max_tokens` and `temperature`. That last assertion is the
point of the file: the whole provider switch is only safe if changing providers does not
quietly change the prompt.

**`provider-response.test.js`** runs the four parser `jsCode` bodies against both response
shapes plus the degenerate ones: truncation under either vendor's spelling
(`stop_reason=max_tokens` / `finish_reason=length`), a local engine answering 200 OK with
`finish_reason=error`, an empty answer, and a two-label answer.

**`provider-split.test.js`** covers CW-41: the classifier following
`LLM_CLASSIFIER_BASE_URL` while the summariser and digest keep following `LLM_BASE_URL`,
and the circuit-breaker key following the endpoint. That key matrix includes the case
that must *not* split — both variables naming the same URL — because a spurious second
breaker row is the quiet failure here, not a loud one.

**`summary-model-identity.test.js`** covers CW-43: the model recorded against a summary
must be the model that produced it, since that string is part of both the claim predicate
and the `summary_chunks` uniqueness key. It also asserts the downstream nodes keep
carrying the value forward rather than re-deriving it from `$env`.

**`ingest-schedules.test.js`** covers CW-19: the five hourly ingest triggers (three
WordPress, Senado, video) each fire on their own off-round minute — none on `:00`, none on a
multiple of five, no two sharing a minute, and at least eight minutes between consecutive
starts — so the government servers and YouTube are never hit in one burst.

**`video-ingest.test.js`** runs the discovery half of `wf-ingest-video` —
`Configurar feeds` and `Interpretar entradas` — against real titles copied from Canal
Congreso's `/streams` tab and RSS feed and from the Cámara and Concejo channels, fed in the
shape the extractor's `/channel-videos` answers, with the parser's clock pinned. It covers
CW-26: which body a title resolves to on the shared channel versus a chamber's own channel
versus a local one, accented, unaccented, lower-case and pre-decomposed spellings, joint
sessions, and a shared-channel title that names no body being left out rather than guessed.
For CW-27 it checks the parser emits one record per feed — cursor rows per body, the run
summary, the rejected items, and the zero-result flag on an empty feed (the Asamblea de
Bolívar case from CW-29) — and the wiring: a failed RSS request or save goes to
`Registrar fallo de feed`, whose parameters degrade to NULL when pairing is lost (CW-38).
For CW-28 it replays `fixtures/video-titles.txt` — 110 real titles from four sources, each
with the outcome it must get (a body, or a rejection reason) — and a set of spelling
variants: `SEÑAL`/`SENAL`/decomposed `Ñ`, accented and unaccented `SESIÓN`/`COMISIÓN`,
English dubs, and programmes versus sessions that merely contain a programme word. When a
channel's titles change shape, add the new ones to the fixture with the outcome they
*should* get and let the test say whether the filter agrees.
From the 2026-10-02 audit it checks discovery through `/channel-videos`: an RSS time when
there is one, otherwise the date the title names (the forms the channels use, including
"01 OCTUBRE DE 2026", "OCT 01 2026" and "…Cartagena-Jun 1 de 2026") or NULL for first-seen,
the `too_old` cutoff and `YOUTUBE_MAX_AGE_DAYS`, the listed ids kept for the gap check, a
broken RSS feed recorded rather than fatal, and the request's limit. The fixture's 20
`-english` titles are YouTube's machine translations of Spanish sessions, not dubs; they are
kept as English-title cases.
For CW-49 it checks `Registrar fallo`: an extractor 429 is saturation, and an extractor 409
a broadcast still on air; both hand the attempt back without opening the YouTube breaker, while yt-dlp's own throttling text, relayed as 422,
still opens it. It also checks that `Obtener transcripción` has no `retryOnFail`.
Finally it covers CW-44 for this workflow: `¿Video reclamado?` passes a claimed row and
stops the `{"success": true}` placeholder a zero-row claim emits, it is the only way into
`Obtener transcripción`, and every node is reachable from the trigger.

**`document-ingest.test.js`** comes from the 2026-10-02 audit that re-crawled every source
and compared it with the archive. It runs `wf-ingest-wp`'s `Normalizar lote` on verbatim
`title.rendered` values — numeric, hex and named entities decoded, unknown and out-of-range
ones left alone, the Cámara's `EN-PROCESO.pdf` placeholders dropped — and binds the reconcile
sweep's parameters: the 30-day default, `WP_RECONCILE_DAYS=0`, the request starting at
`modified_after`. It runs `wf-ingest-senado`'s `Normalizar enlaces Senado` on the Senado's
real first page: plain-HTTP links by default, the cursor's 30-day window on a first run, the
id cursor after it. It also keeps, of every ZIP the Cámara uploaded in September, only the
attendance and vote archives, and checks `wf-extract` files those as `votacion` without
turning an agenda that announces a vote into one. On the video side, `CONGRESO PLENO`,
`CONJUNTAS` and `BICAMERAL` titles are filed as joint sessions of both chambers. The sweep's SQL and migration `016` run against Postgres in
`scripts/test-database.js`.

**`claim-guard.test.js`** covers CW-44. A zero-row claim (`WITH ... UPDATE ... RETURNING`)
comes out of the Postgres node as one `{"success": true}` item, not as no items, so each
claim-based workflow now routes its claim through an IF on a real identifier. The test
checks the wiring rather than the node's existence: every claim feeds the guard, the
guard's true branch is the only way into the first work node, its false branch is empty,
and the condition rejects the placeholder but passes a claimed row. It also pins down why
`wf-digest` needs no guard: its collector is a `SELECT` by n8n 2.38.7's own rule (the first
command keyword outside parentheses, so `WITH ... SELECT` counts), and n8n does answer that
with zero items. The rule is ported into the test, together with a check that it still reads
a claim as an `UPDATE`.

**`summary-coverage.test.js`** covers CW-03. It runs the real `Crear fragmentos`,
`Validar resumen parcial`, `Agrupar fragmentos` and `Preparar guardado` code, simulates the
two SQL hops in between (`Guardar fragmento`, `Reunir fragmentos`) from their own `SELECT`
lists and `queryReplacement`, and asserts that `truncated` / `chars_total` /
`chars_covered` reach the `metadata` parameter of the save -- on a cold run, a partial
resume, and a full resume that skips the map stage. Those SQL hops are the reason for the
simulation: they rebuild the item from their column lists, so a field not selected there is
silently dropped, and only an end-to-end walk notices. The arithmetic cases pin the real
ceiling at 183,000 characters (the chunks overlap), not the 192,000 the issue quotes.

**`extract-duplicate.test.js`** covers CW-04's shape: the advisory lock is the first
statement of `Guardar extracción`, duplicates get `'duplicate'` rather than `'summarized'`,
and no claim query can select a duplicate. The race itself needs a real database and was
run against the live Postgres rather than here: two sessions, each one multi-statement
query (one implicit transaction, as n8n sends a batch), saving the same hash while the
first held its transaction open. Without the lock the second failed on the unique key and
lost its whole batch; with it the second waited ~2s and saved its row as `duplicate` of the
first. Same-batch duplicates (two items, one transaction) resolve the same way.

**`bill-title.test.js`** covers CW-16: the real `Derivar identidad y etapa` code against
realistic Cámara, Senado, Asamblea and Concejo titles -- guillemets, curly and straight
quotes, titles wrapped across lines of extracted text, chamber suffixes -- plus the cases
that must yield no title (no formula, a formula after a sentence break) or no bill at all
(a Gaceta citation, "plenaria"). The Gaceta case is verbatim from an agenda in the archive,
where an earlier draft of the pattern invented bill `PL-250-2026`. It also pins the
upsert's CW-17 rule -- `estado` changes only when `last_movement_at` does not go back --
which was exercised against the live Postgres in a rolled-back transaction: a late
radicación dated before a segundo debate left the stage at segundo debate.

**`timezone.test.js`** covers the workflow half of CW-20: no SQL in the four
extract/summarize/bills/digest workflows uses a session-time-zone date (`CURRENT_DATE`,
`now()::date`, `date_trunc` on `now()`), and wf-bills' derived `event_date` / fallback
`session_date` stay on the Bogotá day across the 19:00-midnight window where UTC has
already rolled over.

**`extract-failure-routing.test.js`** covers CW-45, CW-46 and CW-48. It evaluates
`wf-extract`'s `Registrar fallo` parameters as each of its five sources with 429, 503 and 529
errors: only `Clasificar título económico` may report a provider rate limit, and only an
`Extraer texto en sidecar` 429 counts as extractor saturation. For CW-48 it checks that n8n
never downloads the document itself. The only HTTP nodes are the extractor call, which
receives `file_url` in its body, and the classifier. No binary handling or `require` is
left, and `Evaluar texto y título` takes the hash, OCR flag and page count from the
extractor's answer. It also checks that no comment in the
query names a parameter by number, because the Postgres node substitutes those as text,
comments included. It also checks that the extractor call has no `retryOnFail`. The same
three outcomes run against real Postgres and inside an isolated n8n in
`scripts/test-database.js`.

**`lease-token.test.js`** covers CW-47. It walks every Postgres node in the four
claim-based workflows that mentions `locked_by` or `lock_summary_subject`, and binds its
parameters with `$execution.id = 4711`. Every lease the node writes or compares must be
the parameter that evaluates to `<workflow>:4711`. No workflow-name literal may remain.
Sweeps may match only their own workflow by prefix, and only expired leases. Each claim
must stamp the token.

Note that node names are **not** unique across workflow files — `Registrar fallo` exists
in three of them. Index by file *and* name; a name-only lookup silently resolves to
whichever file was read last, which is how an earlier version of the split test reported
four confident false failures.

Apart from the files named for a specific issue, these cover the provider abstraction only. Everything else about the workflows is still
verified by running them in a real n8n — see `../README.md`.

`make test` now runs every workflow regression, the extractor tests, TypeScript, a
production build, and `scripts/test-database.js --n8n`. The latter creates and removes
its own Postgres container, replays all migrations twice, exercises the exported SQL
and web data layer, and runs the real summary workflow in an isolated n8n container
with mocked providers. Node 22.18+ (TypeScript stripping), Docker, and installed web
npm dependencies are required. No live archive/n8n databases or credentials are used.


October review regressions (verified 2026-10-04): `review-recovery.test.js` covers the capped
WordPress rejection window followed by a valid PDF, cursor edge cases, accepted-model
parity, and archive attribution/session parsing through the exported workflow.
`scripts/test-review-recovery.js` extends the disposable database runner with fallback
summary restoration and association rebuilds, persisted cursor advancement, video
metadata and timestamp precedence, stale transcript saves, and recovery preview/apply
idempotency. Database execution remains pending Docker access; see the
[verification record](../../wiki/Review-Recovery-2026-10.md).
