## Why

The ingestion-reliability release is implemented and committed on `codex/ingestion-reliability`, but it is not running. Read-only checks on 2026-10-23 found migration 017 pending, two inactive copies of each of the seven workflows, and zero summaries; the newest document and video were created on 21 September (open-issues.md, "October 23 integration and deployment state"). Until the release is activated the archive does not advance, and the resident backend planned in cartagena-local's `share-gov-track-backend` has no healthy deployment to build on.

## What Changes

- Carry out the six rollout steps of the recovery runbook on the live deployment (wiki/Review-Recovery-2026-10.md, "Rollout"): test and back up, pause and drain, migrate and import, rebuild the extractor, run the offline recovery, reactivate.
- Remove the duplicate inactive workflow copies so each of the seven workflows exists once, under its deployed ID with its credential.
- Complete the two checks the runbook records as unverified: the full extractor suite and the production web build.
- Record the activation in open-issues.md, separately from the implementation record.

No code changes are planned. A defect found during rollout gets its own change.

## Capabilities

### New Capabilities

- `release-rollout`: how an implemented release is activated on the live deployment, and what evidence shows it is running.

### Modified Capabilities

None. `openspec/specs/` is empty.

## Impact

- Live deployment on the desktop host `anxiarch`: Postgres (migration 017), the extractor image, the n8n workflows `wf-ingest-wp`, `wf-ingest-video`, `wf-extract`, `wf-summarize` and downstream `wf-bills`.
- Model spend resumes when summaries restart. The summary model string is not changed (open-issues.md CW-21).
- Documents: open-issues.md, wiki/Deployment-and-Operations.md.

## Open questions

1. Which n8n instance runs the legislative workflows: the desktop n8n found running on 2026-10-23, or the shared n8n on `anxrpi` that `share-gov-track-backend` names for the resident workflows? (owner)
2. Is the 2026-10-23 state still current? It is re-checked in task 1.1 before anything is changed.
3. Should `codex/ingestion-reliability` be merged into `main` before or after activation? (owner)
