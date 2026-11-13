## ADDED Requirements

### Requirement: Verified and backed up before rollout
A release SHALL be rolled out only after `make test` passes on a host with Docker and the pinned extractor image, and after the archive is backed up with the existing operating procedure.

#### Scenario: The full suite has not passed
- **WHEN** `make test` has not completed successfully on the rollout host
- **THEN** no migration SHALL be applied and no workflow SHALL be imported

### Requirement: Workflows paused before a migration they depend on
Affected workflows SHALL be deactivated and their running executions drained before a migration that changes anything they call is applied.

#### Scenario: Migration 017 is applied
- **WHEN** `make migrate` applies migration 017
- **THEN** `wf-ingest-wp`, `wf-ingest-video`, `wf-extract`, `wf-summarize` and `wf-bills` SHALL be inactive with no running executions

### Requirement: One deployed copy of each workflow
Each workflow SHALL exist once on the n8n instance, imported under its deployed ID with its attached credentials kept.

#### Scenario: A changed workflow is imported
- **WHEN** a changed workflow export is imported
- **THEN** it SHALL replace the workflow with the same ID
- **AND** no second copy with the same name SHALL remain

### Requirement: Offline recovery is previewed and idempotent
The video metadata recovery SHALL be previewed before it is applied, and a second preview after applying SHALL report no further changes for stable eligible records.

#### Scenario: Recovery is applied
- **WHEN** the recovery has been applied and the preview is run again
- **THEN** it SHALL report `changed: 0` for stable eligible records
- **AND** transcript and summary counts SHALL be unchanged by the recovery

### Requirement: Activation is evidenced by new records
A release SHALL be recorded as active only when the pipeline produces new records after reactivation.

#### Scenario: Schedules are reactivated
- **WHEN** the affected schedules have run after reactivation
- **THEN** the WordPress cursor SHALL have advanced beyond the previously excluded batches
- **AND** new summaries SHALL exist
- **AND** open-issues.md SHALL record the activation date and these checks, apart from the implementation record

### Requirement: No historical reset
The rollout SHALL NOT run the historical reset procedure.

#### Scenario: A rollout step fails
- **WHEN** a rollout step fails
- **THEN** the operator SHALL stop and record the failure
- **AND** SHALL NOT run `scripts/reset-preproduction.sql`
