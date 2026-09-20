# ADR-003: incremental cursors plus source and content deduplication

- **Status:** Accepted
- **Date:** 2026-09-20

## Context

The monitored sites contain thousands of historical PDFs and run on infrastructure that should not be repeatedly crawled. Sources may edit metadata, republish the same bytes, or expose overlapping documents.

## Decision

Track one durable cursor per body/source, upsert by stable source identity, and compute SHA-256 for content-level deduplication. Treat workflow execution as at least once and rely on database uniqueness for correctness.

## Consequences

### Positive

- Routine polls request only publications after the last successful cursor.
- Replayed workflows do not create duplicate documents.
- The same file published at multiple URLs is processed once.
- Idempotency is testable by running the chain twice.

### Negative

- Cursor advancement must occur only after successful page processing.
- Source timestamps that move backward require explicit backfill handling.
- A byte-level change creates a new content hash even if the visible document is semantically unchanged.

## Alternatives considered

- **Full crawl and diff:** rejected because of source load and increasing runtime.
- **URL-only identity:** rejected because files can be republished at different URLs.
- **Hash-only identity:** rejected because metadata updates and failed downloads still need a stable source record.
