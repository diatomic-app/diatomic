---
"@diatomic-app/design": minor
"@diatomic-app/cli": minor
---

Components in the preview get the space they have in the app. Each one runs in a browser-sized window and the frame shows the part it takes up, so it uses the desktop layout, heights in `vh` no longer cut cards off, and menus open without moving their button. Boxes sized as a share of their parent are no longer narrower than their content, and a component made of several cards has a gap between them. Pinching or Ctrl/Cmd+scrolling over a frame zooms the canvas instead of the whole browser page, and so do Ctrl/Cmd and `+` or `-`.
