Scope: activating the release already committed on `codex/ingestion-reliability`. Every task except 5.2 needs the live deployment on the desktop host. Sources: wiki/Review-Recovery-2026-10.md ("Rollout", "Verification and limits") and open-issues.md ("October 23 integration and deployment state").

## 1. Before

Access check, 2026-11-19: `anxiarch` did not resolve from the Pi and SSH to the desktop's documented LAN address timed out. Task 1.1 requires a reachable desktop or a local session on it. The last recorded live evidence remains dated 2026-10-23.

- [ ] 1.1 Re-check the live state read-only: containers, migrations recorded, workflow copies and their active flags, document, video and summary counts. Record it with the date. (desktop host) (open-issues.md, October 23 state)
- [ ] 1.2 Decide which n8n instance runs the legislative workflows and whether the branch is merged first. (owner) (proposal, open questions 1 and 3)
- [ ] 1.3 Run `make test` with Docker and the pinned extractor image; this also settles the full extractor suite and the production build, both recorded as unverified. Verify: exit status 0, output kept. (desktop host) (Review-Recovery, Rollout step 1; Verification and limits)
- [ ] 1.4 Back up the archive with the existing operating procedure. Verify: the backup file exists and its size is recorded. (desktop host) (Rollout step 1)

## 2. Pause and migrate

- [ ] 2.1 Deactivate `wf-ingest-wp`, `wf-ingest-video`, `wf-extract`, `wf-summarize` and `wf-bills`, and wait for running executions to end. Verify: no running executions. (desktop host) (Rollout step 2)
- [ ] 2.2 Apply pending migrations with `make migrate`, including 017. Verify: `schema_migrations` lists 017, and a second run changes nothing. (desktop host) (Rollout step 3)
- [ ] 2.3 Import the four changed exports under their deployed workflow IDs, keeping attached credentials. Verify: IDs and credentials unchanged. (desktop host) (Rollout step 3)
- [ ] 2.4 Remove the duplicate inactive copy of each of the seven workflows. Verify: seven workflows, one per name. (desktop host) (open-issues.md, October 23 state)
- [ ] 2.5 Rebuild the extractor with `docker compose up -d --build extractor`. Verify: its health check passes. (desktop host) (Rollout step 4)

## 3. Recover

- [ ] 3.1 Run the recovery preview and review the record-level output. (desktop host) (Rollout step 5)
- [ ] 3.2 Apply the recovery, then preview again. Verify: `changed: 0` for stable eligible records; transcript and summary counts unchanged. (desktop host) (Rollout step 5)

## 4. Reactivate

- [ ] 4.1 Reactivate the affected schedules. (desktop host) (Rollout step 6)
- [ ] 4.2 After the schedules have run, verify that the WordPress cursor advanced beyond the previously excluded batches, that new documents and videos were created, and that summaries are being written. (desktop host) (Rollout step 6)
- [ ] 4.3 Confirm the historical reset procedure was not run. (Rollout, closing note)

## 5. Record

- [ ] 5.1 Record the activation in open-issues.md (date, counts before and after, the checks above) and update wiki/Deployment-and-Operations.md. (config rule: implementation and activation recorded separately)
- [ ] 5.2 Tell cartagena-local's `share-gov-track-backend` that gov-track is active, by updating the note in its OPEN_ISSUES.md "Shared backend (gov-track)". (cartagena-local/OPEN_ISSUES.md)
