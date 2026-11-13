Scope: the findings still open in open-issues.md as verified on 2026-10-23. Code work can be done in this checkout; rollout of workflow changes needs the desktop host and comes after `activate-ingestion-release`.

## 1. Decisions

- [ ] 1.1 Decide CW-21: keep the model string, or change it and re-summarize the archive. Record the decision and date in open-issues.md. (owner) (open-issues.md, CW-21)
- [ ] 1.2 Decide CW-27: build the weekly yt-dlp reconciliation or decline it. Record the decision. (owner) (open-issues.md, second remediation pass, CW-27)
- [ ] 1.3 Write design.md: the endpoint contracts, where chunking and SQL stay, the order in which code nodes are moved, and how a workflow behaves when the extractor is down. Verify: `openspec validate close-architecture-review --strict`. (CW-08, Fix; proposal open question 3)

## 2. Move domain logic (CW-08)

- [ ] 2.1 Capture fixtures for each code node from all four bodies, with the current node's output as the expected value. Verify: fixtures committed under `services/extractor/tests/fixtures/` with their source URLs. (CW-08 table; CW-09 Fix 3)
- [ ] 2.2 Implement `POST /classify` from `wf-extract` "Evaluar texto y título". Verify: table tests equal the node's output on the fixtures. (CW-08)
- [ ] 2.3 Implement `POST /parse-bills` from `wf-bills` "Derivar identidad y etapa": bill number, stage machine, Spanish dates, corporation and committee. Verify: table tests, including *ponencia para primer debate* against *primer debate* and the `P.A.`, `PL`, `AC`, `ORD` conventions. (CW-08)
- [ ] 2.4 Implement `POST /parse-feed` for the YouTube feed, the Senado Joomla listing and the WordPress media batch, with a real XML parser for the feed. Verify: table tests, including namespace and CDATA cases. (CW-08)
- [ ] 2.5 Replace each moved code node with an HTTP call, keeping node IDs, connections and credential references. Verify: `make test-workflows` passes, with a new test that fails if a moved parser remains as a string. (CW-08; config rules for workflows)
- [ ] 2.6 Tests ship in the extractor's `test` image stage. Verify: `make test` on a Docker host. (desktop host) (CW-09, second remediation pass)

## 3. Tests and wiki (CW-09, CW-23)

- [ ] 3.1 List the eight checks of the verification checklist in wiki/Quality-Attributes.md and map each to an existing test or to "missing". (CW-23)
- [ ] 3.2 Write the missing checks as executable tests where the repository can run them; mark the rest in the wiki as not implemented. Verify: each check names its test. (CW-09; CW-23 Fix)
- [ ] 3.3 Read every wiki page against the code and mark or correct statements that are not true of the repository, starting with the resilience table in Quality-Attributes.md. Verify: a short list of changed statements in the commit message. (CW-23)

## 4. Captions (CW-30)

- [ ] 4.1 Request one caption track, preferring the original track explicitly, and fall back to the other only if the first is absent. Verify: an extractor test with both tracks available shows one download. (CW-30; second remediation pass)

## 5. If decided

- [ ] 5.1 If 1.1 chooses a change: update `.env.example`, `n8n/README.md` and the inline fallbacks, and plan the re-summarization cost and rollout. Otherwise record CW-21 as declined. (CW-21)
- [ ] 5.2 If 1.2 chooses to build: add the weekly reconciliation with a test. Otherwise record CW-27's remaining half as declined. (CW-27)

## 6. Close

- [ ] 6.1 Roll out the changed extractor and workflows on the live deployment in dependency order. Verify: the pipeline produces new records afterwards. (desktop host) (wiki/Deployment-and-Operations.md)
- [ ] 6.2 Update the status line and each finding in open-issues.md so none is open or partial. Verify: the counts add up to 51. (open-issues.md, summary)
