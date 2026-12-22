---
name: design
description: Prototype, check and tweak UI components and pages with Diatomic's live preview. Use when designing or changing components, pages, theming, brand guidelines, spacing, radius, shadows or motion in this project.
---

# Designing with Diatomic

Diatomic renders this project's real components and pages from source in a live preview, so you
and the person can see every change as you make it.

If Diatomic's tools aren't available, say that this plugin needs Claude Code, or a Cowork session
running on the person's computer, with Node.js 22 or newer, and stop there.

If the project has no `diatomic/` folder, call `project_import` once before anything else. It
creates the folder from the project's own tokens and starts the live preview. Don't call it when
the folder exists: it would replace the saved theme. Give the person the preview's address from the
tool result, because it doesn't open by itself.

1. Call `project_context` and `brand_get` first. Read the pages closest to what you're building,
   the docs that set rules, and any saved brand guidelines (`diatomic/brand.md`), and reuse the
   project's components and tokens.
2. Edit the component's source file. Its frame in the preview opens and updates by itself.
   To show it in the chat, call `component_show` with its name or file, and again after a
   change. For one that needs composing (a dialog, select or tabs), pass `usage`.
3. If a frame says a component needs a provider (theme, router, data client), write
   `diatomic/preview.tsx`: a default-export component that wraps `children` in the providers the
   app's entry sets up, with an in-memory router and sample data instead of network calls.
   Leave out providers that add layout (a sidebar shell): they change how every frame looks.
   With TanStack Router, render `RouterProvider` with `createMemoryHistory()` and a root route
   whose component returns the frame's children.
4. For pages and components that show app data, call `component_data` with the file. It finds
   the props, route params and data the code reads and how the app renders it, and drafts an
   example. Fill the draft with real values from the app's data files, then save it with
   `component_examples_save`. Don't guess props.
5. Take spacing and type sizes from `design_scale` instead of inventing pixel values.
6. Check `comments_list` for feedback left on the canvas, and answer with `comment_reply`.
7. Fix the accessibility problems and brand-guideline warnings the preview and `component_check` report.
