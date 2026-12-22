---
name: brand-guidelines
description: Interpret existing brand guidelines (PDF, web page, Markdown, Figma/Notion export) or infer clear, scannable brand guidelines from a project's designs, and enforce them consistently across UI work.
---

# Brand Guidelines Harness

Use this skill whenever the user asks to interpret brand guidelines, generate brand guidelines
from an existing codebase, audit brand consistency, or design new components in a project's brand.

## Non-negotiable consistency rules

1. **Always distinguish sources.** Every rule MUST carry an explicit `source`:
   - `"document"` — directly stated in a provided brand guideline document (include `citation`).
   - `"inferred"` — derived from the project's actual tokens, CSS variables, or components (cite the file/token).
   - `"recommended"` — filled in from WCAG 2.2 AA or established UI best practice where the source is thin or silent. Never present a recommendation as a fact from the source document.
2. **State the intent ("Why").** Never emit a bare rule ("Use 8px radius"). Every rule must explain the reason behind it in one plain sentence so people and agents know how to apply it to edge cases.
3. **Include concrete Do and Don't examples.** Every rule must have both a `do` and a `dont` with a short label, plain description, and structured `preview` metadata (`button`, `swatch`, `type`, `radius`, `spacing`, `motion`, or `copy`) so the Diatomic Brand page renders live examples from the project's real tokens.
4. **Keep it one-page and skimmable.** Prefer 6–10 high-signal rules covering colour, typography, radius, spacing, motion, accessibility, and voice (plus logo/imagery when present) over long prose.
5. **Keep machine and human forms in sync.** Always save through `brand_write`, which writes both `diatomic/brand.json` and `diatomic/brand.md` atomically and updates the live Brand page.

## Workflow

### A. Interpreting an existing guideline document
1. Call `brand_study` with `file` (PDF, Markdown, HTML, text), `url`, or `text`.
2. Review the extracted colours, fonts, tokens, rules, citations, and `gaps`.
3. Refine rule titles, plain-language statements, `intent`, and `do`/`dont` examples so a reader can skim them faster than the source document.
4. Fill any `gaps` with clearly labeled `source: "recommended"` rules (e.g. WCAG 2.2 AA contrast 4.5:1 / 3:1, 24×24px targets, `prefers-reduced-motion`).
5. Save with `brand_write` (passing `theme` when the document defines a clear primary seed colour, font, radius, or spacing unit).

### B. Inferring guidelines from a project with no written guidelines
1. Call `brand_infer` (and `project_scan` / `project_context` if you need extra context on component variants or pages).
2. Review every inferred rule against the project's actual tokens and components, tightening descriptions and examples.
3. Keep gap-filling practices labeled `source: "recommended"`.
4. Save with `brand_write`.

### C. Enforcing guidelines when designing UI
1. Call `brand_get` before creating or modifying components or pages.
2. Apply the saved brand tokens (colour, font, radius, spacing, motion) and voice rules.
3. Run `component_check` on specs and inspect the live preview for accessibility errors or brand-guideline warnings; resolve them before finishing.
