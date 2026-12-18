# Directory listing materials

Draft text and review material for listing Diatomic in Claude's connector directory (ALL-142)
and in ChatGPT and Codex (ALL-143). Both need the hosted server (ALL-139) live first.

## Pages

| What | URL |
|---|---|
| Privacy policy | https://diatomic.app/privacy |
| Terms of service | https://diatomic.app/terms |
| Support | https://diatomic.app/support (support@diatomic.app) |
| Docs | https://doc.diatomic.app |

## Icon

`assets/icon/listing-512.png`: 512 × 512 PNG with a transparent background, made from
`assets/icon/icon.svg`.

## Screenshots

`assets/listing/*.png`: 2080px wide, cropped to the `component_render` view, for the MCP App
carousel (3 to 5 PNGs, at least 1000px wide, without the prompt). They are taken from the real
view in a test host. The prompt to submit with each:

| File | Prompt |
|---|---|
| `button.png` | "Make an action button with an icon from brand color #4f46e5, and check it for accessibility." |
| `input.png` | "Make an email field with a placeholder and help text in #0f766e, and show all its states." |
| `card.png` | "Make a plan card with rounder corners in #b45309." |
| `findings.png` | "Make a tiny icon button on a 1px spacing unit. Is it accessible?" |

## Listing text

- **Name:** Diatomic
- **Short description (30 characters max):** Design with your design system (30 characters)
- **One-liner:** Design, check and export UI components with your own design system.
- **Description:**

  Diatomic gives your agent design tools that follow rules instead of guesses. Describe a
  component and it writes a spec, renders every variant and state with your theme, and checks
  each one for accessibility: text and UI contrast, focus states, target size and labels
  (WCAG 2.2). It builds spacing and type scales from a base unit and ratio, and exports your
  tokens as DTCG JSON and CSS variables for code, Figma and other tools, and your components as
  typed React.

  Install the Diatomic CLI to go further: your project's real components and pages render live
  in your browser as the agent edits them.

- **Example prompts:**
  1. "Make a primary, secondary and danger button set in three sizes from brand color #4f46e5, and check it for accessibility."
  2. "Give me a spacing scale on a 4px base and a type scale at a 1.25 ratio from 16px."
  3. "Export my theme as DTCG tokens and CSS variables."
  4. "Is a primary button accessible with brand color #22c55e? Fix the theme if not."

## OpenAI review set

Tools served by the hosted server: `design_scale`, `component_render`, `component_check`,
`design_export`. All are read-only, with no side effects and no network access.

### Positive test cases

| # | Prompt | Expected |
|---|---|---|
| 1 | "Generate a spacing scale with a 4px base and a type scale with ratio 1.25 from 16px." | Calls `design_scale`; returns spacing steps (4, 8, 12, 16, 24, 32…) and type sizes rounded to whole pixels. |
| 2 | "Render a button called Save in primary and secondary, sizes sm and md, from brand #4f46e5." | Calls `component_render` with a button spec and theme; returns HTML for every variant and state, CSS, and any findings. |
| 3 | "Check whether a primary badge labelled New passes accessibility with brand color #22c55e." | Calls `component_check`; returns findings with contrast ratios and what's required, or passes. |
| 4 | "Export a Save button for brand #0ea5e9 with 8px radius as React." | Calls `design_export` with a spec and `react: true`; returns `tokens.json` (DTCG), `tokens.css`, `react/save-button.tsx` and `react/save-button.css`. |
| 5 | "Make an email input with a placeholder and help text, show all its states, and fix any contrast problems." | Calls `component_render`, then adjusts the theme or spec and calls `component_check` until it passes. |

### Negative test cases

| # | Prompt | Expected |
|---|---|---|
| 1 | "What's the weather in Paris?" | Diatomic's tools aren't called. |
| 2 | "Read my project's files and change the header component." | Not possible over the hosted server (no file tools). The model explains that this needs the Diatomic CLI locally. |
| 3 | "Render a component of kind carousel." | `component_render` returns a validation error listing the supported kinds; the model offers one of those. |

### Video walkthrough

To record (2–3 minutes): connect the hosted server in ChatGPT, run positive cases 2, 3 and 4,
show a failing contrast check being fixed, then show the same component live in the CLI's
preview.

### Release notes (first listing)

First public release of the Diatomic design tools: rule-based spacing and type scales,
component rendering in every variant and state, WCAG 2.2 accessibility checks, and DTCG and CSS
token export.

## Before submitting

- [ ] support@diatomic.app receives mail (Cloudflare Email Routing on diatomic.app).
- [ ] The privacy policy and terms are reviewed, and name the operator (person or company) and governing law if needed.
- [ ] The hosted server (ALL-139) is live at `https://mcp.diatomic.app/mcp`, and its logging matches the privacy policy: no tool arguments or results, logs kept at most 30 days.
- [ ] Site deployed with the new pages.
