# Workflow tests

Plain `node`, no dependencies, no n8n required. Run from anywhere:

    node n8n/tests/provider-request.test.js
    node n8n/tests/provider-response.test.js
    node n8n/tests/provider-split.test.js
    node n8n/tests/summary-model-identity.test.js
    node n8n/tests/ingest-schedules.test.js
    node n8n/tests/video-ingest.test.js

Both read the workflow JSON in `../workflows` directly, so they test what actually ships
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
`Configurar feeds` and `Interpretar entradas RSS` — against real titles copied from Canal
Congreso's `/streams` tab and RSS feed and from the Cámara and Concejo channels. It covers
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
Finally it covers CW-44 for this workflow: `¿Video reclamado?` passes a claimed row and
stops the `{"success": true}` placeholder a zero-row claim emits, it is the only way into
`Obtener transcripción`, and every node is reachable from the trigger.

Note that node names are **not** unique across workflow files — `Registrar fallo` exists
in three of them. Index by file *and* name; a name-only lookup silently resolves to
whichever file was read last, which is how an earlier version of the split test reported
four confident false failures.

These cover the provider abstraction only. Everything else about the workflows is still
verified by running them in a real n8n — see `../README.md`.
