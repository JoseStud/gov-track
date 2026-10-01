# Web application

The web application is a Next.js App Router project in [`web`](../web). It reads Postgres directly and exposes no separate public API layer.

## Read architecture

```mermaid
flowchart LR
    Browser --> Next[Next.js server]
    Next --> Queries[web/lib/db.ts]
    Queries --> PG[(PostgreSQL)]
    PG --> Queries
    Queries --> Pages[Server-rendered routes]
    Pages --> Browser
```

All database access is centralized in `web/lib/db.ts`. Page components receive shaped read models rather than issuing SQL inline.

## Route model

| Route | Read model | Rendering role |
|---|---|---|
| `/` | latest documents/videos, agendas, bill movements, source health | activity-first briefing |
| `/cuerpo/[slug]` | body metadata and recent documents/videos | per-body archive |
| `/sesion/[id]` | session and separate current-hash summaries for canonical agenda, acta, and linked videos | evidence-centered session detail |
| `/proyecto/[id]` | bill by UUID and ordered events | procedural timeline |
| `/video/[id]` | video and its existing current-transcript summary | recording detail |
| `/buscar` | Spanish full-text document/video search | explicit archive investigation |
| `/metodologia` | static content | transparency and limitations |

Data-backed pages use incremental static regeneration (60–300 seconds); search is dynamic. Invalid or absent UUIDs return 404. Database failures in detail queries reach the error boundary.

## Information architecture

The homepage leads with recent legislative activity and upcoming agendas. Search is deliberately secondary and moves to its own route. This separates two user jobs:

- monitoring what changed now;
- investigating the historical archive.

Every summary view keeps evidence links visible. The web layer never presents derived text as a replacement for official material.

## Database failure behavior

The homepage catches database availability failures and renders an operational banner with empty states instead of crashing the entire shell. Detail routes return not-found only when the requested record is invalid or absent; database failures propagate to the error boundary.

This is graceful degradation, not an offline cache. The application does not retain a second copy of Postgres data.

## Security boundary

The web service has no write UI and accepts only search/path inputs. Queries must remain parameterized in `web/lib/db.ts`. In production, use a dedicated read-only database role, terminate TLS at the ingress, and keep Postgres off the public network.

## Scaling

The Next.js container is stateless and horizontally scalable. Database connection count is the primary shared constraint. If traffic grows, introduce a pooler and cache only read models whose staleness rules are explicit; do not cache source-health or upcoming-agenda data indefinitely.

## Why no API layer

The current product has one trusted web consumer and simple read queries. A separate internal API would add deployment and schema-mapping work without a second client. Introduce one when an external client, independent authorization boundary, or stable public contract actually exists. See [ADR-002](adr/ADR-002-postgres-system-of-record.md).
