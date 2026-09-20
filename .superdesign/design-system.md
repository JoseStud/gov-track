# Congreso Watch — design system

## Product and audience

Congreso Watch is a Spanish-language public-interest archive for journalists, researchers, civic organizations, legislative staff, and citizens following Colombia's legislative bodies. It turns fragmented PDFs and session videos into a traceable, searchable record. The interface must feel like a trustworthy editorial instrument: factual, calm, dense enough for expert users, and accessible to occasional visitors.

Core jobs:

- See what Colombia's tracked legislative bodies have done recently.
- Spot upcoming agendas before sessions happen.
- Understand a session quickly, while retaining links to original evidence.
- Follow a bill or local agreement through its procedural stages.
- Search across original document text, summaries, people, and bill numbers.

Primary routes: home activity dashboard, body archive, session detail, bill timeline, and full-text search.

## Visual direction

Use a technical-minimalist editorial system inspired by public records, architectural plans, and a well-kept newspaper index. The page is flat and structural, with generous whitespace around high-density information. Borders and typographic hierarchy do the organizational work; avoid ornamental cards, gradients, glass effects, and generic SaaS illustrations.

The experience should communicate: public, precise, current, verifiable.

## Color

- Paper: `#F4F3EE` — primary page background.
- White: `#FCFCF9` — table rows and selected surfaces.
- Forest: `#173F35` — primary brand, active states, primary actions.
- Ink: `#18211E` — body copy.
- Muted ink: `#5F6B66` — secondary copy and metadata.
- Hairline: `rgba(24, 33, 30, 0.18)` — borders and rules.
- Alert coral: `#D9654F` — delayed, failed, or urgent state only.
- Agenda gold: `#E3B341` — upcoming agendas and warning accents.
- Movement mint: `#8DC9A7` — bill movement and successful processing.

Never use gradients. Never rely on color alone to communicate state. Contrast must meet WCAG AA.

## Typography

- Display and section headings: `Space Grotesk`, fallback `Arial, sans-serif`; tight tracking, weights 600–700.
- Body and controls: `Inter`, fallback `Arial, sans-serif`; weights 400–600.
- Labels, dates, bill numbers, counts, status chips: `JetBrains Mono`, fallback `ui-monospace, monospace`; uppercase where short, 10–12px, tracking `0.07em`.

Desktop home title: 56–72px, line-height 0.96. Page titles: 40–52px. Section titles: 22–28px. Body: 15–17px with 1.55 line-height. Avoid tiny text below 12px except decorative counters that have accessible labels.

## Layout

- Maximum content width: 1440px, centered.
- Fixed or sticky masthead with a 1px bottom rule.
- Desktop grid: 12 columns, 24px gutters; tablet 8; mobile 4.
- Main pages use full-width horizontal bands separated by hairlines.
- Dense lists use aligned columns and strong row rhythm instead of floating cards.
- Default spacing scale: 4, 8, 12, 16, 24, 32, 48, 72, 96px.
- Border radius: 0px for structural surfaces; maximum 3px for form controls.
- No shadows.

## Masthead and navigation

The wordmark is text-only: `CONGRESO / WATCH` with a small Colombian three-stripe marker. Do not invent a seal or institutional logo. Navigation labels: `Actividad`, `Cuerpos`, `Proyectos`, `Buscar`. Include a prominent global search affordance and a small live-status indicator reading `Actualizado [relative time]`.

## Home page composition

1. Compact masthead.
2. Compact briefing header: eyebrow `ARCHIVO LEGISLATIVO ABIERTO`, the current week/date range, a concise “qué cambió” headline, and a one-line explanation. This is not a marketing hero and must not contain a large search field.
3. Above-the-fold briefing grid: the latest consequential decisions and bill movements as the dominant content, paired with the next dated agendas across all bodies. Users should encounter legislative activity before any discovery tool.
4. Activity ledger: chronological recent sessions/documents, filterable by body and content type. Each row shows date, body, type, title, two-line summary, entities/project tags, and original-source link.
5. Right-side or adjacent bill movement module at desktop: recently advanced projects with stage, last movement date, and compact timeline cue.
6. Body status strip: four bodies, latest successful ingest, new-document count, and link to body archive.
7. Footer explaining provenance and linking to methodology.

Use realistic Spanish sample content and Colombian institutional names from the supplied brief. Avoid fabricated claims presented as real facts; label interface examples as demonstration data if needed.

## Components

### Search field

Search is a secondary archive utility, never the homepage's main view. On the home page use a compact `Buscar en el archivo` action or short header field. A large, full-width field is reserved for the dedicated search page, where it has a visible label, white background, 1px border, search icon, shortcut hint, and a 2px Forest focus outline. Placeholder: `Buscar proyecto, persona, tema o texto del documento…`.

### Status badge

Inline-flex, 1px border, 4px vertical / 9px horizontal padding, no pill shape. Include a small square marker plus explicit text such as `PRÓXIMA`, `RESUMIDA`, `OCR`, or `FUENTE ORIGINAL`.

### Body marker

Use a two- or three-letter abbreviation plus full body name. Bodies share the system but are distinguished by a narrow left rule and abbreviation, not four unrelated brand colors.

### Activity row

Desktop grid columns: date, institution/type, title and summary, related projects/entities, source action. Entire title area links to detail. Hover changes surface to White and thickens the left edge to Forest. Mobile stacks with date and status first.

### Bill timeline

Vertical or horizontal procedural line with square nodes. Completed stages are Forest, current is Gold with explicit `ACTUAL`, future/unknown are outlined. Every event displays date and source-document link.

### Source link

Always explicit: `Abrir PDF original ↗` or `Ver video original ↗`. Never hide evidence behind an unlabeled icon.

## Interaction and motion

- Motion is functional and brief: 120–180ms ease-out for row hover, filters, and disclosure.
- Use a subtle 2px progress bar only while search or filters update.
- Respect `prefers-reduced-motion`.
- Keyboard focus must always be visible.
- Filters update the URL so views are shareable.

## Responsive behavior

- Under 900px, switch ledger tables to stacked records while keeping date and source visible.
- Upcoming agendas become a horizontally scrollable snap rail.
- Navigation condenses but search remains a first-class action.
- Under 600px, use 16px page gutters, 32px headings, and single-column modules.

## Content principles

- Spanish UI throughout.
- Prefer exact procedural language over vague labels.
- Show `Sin información publicada` instead of inventing missing values.
- Summaries never replace sources: every summary or bill event must retain provenance.
- Dates use Colombia locale: `22 sep 2026`; include year whenever ambiguity is possible.
- Label AI-generated summaries and OCR-derived text discreetly but clearly.

## Hard constraints

- Use only the fonts, colors, spacing, and component styles defined here.
- Do not add gradients, decorative illustrations, floating rounded cards, glassmorphism, or shadows.
- Do not mimic official seals or imply endorsement by any tracked body.
- The interface is an independent civic archive, not an official government website.
