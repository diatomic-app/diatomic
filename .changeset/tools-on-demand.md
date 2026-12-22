---
"@diatomic-app/design": minor
"@diatomic-app/agent": minor
"@diatomic-app/cli": minor
---

Diatomic uses fewer tokens again. Its own agent starts with the tools most work needs and loads the rest on demand, stops repeating calls that keep failing, and doesn't send the same result twice. The new `source_change` tool sets a CSS variable or replaces text across the project in one call. `project_scan`, `project_context` and `brand_get` return only what's asked for, and `brand_infer` and `brand_study` can save their guidelines themselves with `save: true`.
