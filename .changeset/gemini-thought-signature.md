---
"@diatomic-app/agent": patch
---

Preserve and replay Gemini `extra_content.google.thought_signature` (and `thought_signature`) on tool calls in `OpenAICompatibleProvider` so multi-turn tool calling works with Gemini 2.5/3.x models.
