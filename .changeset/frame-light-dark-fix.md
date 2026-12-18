---
"@diatomic-app/design": patch
"@diatomic-app/agent": patch
"@diatomic-app/cli": patch
---

Move the Light / Dark and Desktop / Tablet / Mobile preview toggles into the right-hand audit panel as per-frame controls for both pages and components (defaulting each frame's theme to the top-bar interface theme unless overridden), and fix frame Light / Dark theme switching across class-based (`.dark`/`.light`), attribute-based (`data-theme`, `data-mode`, `data-color-scheme`, `data-bs-theme`, `data-mantine-color-scheme`), and `color-scheme` themes.
