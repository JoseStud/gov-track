# Workflow tests

Plain `node`, no dependencies, no n8n required. Run from anywhere:

    node n8n/tests/provider-request.test.js
    node n8n/tests/provider-response.test.js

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

These cover the provider abstraction only. Everything else about the workflows is still
verified by running them in a real n8n — see `../README.md`.
