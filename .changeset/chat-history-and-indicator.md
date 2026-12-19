---
"@diatomic-app/cli": minor
"@diatomic-app/design": minor
"@diatomic-app/agent": patch
---

Add persistent chat history and working indicators across both the terminal chat and live preview right panel, relax `looksLikeApiKey()` from brittle provider prefix regexes to header-injection/length validation, and unwrap JSON-array HTTP error bodies (such as Gemini's error format).
