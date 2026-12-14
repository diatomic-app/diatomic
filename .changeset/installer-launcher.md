---
"@diatomic-app/cli": patch
---

`diatomic setup` points agents at the installer's `diatomic` command (`DIATOMIC_LAUNCHER`) instead of npx, so it works when Node.js came with the installer and isn't on the PATH.
