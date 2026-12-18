---
"@diatomic-app/design": patch
"@diatomic-app/agent": patch
"@diatomic-app/cli": patch
---

Fix the preview header Light / Dark toggle so component and page frames switch themes in both directions across class-based (`.dark`/`.light`), attribute-based (`data-theme`, `data-mode`, `data-color-scheme`, `data-bs-theme`, `data-mantine-color-scheme`), and `color-scheme` themes, re-asserting against app theme scripts and syncing on iframe load.
