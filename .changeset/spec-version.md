---
"@diatomic-app/design": minor
---

Component specs carry a `specVersion` (now 1). Specs saved without one read as version 1, and a spec from a newer Diatomic is refused with a message to update instead of being misread.
