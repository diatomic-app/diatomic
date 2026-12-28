---
"@diatomic-app/cli": minor
"@diatomic-app/agent": minor
"@diatomic-app/design": minor
---

- `diatomic login` now fetches and lists all available models from the chosen provider right after entering credentials so you can pick from the list (with manual entry fallback).
- Added prototype flagging (`prototype_flag` MCP tool, `/api/prototypes`, and frame menu toggle) with a dedicated **Prototypes** section in the preview's left sidebar and `Prototype` frame badge.
- Added a **Recently modified** section at the top of the preview's left sidebar showing components recently updated by the agent or saved in the session.
- Added `outDir` to `design_export` so agents can build/export prototyped components directly into a project directory (e.g. `src/components`).
- Fixed a live-frame responsive oscillation glitch caused by `opacity: 0` fixed overlays (such as hidden floating pills) being treated as open modals.
