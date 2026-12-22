---
"@diatomic-app/design": minor
"@diatomic-app/agent": minor
"@diatomic-app/cli": minor
---

Diatomic's tools use fewer tokens. Results no longer carry their data twice, which also means Claude Code's model now reads the text instead of raw data. `component_render` and the pictures from `component_show` are smaller, tool definitions are shorter, `design_export` can save its files itself with `save: true`, and `project_scan` can search. Diatomic's own agent caches Claude on OpenRouter and reuses the cached prompt between conversations, and its token count no longer adds cached tokens twice.
