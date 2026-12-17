---
"@diatomic-app/design": patch
---

Fix preview component overlap and side-menu focus behavior: collapse the left side menu when focusing a frame, re-fit live frames after async resize, save only the dragged frame instead of freezing all frames at placeholder sizes, resolve overlapping frame positions in `place()`, prevent `.frame-title` overlap at low zoom, and keep `.side` and `.stepper` responsive without scrolling `.canvas`.
