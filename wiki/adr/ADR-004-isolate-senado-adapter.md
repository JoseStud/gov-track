# ADR-004: isolate the Senado HTML adapter

- **Status:** Accepted
- **Date:** 2026-09-20

## Context

Three monitored sites expose compatible WordPress media APIs. Senado exposes a predictable but markup-dependent Joomla list. Combining them would put the stable feed and brittle selector paths in one workflow.

## Decision

Use one shared parameterized workflow for the three WordPress bodies and a separate workflow for Senado. Treat an unexpected zero-result Senado run as an error signal.

## Consequences

### Positive

- A Senado markup change cannot stop WordPress ingest.
- WordPress pagination, rate limits, and cursor behavior remain shared.
- Senado-specific selectors can change without branching the common workflow.
- Zero-result monitoring avoids silent data loss.

### Negative

- Some downstream upsert logic appears in both ingest paths.
- Operators must monitor and activate an additional workflow.

## Alternatives considered

- **One universal scraper:** rejected because source contracts and failure modes are materially different.
- **One workflow per body:** rejected for WordPress because it would duplicate identical logic three times.
