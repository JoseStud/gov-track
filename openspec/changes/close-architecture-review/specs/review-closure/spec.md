## ADDED Requirements

### Requirement: Domain logic lives in tested code
Document classification, bill identity and stage derivation, date parsing, corporation and committee extraction, and feed and listing parsing SHALL be implemented in the extractor sidecar as importable code with tests. Workflow code nodes SHALL NOT contain that logic.

#### Scenario: A bill title is parsed
- **WHEN** `wf-bills` needs a bill's identity and stage
- **THEN** it SHALL obtain them from the extractor over HTTP
- **AND** the parser SHALL have table tests using captured fixtures from each of the four bodies

#### Scenario: A workflow export is inspected
- **WHEN** the workflow regression tests run
- **THEN** a test SHALL fail if a moved parser is still present as a code-node string

### Requirement: Behaviour unchanged by the move
Moving logic into the extractor SHALL NOT change the pipeline's results for existing inputs.

#### Scenario: Old and new parsers are compared
- **WHEN** the moved parser runs on the captured fixtures
- **THEN** its output SHALL equal the output of the code node it replaces

### Requirement: The wiki describes the repository
Every statement in `wiki/` about system behaviour SHALL be true of the current repository or be marked as intended and not implemented.

#### Scenario: The verification checklist is read
- **WHEN** a reader opens the verification checklist in wiki/Quality-Attributes.md
- **THEN** each check SHALL name the executable test that performs it, or be marked as not implemented

### Requirement: The summary model changes only by owner decision
The summary model identifier SHALL change only after the owner has decided to, with the re-summarization cost stated.

#### Scenario: The model variable is missing
- **WHEN** the owner has chosen to remove inline fallbacks and the model variable is unset
- **THEN** the workflow SHALL fail with a clear error
- **AND** SHALL NOT select a model silently

### Requirement: One caption track per video
The extractor SHALL download a single caption track per video, chosen explicitly.

#### Scenario: YouTube serves both the original and a processed track
- **WHEN** captions are requested for a video that has `es-orig` and `es`
- **THEN** only the preferred track SHALL be downloaded
- **AND** the preference SHALL NOT depend on file-name sort order

### Requirement: Every review finding has a recorded outcome
Each finding CW-01 to CW-51 SHALL be recorded in open-issues.md as addressed, or as declined with the owner's reason and date.

#### Scenario: The review is closed
- **WHEN** this change is complete
- **THEN** open-issues.md SHALL show no finding as open or partially addressed
