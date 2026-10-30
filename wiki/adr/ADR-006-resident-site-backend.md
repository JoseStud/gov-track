# ADR-006: serve the Cartagena resident site from this deployment

- **Status:** Proposed
- **Date:** 2026-10-30

## Context

The owner's second civic project, a static Spanish guide for Cartagena residents (repository `~/projects/cartagena-local`, working name "Cartagena Local", split from Cartagena.life on 2026-10-30), needs a server for three things: scheduled collection of official data (first, Afinia's weekly archives of scheduled power cuts), versioned snapshots its static builds can pin, and anonymous resident reports of power cuts. It also needs this archive's record of the Concejo Distrital de Cartagena, for its page following the new POT through the Concejo.

This deployment already runs what those need: Postgres as system of record, n8n with polite, idempotent, monitored ingest, and a pattern for narrow authenticated services (the extractor). [Web application](../Web-Application.md) says to "introduce [an API] when an external client, independent authorization boundary, or stable public contract actually exists". The resident site is that external client, and its reports are the first write path from the public.

The resident site's plan is its OpenSpec change `share-gov-track-backend`.

## Decision

Run the resident site's backend here, isolated from the legislative pipeline:

1. **Schema.** An ordered migration adds schema `resident` (source registry, runs, immutable snapshots, accepted-version manifest, reports, daily report counts) and two roles: `resident_ingest` (n8n; read/write `resident` only) and `resident_api` (read snapshots, manifest and the Concejo export views; insert and read reports). `congreso_web` gets no access to `resident`; resident roles get no write access elsewhere.
2. **Workflows.** Resident sources run as n8n workflows named `res-*` with their own credential, on the same n8n this archive uses: the shared instance on `anxrpi`, which also runs Home Assistant's El Recreo outage pipeline and Daily Hub webhooks. They do not change any `wf-*` workflow or any other workflow on the instance.
3. **Service.** A new Compose service, `resident-api` (FastAPI), reachable only from the GoodOldMeServer Traefik over Tailscale, serves under the resident site's domain at `/api/` (the static site itself is hosted on OCI behind that Traefik): the manifest, immutable snapshots, report submission and per-barrio summary, the curated POT export, and health. It is the only public write path, and it accepts writes to resident reports only. It does not call or expose the extractor.
4. **Concejo export.** Read-only views export only Concejo records the resident site's maintainers link to the POT explicitly (bill number, session ids): stage, date, official document and this archive's page. Model-written summaries are not exported as fact.
5. **Web app unchanged.** This archive's Next.js app stays read-only on `congreso_web`.

## Consequences

### Positive

- One Postgres, one n8n and one ingress to operate for both projects.
- The resident site reuses tested ingest patterns: cursors, hashes, run records, failure alerts.
- The POT page can cite the Concejo record this archive already keeps.

### Negative

- An outage of this host stops resident ingestion and reports (the resident site keeps serving its last static build).
- The deployment gains a public write endpoint, with rate limiting, minimal fields and a keyed, rotating client hash, and must be monitored like the web app.
- Backups now hold resident reports; their 30-day retention must survive restores.
- The resident API's public route goes through GoodOldMeServer's Traefik over Tailscale, so this deployment's host must join the tailnet; where it runs is not decided yet.
- The shared n8n on `anxrpi` runs 2.35.4, older than the 2.38.7 these workflows were verified on; test on it or upgrade without breaking Home Assistant's workflows.

## Alternatives considered

- **A separate backend for the resident site.** Clean separation, but a second Postgres, scheduler and ingress to run for one maintainer.
- **Write endpoints in the Next.js app.** Rejected: it would end the web app's read-only boundary and mix the two products' authorization.
- **n8n webhooks for reports.** Rejected: it would expose n8n to the public.
- **Merging the two sites.** Rejected by the owner; the resident site stays static and separate.

## Revisit criteria

Revisit if resident traffic or report abuse threatens the legislative pipeline's capacity, or if the resident site needs authentication; split the resident API and schema onto their own deployment then.
