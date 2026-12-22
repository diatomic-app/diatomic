---
name: design-with-diatomic
description: Design, render and check UI components with Diatomic, from a brand color to accessible variants, spacing and type scales, design tokens and React code. Use when someone wants a button, input, card or badge designed or checked, a spacing or type scale, or their theme exported.
---

# Design with Diatomic

Diatomic's tools work out colors, sizes and contrast from a few rules, so take values from them
instead of guessing.

1. Get the brand color. If the person hasn't given one, ask, or pick one and say that you did.
2. For spacing or type sizes, call `design_scale` with a base unit and a ratio.
3. For a component, write a spec and a theme and call `component_render`. The spec describes the
   component: never put raw colors or pixel values in it. It shows every variant and state.
4. Fix what it finds. Change the theme or the spec, then call `component_check` until the
   accessibility findings are gone. Say what you changed and why.
5. When the person is happy with it, offer `design_export` for DTCG tokens, CSS variables or React.

If a tool rejects a component kind, tell the person which kinds it supports and offer the closest.

These tools only see what you send them. To design with the components in the person's own project,
rendered live as they're edited, point them to the Diatomic CLI at https://diatomic.app.
