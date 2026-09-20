# ADR-005: defer Gaceta del Congreso integration

- **Status:** Deferred
- **Date:** 2026-09-20

## Context

Gaceta del Congreso is an authoritative source for plenary records, but its public interface is a stateful JSF/PrimeFaces application. Requests depend on sessions, view state, and form postbacks rather than stable feed URLs.

## Decision

Do not include Gaceta in the initial polling workflows. Use Cámara and Senado acta PDFs where available. Revisit Gaceta as a dedicated integration with its own state management, fixtures, rate policy, and failure monitoring.

## Consequences

### Positive

- The initial system avoids a high-maintenance scraper in its critical path.
- Stable WordPress and Joomla sources deliver value sooner.
- A future adapter can be designed around Gaceta's actual session semantics.

### Negative

- The archive is not yet complete for authoritative plenary actas.
- Some bill or session events may be delayed or absent.
- The web application must not imply full coverage.

## Revisit criteria

Reconsider when the existing sources are operationally stable and there is a clear requirement for authoritative Gaceta coverage. The implementation should include recorded HTML/form fixtures, resilient session renewal, source-specific throttling, and alerts for state-token changes.
