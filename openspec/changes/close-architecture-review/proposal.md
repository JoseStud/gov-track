## Why

The architecture review of 2026-09-20 listed 51 findings. As verified on 2026-10-23, 46 are addressed, three are open (CW-08, CW-21, CW-23) and the remaining halves of CW-09, CW-27 and CW-30 are unfinished (open-issues.md, summary and "Still open"). This change closes the review, so open-issues.md can stop being the list of pending work.

## What Changes

- **CW-08**: move parsing and classification logic out of `jsCode` strings in the workflow exports into the extractor sidecar as tested Python, called by n8n over HTTP. n8n keeps scheduling, HTTP and SQL.
- **CW-09** (remaining half): table-test each moved parser against captured fixtures from the four bodies, and turn the wiki's verification checklist into executable tests.
- **CW-21**: put the summary-model decision to the owner with its cost; update the defaults and remove inline fallbacks only if the owner decides to.
- **CW-23**: make every wiki statement either true of the repository or marked as intended and not implemented.
- **CW-27** (remaining half): build the weekly yt-dlp reconciliation, or record the decision not to.
- **CW-30** (remaining half): download one caption track when YouTube serves both.

## Capabilities

### New Capabilities

- `review-closure`: where domain logic lives and how it is tested, how wiki claims relate to the code, and how the remaining review findings are settled.

### Modified Capabilities

None. `openspec/specs/` is empty.

## Impact

- `services/extractor/` (new endpoints and tests), `n8n/workflows/` (code nodes replaced by HTTP calls; node IDs, connections and credentials kept), `n8n/tests/`, `wiki/`, `.env.example`, `n8n/README.md`, open-issues.md.
- Workflow contract changes need a rollout on the live deployment, after `activate-ingestion-release`.
- Changing the summary model re-summarizes the whole archive, because the model string is part of the `summaries` uniqueness key (CW-21). It happens only by the owner's decision.

## Open questions

1. CW-21: keep the current model string, or change it and pay for re-summarization? (owner)
2. CW-27: is the weekly yt-dlp reconciliation still wanted now that discovery uses the uploads playlist with RSS fallback and bounded gap detection? (owner)
3. CW-08 names three endpoints (`/classify`, `/parse-bills`, `/parse-feed`). The chunking strategy and the SQL it also lists are not covered by them; design.md decides their place before work starts.
