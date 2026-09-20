# ADR-002: Postgres as system of record with direct web reads

- **Status:** Accepted
- **Date:** 2026-09-20

## Context

The pipeline needs durable cursors, work leases, deduplication, relational bill timelines, structured JSON summaries, and full-text search. The initial product has one trusted web consumer and no public write use case.

## Decision

Use PostgreSQL as the durable system of record and queue-like coordination layer. The Next.js server reads Postgres directly through a centralized query module. Do not add an internal API service until there is a second client or distinct authorization contract.

## Consequences

### Positive

- Unique constraints enforce idempotency close to the data.
- Spanish full-text search uses native generated vectors and GIN indexing.
- Sessions, bills, events, and sources retain relational integrity.
- The deployment remains three application containers plus external n8n.

### Negative

- Web releases are coupled to database schema compatibility.
- The application must manage database connection counts.
- A future public API will require a new contract rather than reusing an existing service boundary.

## Alternatives considered

- **Search engine as primary store:** rejected; relational identity, workflow state, and provenance matter more than search specialization.
- **Separate REST/GraphQL service:** deferred until multiple clients or independent authorization justify it.
- **n8n execution data as storage:** rejected because workflow history is not a stable domain model.
