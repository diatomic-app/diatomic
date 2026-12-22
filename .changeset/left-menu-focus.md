---
"@diatomic-app/design": patch
"@diatomic-app/cli": patch
---

Clicking a component in the left list always brings it into view. Before, a frame that opened far off screen never loaded, one that loaded in time could be pushed away by a slower one, and two loading together could be measured too early.
