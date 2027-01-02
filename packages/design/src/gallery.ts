/**
 * The preview page, laid out like a design tool: a sidebar (Library, Components, Comments,
 * Layout) and a pannable, zoomable canvas with one frame per component. Each frame shows every
 * variant and state, with accessibility findings and comments pinned where they belong.
 */

import type { Finding } from "./a11y.js";
import { BRAND_PAGE_CSS, renderBrandPage } from "./brand-page.js";
import { CANVAS_SCRIPT } from "./canvas-client.js";
import { exportComponentCss } from "./export.js";
import type { LiveBuild, LiveComponent } from "./live/build.js";
import type { AgentStatus } from "./preview.js";
import { escapeHtml, instancesOf, renderInstance } from "./render.js";
import { KIND_RULES, type NormalizedSpec } from "./spec.js";
import { EASINGS } from "./theme.js";
import {
  type Comment,
  type LoadedComponent,
  matchPrototype,
  type PrototypeEntry,
  type Workspace,
} from "./workspace.js";

/** Switches page frames between window sizes; the sizes are frame-core's DEVICES. */

const STATE_LABEL: Record<string, string> = {
  default: "Default",
  hover: "Hover",
  focus: "Focus",
  active: "Pressed",
  disabled: "Disabled",
  error: "Error",
};

const errorsOf = (comp: LoadedComponent) =>
  comp.findings.filter((f) => f.severity === "error").length;

function slugOf(comp: LoadedComponent): string {
  return comp.spec?.slug ?? comp.file.replace(/\.json$/, "").replace(/[^a-z0-9-]/gi, "-");
}

function frame(
  comp: LoadedComponent,
  ws: Workspace,
  comments: Comment[],
  prototype?: PrototypeEntry,
): string {
  const slug = slugOf(comp);
  const open = comments.filter((c) => !c.resolved);
  const commentPins = open
    .map(
      (c, i) =>
        `<button class="cpin" data-comment="${escapeHtml(c.id)}" style="left:${c.x}px;top:${c.y}px" title="${escapeHtml(c.text)}" aria-label="Comment ${i + 1}: ${escapeHtml(c.text)}">${i + 1}</button>`,
    )
    .join("");
  if (!comp.spec) {
    return `<div class="frame broken" data-slug="${escapeHtml(slug)}" data-name="${escapeHtml(comp.file)}" data-kind="invalid"><div class="frame-title"><span class="fname">${escapeHtml(comp.file)}</span></div><div class="frame-body"><p class="err">${escapeHtml(comp.error ?? "")}</p>${commentPins}</div></div>`;
  }
  const spec = comp.spec;
  const t = ws.tokens;
  const byInstance = new Map<string, Finding[]>();
  for (const f of comp.findings)
    byInstance.set(f.instance, [...(byInstance.get(f.instance) ?? []), f]);
  const pinIndex = new Map<Finding, number>();
  comp.findings.forEach((f, i) => {
    pinIndex.set(f, i + 1);
  });
  const instances = instancesOf(spec, t);
  const expanded = ws.layout.expanded.includes(slug);
  const pinsFor = (fs: Finding[]) =>
    fs
      .map(
        (f) =>
          `<span class="pin ${f.severity}" title="${escapeHtml(`${f.instance}: ${f.message}`)}">${pinIndex.get(f)}</span>`,
      )
      .join("");
  let table: string;
  if (expanded) {
    // Every state, forced, side by side: for refining a component.
    const rows = spec.variants.intent
      .flatMap((intent) => spec.variants.size.map((size) => ({ intent, size })))
      .map(({ intent, size }) => {
        const cells = spec.states
          .map((state) => {
            const inst = instances.find(
              (i) => i.intent === intent && i.size === size && i.state === state,
            );
            if (!inst) return "<td></td>";
            const fs = byInstance.get(inst.id) ?? [];
            return `<td class="${fs.some((f) => f.severity === "error") ? "bad" : ""}"><div class="cell" data-instance="${inst.id}">${renderInstance(spec, inst, t)}${pinsFor(fs)}</div></td>`;
          })
          .join("");
        const rowLabel = [
          spec.variants.intent.length > 1 ? intent : "",
          spec.variants.size.length > 1 ? size : "",
        ]
          .filter(Boolean)
          .join(" · ");
        return `<tr><th scope="row">${escapeHtml(rowLabel || spec.kind)}</th>${cells}</tr>`;
      })
      .join("");
    const head = spec.states.map((st) => `<th scope="col">${STATE_LABEL[st] ?? st}</th>`).join("");
    table = `<table><thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table>`;
  } else {
    // Live components, one per variant: hover, focus and click them for real. Pins gather the
    // findings from every state of that variant.
    const sizes = spec.variants.size;
    const rows = spec.variants.intent
      .map((intent) => {
        const cells = sizes
          .map((size) => {
            const inst = instances.find(
              (i) => i.intent === intent && i.size === size && i.state === "default",
            );
            if (!inst) return "<td></td>";
            const fs = comp.findings.filter((f) => f.instance.startsWith(`${intent}/${size}/`));
            return `<td class="live${fs.some((f) => f.severity === "error") ? " bad" : ""}"><div class="cell" data-instance="${inst.id}">${renderInstance(spec, inst, t, { live: true })}${pinsFor(fs)}</div></td>`;
          })
          .join("");
        const label = spec.variants.intent.length > 1 ? intent : spec.kind;
        return `<tr><th scope="row">${escapeHtml(label)}</th>${cells}</tr>`;
      })
      .join("");
    const head =
      sizes.length > 1
        ? `<thead><tr><th></th>${sizes.map((z) => `<th scope="col">${z}</th>`).join("")}</tr></thead>`
        : "";
    table = `<table class="live">${head}<tbody>${rows}</tbody></table>`;
  }
  const list = comp.findings.length
    ? `<ol class="findings">${comp.findings
        .map(
          (f) =>
            `<li class="${f.severity}"><code>${escapeHtml(f.instance)}</code> ${escapeHtml(f.message)}</li>`,
        )
        .join("")}</ol>`
    : '<p class="ok">✓ No accessibility problems</p>';
  const source = spec.source
    ? `<p class="src">From <code>${escapeHtml(spec.source.file)}</code>${sourceProps(spec)}</p>`
    : "";
  const protoTag = prototype
    ? `<span class="tag proto"${prototype.note ? ` title="${escapeHtml(prototype.note)}"` : ""}>Prototype</span>`
    : "";
  return `<div class="frame" data-slug="${escapeHtml(slug)}" data-name="${escapeHtml(spec.name)}" data-kind="${spec.kind}" data-expanded="${expanded}"${prototype ? ' data-prototype="true"' : ""}${prototype?.note ? ` data-prototype-note="${escapeHtml(prototype.note)}"` : ""}><div class="frame-title"><span class="fname">${escapeHtml(spec.name)}</span>${spec.source ? `<code class="path">${escapeHtml(spec.source.file)}</code>` : ""}${protoTag}${expanded ? '<span class="tag">All states</span>' : ""}${errorsOf(comp) ? `<button type="button" class="count" data-action="show-problems" title="Show the problems" aria-label="Show ${errorsOf(comp)} problems">${errorsOf(comp)}</button>` : ""}<button class="kebab" data-action="frame-menu" aria-label="Frame options" title="Options">⋯</button></div><div class="frame-body">${source}${table}${list}${commentPins}</div></div>`;
}

/**
 * A frame for one of the project's own components: the real component, rendered from source in a
 * sandboxed frame with the project's CSS. Its findings arrive from the frame once it renders.
 */
function liveFrame(
  c: LiveComponent,
  build: LiveBuild,
  comments: Comment[],
  frames: { origin?: string; error?: string },
  inShell = false,
  prototype?: PrototypeEntry,
): string {
  const shell = inShell && Boolean(c.shell);
  const pins = comments
    .filter((x) => !x.resolved)
    .map(
      (x, i) =>
        `<button class="cpin" data-comment="${escapeHtml(x.id)}" style="left:${x.x}px;top:${x.y}px" title="${escapeHtml(x.text)}" aria-label="Comment ${i + 1}: ${escapeHtml(x.text)}">${i + 1}</button>`,
    )
    .join("");
  const error =
    c.error ?? (frames.origin ? undefined : (frames.error ?? "The live preview isn't running."));
  // The frame's own origin (another port) keeps it apart from this page and its write API. It
  // waits in a template until the frame is opened: even an empty iframe costs the browser a
  // document, and a thousand of them hold the page up for seconds.
  const body = error
    ? `<pre class="err">${escapeHtml(error)}</pre>`
    : `<template data-live><iframe class="live-frame" sandbox="allow-scripts allow-same-origin" loading="lazy" title="${escapeHtml(c.name)}" data-src="${escapeHtml(`${frames.origin}/__diatomic/frame/${c.slug}?v=${c.version ?? build.version}${shell ? "&shell=1" : ""}`)}"></iframe></template><ol class="findings" data-live-findings></ol>`;
  // Hidden until the canvas script opens it: a project can have a thousand of these, and before
  // the script places them they would all pile up in the canvas's corner.
  const protoTag = prototype
    ? `<span class="tag proto"${prototype.note ? ` title="${escapeHtml(prototype.note)}"` : ""}>Prototype</span>`
    : "";
  return `<div class="frame app" hidden data-slug="${escapeHtml(c.slug)}" data-name="${escapeHtml(c.name)}" data-kind="${c.route ? "page" : c.stories ? "stories" : "component"}" data-file="${escapeHtml(c.file)}"${c.shell ? ` data-shell="${escapeHtml(c.shell)}"` : ""}${prototype ? ' data-prototype="true"' : ""}${prototype?.note ? ` data-prototype-note="${escapeHtml(prototype.note)}"` : ""}><div class="frame-title"><span class="fname">${escapeHtml(c.name)}</span><code class="path">${escapeHtml(c.file)}</code>${protoTag}${shell ? '<span class="tag">In layout</span>' : ""}<button type="button" class="count" data-action="show-problems" title="Show the problems" data-live-count hidden></button><button class="kebab" data-action="frame-menu" aria-label="Frame options" title="Options">⋯</button></div><div class="frame-body">${body}${pins}</div></div>`;
}

/** Compact summary in the default right sidemenu; full colour, font and brand controls live on the Brand page. */
function brandSummaryCard(ws: Workspace): string {
  const theme = ws.tokens.theme;
  const font =
    theme.fontFamily
      .split(",")[0]
      ?.trim()
      .replace(/^["']|["']$/g, "") || "system-ui";
  const count = ws.brand?.rules.length ?? 0;
  return `<div class="brand-link-card"><div class="brand-link-meta"><span class="dot" style="background:${escapeHtml(theme.seed)}"></span><span>${escapeHtml(theme.seed)} · ${escapeHtml(font)}${count ? ` · ${count} rules` : ""}</span></div><button type="button" class="chip-btn" data-view="brand">Open</button></div>`;
}

function commentsPanel(ws: Workspace, names: Map<string, string>): string {
  const open = ws.comments.filter((c) => !c.resolved);
  const resolved = ws.comments.filter((c) => c.resolved);
  const item = (c: Comment) =>
    `<li><button data-comment="${escapeHtml(c.id)}" class="citem${c.resolved ? " resolved" : ""}"><span class="who">${escapeHtml(c.author)} · ${escapeHtml(names.get(c.slug) ?? c.slug)}</span><span class="what">${escapeHtml(c.text)}</span>${c.replies?.length ? `<span class="dim">${c.replies.length} ${c.replies.length === 1 ? "reply" : "replies"}</span>` : ""}</button></li>`;
  const none = !open.length && !resolved.length;
  return `${none ? '<p class="empty">No comments yet. Press <kbd>C</kbd>, then click a frame.</p>' : `<ul class="comments">${open.map(item).join("")}</ul>`}${resolved.length ? `<details class="sub"><summary>${resolved.length} resolved</summary><ul class="comments">${resolved.map(item).join("")}</ul></details>` : ""}`;
}

/** The arrangement controls and shortcuts, shown when no frame is selected. */
const LAYOUT = `<div class="row-ctl"><div class="seg" role="group" aria-label="Arrange frames"><button data-arrange="grid">Grid</button><button data-arrange="row">Row</button><button data-arrange="column">Column</button></div><button class="icon-btn" data-action="reset" title="Reset positions" aria-label="Reset positions">↺</button></div><details class="sub"><summary>Shortcuts</summary><dl class="keys"><dt>Find a frame</dt><dd><kbd>⌘K</kbd></dd><dt>Previous, next frame</dt><dd><kbd>←</kbd> <kbd>→</kbd></dd><dt>Hide frames, audit</dt><dd><kbd>[</kbd> <kbd>]</kbd></dd><dt>Move a frame</dt><dd>Drag its name</dd><dt>Pan</dt><dd>Scroll, or <kbd>Space</kbd> + drag</dd><dt>Zoom</dt><dd>⌘/Ctrl + scroll</dd><dt>Fit all</dt><dd><kbd>⇧1</kbd></dd><dt>Zoom to selection</dt><dd><kbd>⇧2</kbd></dd><dt>100%</dt><dd><kbd>⇧0</kbd></dd><dt>Select inside a frame</dt><dd><kbd>V</kbd>, or right-click</dd><dt>Comment</dt><dd><kbd>C</kbd></dd><dt>Send a comment to AI</dt><dd><kbd>⌘↵</kbd></dd></dl></details>`;

const ICON_LEFT_PANEL =
  '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="2.5" y="3.5" width="13" height="11" rx="2"/><path d="M7 3.5v11"/></svg>';
const ICON_COMPONENT =
  '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M9 2.2l2.6 2.6L9 7.4 6.4 4.8zM9 10.6l2.6 2.6L9 15.8l-2.6-2.6zM4.8 6.4L7.4 9l-2.6 2.6L2.2 9zM13.2 6.4L15.8 9l-2.6 2.6L10.6 9z"/></svg>';
const ICON_ASK =
  '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 3h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-3.5 2.8V13h-1a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM6 6.8h6M6 9.4h3.8"/></svg>';
const ICON_SEARCH =
  '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="6" cy="6" r="4.3"/><path d="M9.2 9.2l3.3 3.3"/></svg>';
const ICON_PREV =
  '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 3L4.5 7l4 4"/></svg>';
const ICON_NEXT =
  '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 3l4 4-4 4"/></svg>';

interface Row {
  slug: string;
  name: string;
  title?: string;
  /** A problem count known before the frame renders, or "!" for a broken one. */
  badge?: string;
  /** Subtle indicator dot: "agent" for recently edited by an agent, "proto" for prototypes. */
  dot?: "agent" | "proto";
}

/** A group in the frames panel. Rows past the limit fold under "N more". */
function group(id: string, title: string, rows: Row[], limit: number, mono = false): string {
  if (!rows.length) return "";
  const items = rows
    .map(
      (r, i) =>
        `<li${i >= limit ? ' class="extra"' : ""}><button class="frow" data-select="${escapeHtml(r.slug)}"${r.title ? ` title="${escapeHtml(r.title)}"` : ""}>${r.dot ? `<i class="rdot ${r.dot}" aria-hidden="true"></i>` : ""}<span class="name${mono ? " mono" : ""}">${escapeHtml(r.name)}</span><span class="slot"><b class="badge"${r.badge ? "" : " hidden"}>${escapeHtml(r.badge ?? "")}</b></span></button></li>`,
    )
    .join("");
  const extra = rows.length - limit;
  const more =
    extra > 0
      ? `<button class="more" data-action="more" data-more="${limit ? `${extra} more` : `Show ${extra}`}">${limit ? `${extra} more` : `Show ${extra}`}</button>`
      : "";
  return `<section class="group" data-group="${id}"><h2><span>${title}</span><span class="n">${rows.length}</span></h2><ul>${items}</ul>${more}</section>`;
}

export interface RecentEdit {
  slug: string;
  by: "agent" | "file";
}

export function renderGallery(
  ws: Workspace,
  options: {
    live?: boolean;
    project?: LiveBuild;
    /** Where the project's frames are served. */
    frameOrigin?: string;
    /** Why the frames can't run, when they can't. */
    frameError?: string;
    projectName?: string;
    branch?: string;
    /** The project's frames, most recently changed first; the first is shown by default. */
    recent?: string[];
    /** Frames recently modified by the agent or saved in this session, newest first. */
    recentEdits?: RecentEdit[];
    /** Keeps which frames are open apart per project. */
    projectKey?: string;
    /** Whether a live agent is connected to accept prompts directly from the preview. */
    agent?: AgentStatus;
    /** Which top-level page is open initially: canvas (default) or brand. */
    initialView?: "canvas" | "brand";
    /** Return only the dynamic DOM fragments for fast live reload (omits CSS and client script). */
    partial?: boolean;
  } = {},
): string {
  const initialView = options.initialView ?? "canvas";
  const project = options.project?.components ?? [];
  const t = ws.tokens;
  const c = t.color;
  const prototypes = ws.prototypes ?? [];
  const protoBySlug = new Map<string, PrototypeEntry>();
  for (const comp of project) {
    const match = matchPrototype({ slug: comp.slug, file: comp.file, name: comp.name }, prototypes);
    if (match) protoBySlug.set(comp.slug, match);
  }
  for (const comp of ws.components) {
    const slug = slugOf(comp);
    const match = matchPrototype(
      {
        slug,
        ...(comp.spec?.source?.file ? { file: comp.spec.source.file } : {}),
        name: comp.spec?.name ?? comp.file,
      },
      prototypes,
    );
    if (match) protoBySlug.set(slug, match);
  }
  const appRow = (comp: LiveComponent): Row => ({
    slug: comp.slug,
    name: comp.name,
    title: comp.file,
    ...(comp.error ? { badge: "!" } : {}),
  });
  const specRow = (comp: LoadedComponent): Row => {
    const n = errorsOf(comp);
    return {
      slug: slugOf(comp),
      name: comp.spec?.name ?? comp.file,
      ...(n ? { badge: String(n) } : comp.error ? { badge: "!" } : {}),
    };
  };
  const allRowsBySlug = new Map<string, Row>();
  for (const comp of project) allRowsBySlug.set(comp.slug, appRow(comp));
  for (const comp of ws.components) allRowsBySlug.set(slugOf(comp), specRow(comp));

  const prototypeRows: Row[] = [];
  const pageRows: Row[] = [];
  const appRows: Row[] = [];
  const specRows: Row[] = [];
  for (const comp of project) {
    const proto = protoBySlug.get(comp.slug);
    if (proto) {
      prototypeRows.push({
        ...appRow(comp),
        ...(proto.note ? { title: `${comp.file} — ${proto.note}` } : {}),
        dot: "proto",
      });
    } else if (comp.route) {
      pageRows.push(appRow(comp));
    } else {
      appRows.push(appRow(comp));
    }
  }
  for (const comp of ws.components) {
    const slug = slugOf(comp);
    const proto = protoBySlug.get(slug);
    if (proto) {
      prototypeRows.push({
        ...specRow(comp),
        ...(proto.note ? { title: proto.note } : {}),
        dot: "proto",
      });
    } else {
      specRows.push(specRow(comp));
    }
  }

  const recentRows: Row[] = [];
  const seenRecent = new Set<string>();
  for (const edit of options.recentEdits ?? []) {
    if (seenRecent.has(edit.slug)) continue;
    const base = allRowsBySlug.get(edit.slug);
    if (!base) continue;
    seenRecent.add(edit.slug);
    recentRows.push({
      ...base,
      ...(edit.by === "agent" ? { dot: "agent" as const } : {}),
    });
    if (recentRows.length >= 5) break;
  }

  const count = ws.components.length + project.length;
  const withErrors = ws.components.filter((comp) => errorsOf(comp) > 0 || comp.error).length;
  const hasProject = project.length > 0;
  const groups = count
    ? `${group("recent", "Recently modified", recentRows, 5)}${group("prototypes", "Prototypes", prototypeRows, 6)}${group("pages", "Pages", pageRows, 4, true)}${group("project", "From your project", appRows, 6)}${group(hasProject ? "designed" : "components", hasProject ? "Designed in Diatomic" : "Components", specRows, hasProject ? 0 : 12)}`
    : `<p class="hint">No frames yet. Ask your agent to make a component, or add a JSON spec to <code>${escapeHtml(ws.root)}/components/</code>.</p>`;
  const fileErrors = [...ws.fileErrors, ...(options.frameError ? [options.frameError] : [])]
    .map((e) => `<span class="err" title="${escapeHtml(e)}">${escapeHtml(e)}</span>`)
    .join("");
  const status = `${count} ${count === 1 ? "frame" : "frames"}${withErrors ? ` · <button type="button" class="problems" data-next-problem title="Show the next frame with problems">${withErrors} with problems</button>` : ""}`;
  const side = `<div class="find">${ICON_SEARCH}<input id="find" type="search" placeholder="Find a frame" aria-label="Find a frame" autocomplete="off" spellcheck="false"><button type="button" id="find-clear" class="find-clear" aria-label="Clear search" hidden>×</button><kbd>⌘K</kbd></div><nav class="groups" aria-label="Frames">${groups}<p class="empty find-empty" id="find-empty" hidden>No matching frames</p></nav><div class="side-foot"><span id="status" data-spec-errors="${withErrors}" data-total="${count}">${status}</span><kbd title="Hide this panel">[</kbd></div>${fileErrors ? `<div class="file-errors">${fileErrors}</div>` : ""}`;
  const names = new Map<string, string>([
    ...ws.components.map((x) => [slugOf(x), x.spec?.name ?? x.file] as [string, string]),
    ...project.map((x) => [x.slug, x.name] as [string, string]),
  ]);
  const openComments = ws.comments.filter((x) => !x.resolved);
  const overview = `<section class="ins-sec"><h3>Brand</h3>${brandSummaryCard(ws)}</section><section class="ins-sec"><h3>Comments${openComments.length ? ` <span class="n">${openComments.length}</span>` : ""}</h3>${commentsPanel(ws, names)}</section><section class="ins-sec"><h3>Layout</h3>${LAYOUT}</section>`;
  const brandPage = renderBrandPage(ws, {
    ...(options.project ? { project: options.project } : {}),
    ...(options.projectName ? { projectName: options.projectName } : {}),
  });
  const appFrames = options.project
    ? project
        .map((comp) =>
          liveFrame(
            comp,
            options.project as LiveBuild,
            ws.comments.filter((x) => x.slug === comp.slug),
            {
              ...(options.frameOrigin ? { origin: options.frameOrigin } : {}),
              ...(options.frameError ? { error: options.frameError } : {}),
            },
            !ws.layout.alone.includes(comp.slug),
            protoBySlug.get(comp.slug),
          ),
        )
        .join("")
    : "";
  const frames = ws.components
    .map((comp) =>
      frame(
        comp,
        ws,
        ws.comments.filter((x) => x.slug === slugOf(comp)),
        protoBySlug.get(slugOf(comp)),
      ),
    )
    .join("");
  // Class-based component CSS gives the live components real hover, focus and pressed states.
  const componentCss = ws.components
    .flatMap((comp) => (comp.spec ? [exportComponentCss(comp.spec, t)] : []))
    .join("\n");
  // Layout and comments as data for the script. resolveTheme keeps fontFamily free of markup, so
  // it goes into the CSS as is. "<" is escaped so the JSON can't close its tag.
  const specs = Object.fromEntries(
    ws.components.flatMap((comp) => (comp.spec ? [[comp.spec.slug, comp.spec]] : [])),
  );
  const findings = Object.fromEntries(
    ws.components.map((comp) => [
      slugOf(comp),
      comp.findings.map((f) => ({
        instance: f.instance,
        message: f.message,
        severity: f.severity,
      })),
    ]),
  );
  const data = JSON.stringify({
    project: options.projectKey ?? options.projectName ?? "",
    recent: options.recent ?? [],
    layout: ws.layout,
    comments: ws.comments,
    prototypes,
    specs,
    findings,
    theme: t.theme,
    agent: options.agent ?? { connected: false },
    contrast: {
      text: ws.rules.thresholds.textContrast,
      large: ws.rules.thresholds.largeTextContrast,
    },
    kinds: KIND_RULES,
    easings: EASINGS,
    app: Object.fromEntries(
      project.map((comp) => [
        comp.slug,
        {
          props: comp.props,
          parts: comp.parts,
          ...(comp.route ? { route: comp.route } : {}),
          ...(comp.stories ? { stories: comp.stories } : {}),
        },
      ]),
    ),
  }).replace(/</g, "\\u003c");

  const title = options.projectName ? `Diatomic · ${escapeHtml(options.projectName)}` : "Diatomic";
  const projectLabel = options.projectName
    ? `<span class="slash" aria-hidden="true">/</span><span class="proj"><span class="proj-name">${escapeHtml(options.projectName)}</span>${options.branch ? `<span class="proj-branch">${escapeHtml(options.branch)}</span>` : ""}</span>`
    : "";

  if (options.partial) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><aside id="side">${side}</aside><div id="world">${appFrames}${frames}</div><main id="brand-page">${brandPage}</main><template id="overview">${overview}</template><script type="application/json" id="layout-data">${data}</script></body></html>`;
  }

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><script>try{if(localStorage.getItem("dt-ui")==="dark")document.documentElement.dataset.ui="dark";var p=JSON.parse(localStorage.getItem("dt-panels")||"{}");document.documentElement.classList.toggle("no-side",p.side===false);document.documentElement.dataset.dock=p.dock!==undefined?p.dock:p.inspector===false?"":"component"}catch{}</script><style>
/* Motion: small changes, frames and panels, the view. canvas-client.ts repeats the last two. */
:root{--m-small:120ms;--m-frame:200ms;--m-view:240ms;--ease:cubic-bezier(0.2,0,0,1);--ink:#16161d;--ink2:#3f3e48;--mute:#6e6d78;--mute2:#8a8994;--faint:#a9a8b2;--line:#ececef;--line2:#d6d5dc;--field:#f5f5f7;--hover:#f1f1f4;--panel:#fff;--accent:#9b6bff;--accent-ink:#6b3fd9;--accent-tint:#f3f0ff;--accent-soft:var(--accent-tint);--warn:#ea580c;--warn-ink:#c2410c;--warn-tint:#fff1e8;--warn-bg:#fff6f0;--ok:#16a34a;--canvas:#f7f7f8;--dot:#dcdbe0;--btn:#16161d;--btn-ink:#fff;--btn-hover:#2c2c36;--shadow:0 1px 2px #14141e0d,0 12px 32px #14141e0f;--sans:"Geist",ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--mono:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,monospace}
html[data-ui=dark]{--ink:#ececef;--ink2:#c9c8cf;--mute:#a3a2ac;--mute2:#8a8994;--faint:#6e6d78;--line:#2a2a31;--line2:#3d3d46;--field:#24242b;--hover:#2a2a32;--panel:#18181d;--accent-ink:#c3a8ff;--accent-tint:#9b6bff29;--accent-soft:var(--accent-tint);--warn-ink:#fdba74;--warn-tint:#ea580c2e;--warn-bg:#ea580c17;--canvas:#111114;--dot:#2c2c34;--btn:#ececef;--btn-ink:#16161d;--btn-hover:#fff;--shadow:0 1px 2px #0006,0 12px 32px #0008;color-scheme:dark}
*{box-sizing:border-box}html,body{height:100%}
html{--dock:0px}body{margin:0;display:grid;grid-template-rows:52px minmax(0,1fr);grid-template-columns:256px minmax(0,1fr) var(--dock) 48px;font:13px/1.45 var(--sans);color:var(--ink);background:var(--panel);overflow:hidden;-webkit-font-smoothing:antialiased}
html.no-side body{grid-template-columns:0 minmax(0,1fr) var(--dock) 48px}html[data-dock=component]{--dock:320px}html[data-dock=ask]{--dock:380px}
/* A hidden panel keeps its width and slides out over the canvas, which already has its new size. */
.side,.dock{z-index:2;grid-row:2;transition:transform var(--m-frame) var(--ease),visibility 0s}.side{width:256px;grid-column:1}.canvas{grid-row:2;grid-column:2}.dock{grid-column:3;justify-self:end;max-width:calc(100vw - 48px)}.inspector{width:320px}.ask-panel{width:380px}
html.no-side .side,html[data-dock=""] .dock{visibility:hidden;pointer-events:none;transition-delay:0s,var(--m-frame)}html.no-side .side{transform:translateX(-100%)}html[data-dock=""] .dock{transform:translateX(100%)}
/* Going from one right-hand panel to the other swaps them in place. */
html[data-dock=ask] .inspector,html[data-dock=component] .ask-panel{visibility:hidden;pointer-events:none;transition:none}
@media (max-width:960px){body,html.no-side body{grid-template-columns:0 minmax(0,1fr) var(--dock) 48px}.side{position:fixed;left:0;top:52px;bottom:0;width:256px;z-index:4;box-shadow:var(--shadow)}html:not(.no-side) .stepper{left:calc(50% + 128px);max-width:calc(100% - 272px)}}
@media (max-width:720px){body,html.no-side body{grid-template-columns:0 minmax(0,1fr) 0 48px}.dock{box-shadow:var(--shadow)}}
button{font:inherit;color:inherit}ul{list-style:none;margin:0;padding:0}
kbd{font:11px/14px var(--mono);color:var(--mute2);background:var(--hover);border-radius:4px;padding:1px 5px}
:is(.icon-btn,.text-btn,.dark-btn,.zoom button,.frow,.more,.seg button,.mode button,.allow-btn,.stepper button,.chip-btn,.ghost-btn,.send,.citem,.comment,.problems,.kebab,.menu button,.link,.btn,.agents button,button.ask-status){transition:background-color var(--m-small) var(--ease),color var(--m-small) var(--ease),opacity var(--m-small) var(--ease),transform var(--m-small) var(--ease)}
:is(.icon-btn,.text-btn,.dark-btn,.zoom button,.stepper button,.chip-btn,.ghost-btn,.send,.btn):active:not(:disabled){transform:scale(.96)}
/* Menus, popovers, toasts and the agent pill fade and rise a little, in and out. */
:is(.menu,.pop,#toast,.agent-pill,.agents){transition:opacity var(--m-small) var(--ease),translate var(--m-small) var(--ease),display var(--m-small) allow-discrete}
:is(.menu,.pop,#toast,.agent-pill,.agents)[hidden]{opacity:0;translate:0 4px;pointer-events:none}
@starting-style{:is(.menu,.pop,#toast,.agent-pill,.agents){opacity:0;translate:0 4px}.frame{opacity:0}}
.frame{transition:opacity var(--m-frame) var(--ease)}
.canvas.gliding{transition:background-position var(--m-view) var(--ease),background-size var(--m-view) var(--ease)}.canvas.gliding .world,.canvas.gliding :is(.frame-title,.cpin){transition:transform var(--m-view) var(--ease)}
.group.opening li.extra{animation:dt-in var(--m-frame) var(--ease)}@keyframes dt-in{from{opacity:0;translate:0 -4px}}
.tweak::details-content{opacity:0;transition:opacity var(--m-frame) var(--ease),content-visibility var(--m-frame) allow-discrete}.tweak[open]::details-content{opacity:1}
::view-transition-old(root),::view-transition-new(root){animation-duration:var(--m-frame);animation-timing-function:var(--ease)}
/* Every duration comes from the tokens, so zero turns all motion off. */
@media (prefers-reduced-motion:reduce){:root{--m-small:0s;--m-frame:0s;--m-view:0s}}
:is(button,input,textarea,select,summary,a):focus-visible{outline:2px solid var(--accent);outline-offset:1px}

.bar{grid-column:1/-1;display:flex;align-items:center;gap:12px;padding:0 12px 0 16px;border-bottom:1px solid var(--line);background:var(--panel);z-index:3;min-width:0}
.brand{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:600;letter-spacing:-.01em;white-space:nowrap}.logo{display:inline-flex;gap:3px}.logo i{width:9px;height:9px;border-radius:2px;background:#2bd67b}.logo i+i{background:#9b6bff}
.slash{color:#c9c8cf;font-size:15px}.proj{display:flex;align-items:baseline;gap:8px;min-width:0}.proj-name{font-size:14px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.proj-branch{font:12px var(--mono);color:var(--mute2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:180px}
.bar .sep{flex:1}.actions{display:flex;align-items:center;gap:6px}
.icon-btn{all:unset;box-sizing:border-box;width:30px;height:30px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;color:var(--mute);cursor:pointer;flex:none;font-size:15px}
.icon-btn:hover,.text-btn:hover,.zoom button:hover{background:var(--hover);color:var(--ink)}
.rail{grid-row:2;grid-column:4;z-index:3;display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px 0;border-left:1px solid var(--line);background:var(--panel)}
.rail .icon-btn{position:relative;width:34px;height:34px;border-radius:8px}.rail .icon-btn[aria-expanded=true]{background:var(--accent-tint);color:var(--accent-ink)}
.rail .icon-btn i{position:absolute;top:5px;right:5px;width:7px;height:7px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 2px var(--panel)}.rail .icon-btn:not([data-busy=true],[data-unread=true]) i{display:none}.rail .icon-btn[data-busy=true] i{animation:dt-pulse 1s ease-in-out infinite}
.text-btn{all:unset;box-sizing:border-box;padding:7px 12px;border-radius:8px;font-weight:500;cursor:pointer;white-space:nowrap}
.text-btn[aria-pressed=true]{background:var(--accent-tint);color:var(--accent-ink)}
.dark-btn{all:unset;box-sizing:border-box;padding:7px 14px;border-radius:8px;background:var(--btn);color:var(--btn-ink);font-weight:500;cursor:pointer;white-space:nowrap}.dark-btn:hover{background:var(--btn-hover)}
.zoom{display:flex;align-items:center;gap:2px;padding:0 4px}.zoom button{all:unset;box-sizing:border-box;height:28px;border-radius:6px;text-align:center;cursor:pointer}.zoom button[data-action]{width:26px;font-size:15px;color:var(--mute)}#zoom-level{width:46px;font-size:13px;font-weight:500;font-variant-numeric:tabular-nums}
.seg{display:inline-flex;padding:2px;border-radius:8px;background:var(--field);gap:2px}.seg button{all:unset;box-sizing:border-box;padding:4px 9px;border-radius:6px;font-size:12px;font-weight:500;color:var(--mute);cursor:pointer}.seg button:hover:not([aria-pressed=true]){color:var(--ink)}.seg button[aria-pressed=true]{background:var(--panel);color:var(--ink);box-shadow:0 1px 2px #14141e14}
.agent-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px 3px 8px;border-radius:999px;background:var(--accent-tint);color:var(--accent-ink);font-weight:500;font-size:12px;white-space:nowrap}.agent-pill[hidden]{display:none}
.agent-pill i{width:7px;height:7px;border-radius:50%;background:var(--accent);animation:dt-pulse 1s ease-in-out infinite}
@keyframes dt-pulse{50%{opacity:.35;transform:scale(.8)}}

.side{display:flex;flex-direction:column;gap:18px;padding:14px 10px 12px;border-right:1px solid var(--line);background:var(--panel);overflow:hidden;min-height:0}
.find{display:flex;align-items:center;gap:8px;padding:0 10px;border-radius:8px;background:var(--field);color:var(--mute2);flex:none}
.find input{all:unset;flex:1;min-width:0;padding:8px 0;color:var(--ink)}.find input::placeholder{color:var(--mute2)}.find input::-webkit-search-cancel-button{display:none}
.find:focus-within{box-shadow:0 0 0 2px var(--accent)}.find:focus-within kbd{display:none}.find kbd{background:none;padding:0}.find-clear{all:unset;box-sizing:border-box;width:18px;height:18px;border-radius:5px;display:inline-flex;align-items:center;justify-content:center;color:var(--mute2);cursor:pointer;flex:none;font-size:14px;line-height:1}.find-clear:hover{background:var(--hover);color:var(--ink)}.find-clear[hidden],.find-empty[hidden]{display:none}.find-empty{padding:4px 10px}
.frow[data-find-active=true]{background:var(--hover);outline:2px solid var(--accent);outline-offset:-2px}
.groups{flex:1;overflow:auto;display:flex;flex-direction:column;gap:18px;margin:0 -10px;padding:0 10px;min-height:0}
.group h2{display:flex;justify-content:space-between;margin:0;padding:0 10px 6px;font-size:12px;font-weight:500;color:var(--mute2)}.group h2 .n{font-weight:400;color:var(--faint)}
.group ul{display:flex;flex-direction:column;gap:1px}
.frow{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;padding:6px 10px;line-height:16px;border-radius:7px;cursor:pointer}
.frow:hover{background:var(--hover)}.frow[aria-current=true]{background:var(--accent-tint);color:var(--accent-ink);font-weight:500}
.frow .name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.mono{font-family:var(--mono)}
.slot{width:22px;display:flex;justify-content:flex-end;flex:none}
.badge,.count{display:inline-block;min-width:18px;padding:1px 6px;border-radius:999px;background:var(--warn-tint);color:var(--warn-ink);font:500 11px/14px var(--sans);text-align:center}.badge[hidden],.count[hidden]{display:none}.count{flex:none;border:0;cursor:pointer;transition:background-color var(--m-small) var(--ease),color var(--m-small) var(--ease)}.count:hover{background:var(--warn);color:#fff}
.group:not(.open) li.extra:not(.current){display:none}.side.searching li{display:block!important}.side.searching li[hidden]{display:none!important}.side.searching .more{display:none}.side.searching .group.none{display:none}
.more{all:unset;box-sizing:border-box;display:block;width:100%;padding:6px 10px;line-height:16px;border-radius:7px;color:var(--mute2);cursor:pointer}.more:hover{background:var(--hover);color:var(--ink)}
.side-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 10px 0;border-top:1px solid var(--line);font-size:12px;color:var(--mute2);flex:none;white-space:nowrap}
.problems{all:unset;cursor:pointer;color:var(--warn-ink);border-radius:5px;padding:1px 4px;margin:-1px -4px}.problems:hover{background:var(--warn-tint)}
.file-errors{display:grid;gap:4px;padding:0 10px;font-size:12px}.file-errors .err{color:var(--warn-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hint{color:var(--mute);font-size:12px;line-height:1.5;margin:6px 10px}

.canvas{position:relative;overflow:hidden;overflow:clip;background-color:var(--canvas);background-image:radial-gradient(var(--dot) 1px,transparent 1px);touch-action:none;cursor:default}
.canvas.grab{cursor:grab}.canvas.panning{cursor:grabbing}:is(.canvas.commenting,.canvas.drawing) .frame-body{cursor:crosshair}
/* While commenting, selecting, or drawing, a cover over each live frame takes pointer events, which the frame would keep. */
.canvas.picking .frame-body{cursor:default}:is(.canvas.commenting,.canvas.picking,.canvas.drawing) .frame.app .frame-body::after{content:"";position:absolute;inset:0;z-index:1}
.draw-layer{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;overflow:visible;border-radius:10px}
.pick-chips{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px;align-items:center}
.pick-chip{display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:3px 7px;border-radius:6px;border:1px solid var(--accent);background:var(--accent-soft);color:var(--accent-ink);font:500 11px/1.3 var(--mono)}
.pick-chip .pick-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:185px;cursor:pointer}
.pick-chip .pick-del{border:0;background:transparent;color:inherit;cursor:pointer;padding:0 2px;font-size:13px;line-height:1;opacity:.75}
.pick-chip .pick-del:hover{opacity:1}
.pick-clear{border:0;background:transparent;color:var(--mute);font:500 11px/1 var(--sans);cursor:pointer;padding:2px 4px}
.pick-clear:hover{color:var(--ink)}
.canvas.panning .world,.canvas.gliding .world{will-change:transform}
.world{position:absolute;left:0;top:0;transform-origin:0 0}
/* The opening screen: the mark, until the first frames are placed and rendered. It waits a moment
   before showing, so a canvas that's ready at once doesn't flash it. */
.canvas .world{transition:opacity var(--m-frame) var(--ease)}.canvas.opening .world{opacity:0}
.opening-screen{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;color:var(--mute);background:var(--canvas);pointer-events:none;opacity:0;visibility:hidden;transition:opacity var(--m-frame) var(--ease),visibility 0s var(--m-frame)}
.canvas.opening .opening-screen{opacity:1;visibility:visible;animation:dt-opening .2s ease .15s backwards}
.opening-mark{display:flex;gap:6px}.opening-mark i{width:28px;height:28px;border-radius:5px;background:#2bd67b}.opening-mark i+i{background:#9b6bff}
.canvas.opening .opening-mark i{animation:dt-bond 1.4s ease-in-out infinite}.canvas.opening .opening-mark i+i{animation-name:dt-bond-right}
@keyframes dt-opening{from{opacity:0}}@keyframes dt-bond{50%{transform:translateX(-5px)}}@keyframes dt-bond-right{50%{transform:translateX(5px)}}
@media (prefers-reduced-motion:reduce){.canvas.opening :is(.opening-screen,.opening-mark i){animation:none}}
.frame{position:absolute;font-family:${t.theme.fontFamily}}
.frame-title{position:absolute;bottom:100%;left:0;max-width:calc(100% / var(--inv,1));transform:scale(var(--inv,1));transform-origin:0 100%;display:flex;gap:8px;align-items:center;padding:0 0 12px;font:500 13px/16px var(--sans);color:var(--mute);white-space:nowrap;cursor:move;user-select:none}
.frame-title .fname{overflow:hidden;text-overflow:ellipsis;min-width:4ch;flex:none;max-width:60%}.frame-title .path{font:400 12px/16px var(--mono);color:var(--mute2);overflow:hidden;text-overflow:ellipsis;min-width:0}
.frame.selected .frame-title{color:var(--accent-ink)}
.frame-body{position:relative;min-width:320px;background:${c.surface};border-radius:10px;box-shadow:var(--shadow);padding:36px;transition:box-shadow var(--m-small) var(--ease)}
.frame.selected .frame-body{box-shadow:0 0 0 2px var(--accent),var(--shadow)}
.frame.broken .frame-body{min-width:320px}
.src{font:12px/1.4 var(--sans);color:#6e6d78;margin:0 0 16px;max-width:640px}.src code{color:#16161d}
table{border-collapse:separate;border-spacing:8px;margin:-8px}
th{font:500 11px var(--sans);color:#8a8994;text-align:left;white-space:nowrap}
td{border:1px dashed #dcdde1;border-radius:6px;padding:14px;vertical-align:middle}
td.bad{border:1.5px dashed var(--warn)}.cell{position:relative;display:inline-block}
.pin{position:absolute;top:-13px;right:-13px;width:20px;height:20px;border-radius:50%;font:600 11px/20px var(--sans);text-align:center;color:#fff;background:var(--warn);box-shadow:0 0 0 2px #fff}
.pin.warning{background:#b54708}
.frame .findings,.frame .ok{display:none}
.cpin{position:absolute;transform:translate(-4px,-100%) scale(var(--inv,1));transform-origin:0 100%;min-width:24px;height:24px;padding:0 6px;border:0;border-radius:12px 12px 12px 2px;background:#ffc700;color:#16161d;font:600 11px/24px var(--sans);cursor:pointer;box-shadow:0 1px 3px #0003}
.cpin.active{background:var(--accent);color:#fff}
/* What's picked inside a frame, and what the Select tool is over. */
.pick{position:absolute;z-index:2;pointer-events:none;border-radius:3px;box-shadow:0 0 0 calc(2px*var(--inv,1)) var(--accent)}#pick-hover{background:#9b6bff1f;box-shadow:0 0 0 calc(1px*var(--inv,1)) var(--accent)}.pick[hidden]{display:none}
.pick span{position:absolute;left:0;bottom:100%;transform:scale(var(--inv,1));transform-origin:0 100%;margin-bottom:4px;padding:2px 7px;border-radius:5px;background:#6b3fd9;color:#fff;font:500 11px/16px var(--sans);white-space:nowrap}
.frame:has(.pick){z-index:1}
.pick-bar{position:absolute;z-index:3;display:flex;align-items:center;gap:2px;max-width:min(440px,calc(100% - 16px));padding:4px;border-radius:10px;background:var(--panel);box-shadow:0 1px 2px #14141e0f,0 6px 20px #14141e24;font-size:12px;white-space:nowrap}.pick-bar[hidden]{display:none}.canvas.gliding .pick-bar{transition:left var(--m-view) var(--ease),top var(--m-view) var(--ease)}
#pick-name{min-width:0;overflow:hidden;text-overflow:ellipsis;padding:0 8px;font-weight:500;color:var(--accent-ink)}.pick-bar button{all:unset;box-sizing:border-box;flex:none;padding:5px 9px;border-radius:7px;font-weight:500;color:var(--ink2);cursor:pointer;transition:background-color var(--m-small) var(--ease),color var(--m-small) var(--ease)}.pick-bar button:hover{background:var(--hover);color:var(--ink)}.pick-bar button:focus-visible{outline:2px solid var(--accent);outline-offset:-1px}.pick-bar button[hidden]{display:none}.pick-bar i{width:1px;height:16px;background:var(--line);flex:none}
.draw-bar{position:fixed;z-index:5;left:50%;bottom:66px;transform:translateX(-50%);display:flex;align-items:center;gap:4px;max-width:calc(100% - 32px);padding:5px 7px;border-radius:11px;background:var(--panel);box-shadow:0 2px 6px #14141e14,0 10px 28px #14141e2e;font-size:12px;white-space:nowrap}.draw-bar[hidden]{display:none}.draw-bar button{all:unset;box-sizing:border-box;flex:none;padding:5px 9px;border-radius:7px;font-weight:500;color:var(--ink2);cursor:pointer}.draw-bar button:hover{background:var(--hover);color:var(--ink)}.draw-bar button.primary{background:var(--btn);color:var(--btn-ink)}.draw-bar button.primary:hover{background:var(--btn-hover)}.draw-bar i{width:1px;height:16px;background:var(--line);flex:none}.draw-bar button.draw-swatch{width:16px;height:16px;padding:0;border-radius:999px;border:2px solid transparent;display:inline-flex;align-items:center;justify-content:center}.draw-bar button.draw-swatch[aria-pressed=true]{border-color:var(--ink);transform:scale(1.1)}.draw-note{width:150px;min-width:90px;border:0;border-radius:7px;padding:5px 8px;background:var(--field);color:inherit;font:inherit;outline:0}.draw-note:focus-visible{box-shadow:0 0 0 2px var(--accent)}
.pop-on{margin:0 0 8px;font-size:12px;color:var(--accent-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#ask-whole{margin-left:auto;flex:none}#ask-whole[hidden]{display:none}
.earlier>summary{cursor:pointer;padding:4px 8px;border-radius:6px;color:var(--mute);font-size:12px}.earlier>summary:hover{background:var(--hover)}.earlier>div{display:flex;flex-direction:column;gap:8px;padding:8px 0}
.dt-input::placeholder{color:var(--ph)}
.kebab{all:unset;cursor:pointer;padding:0 4px;border-radius:4px;color:var(--mute2);line-height:16px;opacity:0}.frame:hover .kebab,.frame.selected .kebab,.kebab:focus-visible{opacity:1}.kebab:hover{background:var(--hover);color:var(--ink)}
.tag{font-size:11px;padding:1px 6px;border-radius:999px;background:var(--accent-tint);color:var(--accent-ink)}
.tag.proto{background:var(--warn-tint);color:var(--warn-ink)}
.frow .rdot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--accent)}.frow .rdot.proto{background:var(--warn)}
table.live td{border-style:solid;border-color:transparent}table.live td.bad{border:1.5px dashed var(--warn)}
.frame.editing .frame-body{box-shadow:0 0 0 2px var(--accent),0 0 0 calc(8px * var(--inv,1)) #9b6bff2e,var(--shadow)}
/* A ring spreads from the frame while it's being updated, the same size on screen at any zoom. */
.frame.editing .frame-body::before{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;animation:dt-ring 1.2s ease-out infinite}@keyframes dt-ring{from{box-shadow:0 0 0 0 #9b6bff99}to{box-shadow:0 0 0 calc(24px * var(--inv,1)) #9b6bff00}}
.frow.editing .name::after{content:"";display:inline-block;width:7px;height:7px;margin-left:8px;border-radius:50%;background:var(--accent);animation:dt-pulse 1s ease-in-out infinite}
.frame.editing .frame-title{color:var(--accent-ink)}.frame.editing .frame-title::after{content:attr(data-edit-label);padding:1px 7px;border-radius:999px;background:var(--accent);color:#fff;font-size:11px;font-weight:500}
@media (prefers-reduced-motion:reduce){.agent-pill i,.ask-status i,.rail i,.chat-typing i,.chat-msg.tool i,.frow.editing .name::after,.frame.editing .frame-body::before{animation:none!important}}
.frame.app .frame-body{display:flow-root;padding:0;min-width:240px}.frame.app[data-loading=true] .frame-body{min-height:140px;overflow:hidden}.frame.app[data-loading=true] .frame-body::before{content:"";position:absolute;inset:0;z-index:2;border-radius:10px;pointer-events:none;background:linear-gradient(90deg,transparent 0%,color-mix(in srgb,var(--ink) 6%,transparent) 50%,transparent 100%);background-size:200% 100%;animation:dt-shimmer 1.2s ease-in-out infinite}@keyframes dt-shimmer{from{background-position:200% 0}to{background-position:-200% 0}}@media (prefers-reduced-motion:reduce){.frame.app[data-loading=true] .frame-body::before{animation:none;background:none}}.live-frame{display:block;border:0;border-radius:10px;width:1280px;height:800px;margin:0 -960px -680px 0;clip-path:inset(0 960px 680px 0 round 10px);background:transparent}
/* A new build loads behind the one on screen, then the old one fades away over it. */
.live-frame.incoming{position:absolute;left:0;top:0;visibility:hidden}.outgoing{position:absolute;left:0;top:0;border:0;border-radius:10px;z-index:1;pointer-events:none}
.frame[data-kind=page] .live-frame{width:1282px;height:800px;margin:0;clip-path:none}
.frame.app pre.err{margin:16px;white-space:pre-wrap;max-width:480px;font:12px/1.5 var(--mono);color:var(--warn-ink)}
.stepper{position:absolute;left:50%;bottom:24px;transform:translateX(-50%);max-width:calc(100% - 16px);overflow-x:auto;scrollbar-width:none;display:flex;align-items:center;gap:4px;padding:4px;border-radius:10px;background:var(--panel);box-shadow:0 1px 2px #14141e0f,0 6px 20px #14141e14;z-index:2;white-space:nowrap}
.stepper button{all:unset;box-sizing:border-box;height:30px;border-radius:7px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}.stepper button:hover{background:var(--hover)}
.stepper [data-action=prev],.stepper [data-action=next]{width:32px}#step-pos{padding:0 8px;color:var(--mute);font-variant-numeric:tabular-nums}#step-pos b{color:var(--ink);font-weight:500}
.stepper i{width:1px;height:18px;background:var(--line)}#open-toggle{padding:0 10px}
.hint-pill{position:absolute;left:50%;top:20px;transform:translateX(-50%);padding:6px 12px;border-radius:999px;background:#16161de6;color:#fff;font-size:12px;white-space:nowrap;z-index:2;pointer-events:none;transition:opacity var(--m-view) var(--ease)}.hint-pill kbd{background:#ffffff24;color:#fff}.hint-pill[hidden]{display:block;opacity:0}

.inspector{display:flex;flex-direction:column;gap:24px;padding:18px 20px 16px;border-left:1px solid var(--line);background:var(--panel);overflow:auto;min-height:0}
.ins-head{display:flex;flex-direction:column;gap:6px}.ins-head h2{margin:0;font-size:18px;line-height:22px;font-weight:600;letter-spacing:-.015em;overflow-wrap:anywhere}
.lede{margin:0;color:var(--mute);font-size:13px;line-height:19px}.lede code{font:12px var(--mono);overflow-wrap:anywhere}
.ins-sec{display:flex;flex-direction:column;gap:10px}.ins-sec h3,.sec-head{margin:0;font-size:12px;font-weight:500;color:var(--mute2);display:flex;justify-content:space-between;align-items:baseline}.sec-head h3{margin:0;font:inherit}.sec-head span{font-weight:400}.sec-head kbd{background:none;padding:0;color:var(--ink2)}
.finding{display:flex;flex-direction:column;gap:10px;padding:14px;border-radius:10px;background:var(--warn-bg)}
.f-row{display:flex;gap:10px;align-items:flex-start}.f-row svg{flex:none;margin-top:1px}.f-title{margin:0;font-size:14px;line-height:18px;font-weight:500;overflow-wrap:anywhere}.f-detail{margin:3px 0 0;color:var(--mute);line-height:19px;overflow-wrap:anywhere}
.f-actions{display:flex;gap:6px;padding-left:26px}
.chip-btn{all:unset;box-sizing:border-box;padding:5px 10px;border-radius:7px;background:var(--panel);font-size:12px;font-weight:500;cursor:pointer}.chip-btn:hover{background:var(--hover)}
.ghost-btn{all:unset;box-sizing:border-box;padding:5px 10px;border-radius:7px;color:var(--mute);font-size:12px;font-weight:500;cursor:pointer}.ghost-btn:hover{background:#14141e0a;color:var(--ink)}
.pass{display:flex;gap:10px;align-items:center;margin:0;padding:2px 14px;color:var(--ink2)}.pass svg{flex:none}
.comment{all:unset;box-sizing:border-box;display:flex;gap:10px;width:100%;padding:6px 8px;margin:0 -8px;border-radius:8px;cursor:pointer;width:calc(100% + 16px)}.comment:hover{background:var(--hover)}
.avatar{width:22px;height:22px;border-radius:50%;background:#e7f9ef;color:#15803d;font-size:11px;font-weight:600;display:flex;align-items:center;justify-content:center;flex:none}
.c-body{display:flex;flex-direction:column;gap:2px;min-width:0}.c-text{line-height:19px;overflow-wrap:anywhere}.c-meta{font-size:12px;color:var(--mute2)}
.empty{margin:0;color:var(--mute);font-size:13px}
.ask-panel{display:flex;flex-direction:column;gap:14px;padding:18px 16px 16px;border-left:1px solid var(--line);background:var(--panel);min-height:0}
.ask-head{display:flex;align-items:baseline;gap:10px;flex:none}.ask-head h2{margin:0;font-size:18px;line-height:22px;font-weight:600;letter-spacing:-.015em}.ask-head span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--mute)}
.chat-feed{display:flex;flex-direction:column;gap:8px;flex:1;min-height:0;overflow:auto;padding:2px 2px 4px;font-size:13px;line-height:19px}.chat-feed>*{flex:none}
.chat-feed:empty::before{content:"Ask for a change and watch it appear on the canvas.";color:var(--mute)}
.chat-msg{padding:8px 10px;border-radius:10px;white-space:pre-wrap;overflow-wrap:anywhere}
.chat-msg.user{background:var(--accent-tint);color:var(--ink);align-self:flex-end;max-width:92%}
.chat-msg.assistant{background:var(--field);color:var(--ink);align-self:stretch}
.md{white-space:normal}.md>*,.md li>*,.md blockquote>*{margin:0 0 8px}.md>:last-child,.md li>:last-child,.md blockquote>:last-child{margin-bottom:0}.md h4{font-size:13px;line-height:18px;font-weight:600}.md strong{font-weight:600}
.md ul,.md ol{padding-left:18px}.md ul{list-style:disc}.md li{margin:0 0 4px}.md li>p{margin-bottom:4px}.md li::marker{color:var(--mute2)}.md blockquote{padding-left:10px;border-left:2px solid var(--faint);color:var(--ink2)}.md hr{border:0;border-top:1px solid var(--faint)}
.md code{padding:1px 4px;border-radius:4px;background:#14141e12;font:11px/15px var(--mono)}html[data-ui=dark] .md code{background:#ffffff1a}.md pre{padding:8px 10px;border-radius:8px;background:var(--panel);overflow:auto;overflow-wrap:normal}.md pre code,html[data-ui=dark] .md pre code{padding:0;background:none;white-space:pre}
.md a{color:var(--accent-ink);text-underline-offset:2px}.md-table{overflow:auto;overflow-wrap:normal}.md table{border-collapse:collapse;margin:0}.md th,.md td{padding:4px 12px 4px 0;border:0;border-bottom:1px solid var(--faint);border-radius:0;color:inherit;font-size:12px;text-align:left;vertical-align:top}.md th{font-weight:600}.md pre:focus-visible,.md-table:focus-visible{outline:2px solid var(--accent);outline-offset:-1px}
.chat-msg.error{background:var(--warn-bg);color:var(--warn-ink)}
.chat-msg.tool{display:flex;align-items:center;gap:6px;padding:4px 8px;border-radius:7px;background:transparent;color:var(--mute);font:11px/15px var(--mono)}
.chat-msg.tool i{width:6px;height:6px;border-radius:50%;background:var(--ok);flex:none}
.chat-msg.tool[data-status=streaming] i{background:var(--accent);animation:dt-pulse 1s ease-in-out infinite}
.chat-msg.tool[data-status=error] i{background:var(--warn)}
.chat-msg.tool span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chat-typing{display:inline-flex;align-items:center;gap:6px;padding:4px 8px;color:var(--mute);font-size:12px}
.chat-typing .dots{display:inline-flex;gap:3px}
.chat-typing .dots i{width:4px;height:4px;border-radius:50%;background:var(--accent);animation:dt-pulse 1s ease-in-out infinite}
.chat-typing .dots i:nth-child(2){animation-delay:.18s}
.chat-typing .dots i:nth-child(3){animation-delay:.36s}
.ask{position:relative;display:flex;flex-direction:column;gap:10px;padding:14px;border-radius:12px;background:var(--field);flex:none}
.mention-pop{position:absolute;left:0;right:0;bottom:calc(100% + 6px);z-index:20;display:flex;flex-direction:column;gap:2px;max-height:220px;overflow:auto;padding:4px;border-radius:10px;background:var(--panel);box-shadow:0 2px 6px #14141e14,0 10px 28px #14141e29;border:1px solid var(--line)}.mention-pop[hidden]{display:none}
.mention-opt{all:unset;box-sizing:border-box;display:flex;align-items:baseline;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:7px;cursor:pointer;font-size:12px;color:var(--ink)}.mention-opt:hover,.mention-opt.active{background:var(--hover)}.mention-opt .m-name{font-weight:500;color:var(--accent-ink);white-space:nowrap}.mention-opt .m-file{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--mute2);font:11px var(--mono)}
.ask textarea{all:unset;box-sizing:border-box;width:100%;min-height:20px;max-height:160px;line-height:19px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--ink);field-sizing:content}.ask textarea::placeholder{color:var(--mute2)}
.ask:focus-within{box-shadow:0 0 0 2px var(--accent)}.ask textarea:focus-visible{outline:0}
.ask-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--mute)}
.ask-status{display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1}
.ask-status span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ask-status i{width:6px;height:6px;border-radius:50%;background:var(--faint);flex:none}
.ask-status[data-connected=true]{color:var(--ink2)}.ask-status[data-connected=true] i{background:var(--ok)}
.ask-status[data-busy=true] i{background:var(--accent);animation:dt-pulse 1s ease-in-out infinite}
.send{all:unset;box-sizing:border-box;width:26px;height:26px;border-radius:7px;background:var(--btn);color:var(--btn-ink);display:flex;align-items:center;justify-content:center;cursor:pointer;flex:none}.send:hover{background:var(--btn-hover)}
.send:disabled{opacity:.45;cursor:default}.send[hidden]{display:none}.send.stop{background:var(--accent-tint);color:var(--accent-ink)}.send.stop:hover{background:var(--hover)}
.ask-actions{display:inline-flex;align-items:center;gap:6px;flex:none}
.voice-btn{all:unset;box-sizing:border-box;width:26px;height:26px;border-radius:7px;border:1px solid var(--line);background:transparent;color:var(--mute);display:flex;align-items:center;justify-content:center;cursor:pointer;flex:none}
.voice-btn:hover{color:var(--ink);border-color:var(--line2)}
.voice-btn[aria-pressed="true"]{color:var(--accent-ink);border-color:var(--accent);background:var(--accent-soft)}
button.ask-status{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%;margin:-4px auto -4px -8px;padding:5px 8px;border-radius:7px;cursor:pointer}button.ask-status:hover{background:#14141e0d;color:var(--ink)}html[data-ui=dark] button.ask-status:hover{background:#ffffff14}button.ask-status .chev{flex:none}
.ask-card{display:flex;flex-direction:column;gap:6px;padding:12px;background:var(--field);white-space:normal}.ask-card p{margin:0}.ask-title{font-weight:600}.ask-what{font:12px/17px var(--mono);color:var(--ink2);overflow-wrap:anywhere;max-height:120px;overflow:auto}
.ask-diff{margin:2px 0 0;padding:8px 0;max-height:220px;overflow:auto;border-radius:8px;background:var(--panel);font:11px/16px var(--mono);overflow-wrap:normal}.ask-diff span{display:block;width:max-content;min-width:100%;box-sizing:border-box;padding:0 10px;white-space:pre}.ask-diff .add{background:#16a34a1f}.ask-diff .del{background:#dc26261c}
.ask-btns{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}.allow-btn{all:unset;box-sizing:border-box;padding:5px 12px;border-radius:7px;background:var(--btn);color:var(--btn-ink);font-size:12px;font-weight:500;cursor:pointer}.allow-btn:hover{background:var(--btn-hover)}.ask-btns button:disabled{opacity:.45;cursor:default}
.ask-hint{font-size:12px;color:var(--mute)}.ask-card:not([data-answer=waiting]){padding:4px 8px;gap:2px;background:none;color:var(--mute)}.ask-card:not([data-answer=waiting]) :is(.ask-title,.ask-what){font-weight:400;color:inherit}.ask-card summary{cursor:pointer;font-size:12px}
.mode{display:flex;gap:2px;flex:none}.mode[hidden]{display:none}.mode button{all:unset;box-sizing:border-box;padding:4px 8px;border-radius:6px;font-weight:500;color:var(--mute);cursor:pointer}.mode button:hover:not([aria-pressed=true]){background:var(--hover);color:var(--ink)}.mode button:focus-visible{outline:2px solid var(--accent);outline-offset:-1px}.mode button[aria-pressed=true]{background:var(--accent-tint);color:var(--accent-ink)}
.chat-msg.note-line{padding:2px 8px;color:var(--mute)}
.chat-msg.changes{display:flex;flex-wrap:wrap;align-items:flex-start;gap:4px 8px;padding:4px 8px;color:var(--mute);white-space:normal}.chat-msg.changes details{flex:1;min-width:0}.chat-msg.changes summary{cursor:pointer;padding:5px 0;border-radius:6px}.chat-msg.changes ul{margin:0;padding:0 0 4px 14px;list-style:none;font:11px/16px var(--mono)}.chat-msg.changes p{flex-basis:100%;margin:0}.chat-msg.changes .ghost-btn{flex:none}
.agents{position:fixed;z-index:5;box-sizing:border-box;display:flex;flex-direction:column;gap:10px;min-width:260px;padding:12px;overflow:auto;border-radius:12px;background:var(--panel);box-shadow:0 4px 24px #0003,0 0 0 1px #0000000f;font-size:13px}.agents[hidden]{display:none}
.agents button{all:unset;box-sizing:border-box;border-radius:7px;font-size:12px;font-weight:500;color:var(--mute);cursor:pointer}.agents button:hover{background:var(--hover);color:var(--ink)}.agents button[aria-pressed=true]{background:var(--accent-tint);color:var(--accent-ink)}.agents button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.agent-tabs,.efforts{display:flex;flex-wrap:wrap;gap:4px;flex:none}.agent-tabs button,.efforts button{padding:5px 10px}
.agents input{all:unset;box-sizing:border-box;flex:none;width:100%;padding:7px 10px;border-radius:8px;background:var(--field);color:var(--ink)}.agents input::placeholder{color:var(--mute2)}.agents input:focus-visible{outline:2px solid var(--accent);outline-offset:-1px}
.opts{position:relative;display:flex;flex-direction:column;gap:1px;min-height:72px;max-height:216px;overflow:auto}.agents .opt{display:flex;align-items:center;justify-content:space-between;gap:8px;flex:none;padding:7px 10px;font-size:13px;font-weight:400;color:var(--ink)}.opt span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.opt svg{flex:none}
.agents h4{margin:2px 0 -4px;font-size:12px;font-weight:500;color:var(--mute2)}.agent-error{margin:0;padding:10px 12px;border-radius:8px;background:var(--warn-bg);color:var(--warn-ink);line-height:18px;overflow-wrap:anywhere}
.agent-state{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-radius:8px;background:var(--field);font-size:12px;color:var(--mute)}.agent-state strong{font-weight:500;color:var(--ink);display:inline-flex;align-items:center;gap:6px}.agent-state i{width:6px;height:6px;border-radius:50%;background:var(--faint);flex:none}.agent-state[data-ok=true] i{background:var(--ok)}.agent-state[data-warn=true] i{background:var(--warn)}
.agent-auth{border-top:1px solid var(--line);padding-top:10px;display:flex;flex-direction:column;gap:8px}.agent-auth-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--mute)}.agent-auth-head strong{font-weight:500;color:var(--ink2)}.agent-auth-actions{display:flex;align-items:center;gap:6px}
.agent-auth select{all:unset;box-sizing:border-box;width:100%;padding:7px 10px;border-radius:8px;background:var(--field);color:var(--ink);font-size:12px}.agent-auth select:focus-visible{outline:2px solid var(--accent);outline-offset:-1px}
.agent-auth-form{display:flex;flex-direction:column;gap:6px}.agent-auth-form label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:var(--mute)}.agent-auth-form .agent-auth-hint{font-size:11px;color:var(--mute2);margin:0}.agent-auth-form .agent-auth-hint a{color:var(--accent-ink)}
.agents button.agent-save{padding:6px 12px;background:var(--btn);color:var(--btn-ink);font-weight:500}.agents button.agent-save:hover{background:var(--btn-hover)}.agents button.agent-save:disabled{opacity:.5;cursor:default}
.agents button.agent-link{padding:4px 8px;color:var(--ink2)}.agents button.agent-link.danger{color:var(--warn-ink)}
.setup-backdrop{position:fixed;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;padding:24px;background:#0b0b1080;backdrop-filter:blur(6px)}.setup-backdrop[hidden]{display:none}
.setup-card{box-sizing:border-box;width:min(520px,100%);max-height:calc(100vh - 48px);overflow:auto;display:flex;flex-direction:column;gap:16px;padding:24px;border-radius:16px;background:var(--panel);color:var(--ink);box-shadow:0 20px 60px #0005,0 0 0 1px var(--line)}
.setup-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.setup-brand{display:inline-flex;align-items:center;gap:8px;font-weight:600;font-size:13px;color:var(--ink2);margin-bottom:6px}.setup-head h2{margin:0;font-size:20px;line-height:26px;font-weight:600;letter-spacing:-.02em}.setup-head p{margin:4px 0 0;font-size:13px;line-height:19px;color:var(--mute)}
.setup-close{all:unset;box-sizing:border-box;width:28px;height:28px;border-radius:8px;display:flex;align-items:center;justify-content:center;color:var(--mute);cursor:pointer;flex:none}.setup-close:hover{background:var(--hover);color:var(--ink)}
.setup-section{display:flex;flex-direction:column;gap:8px}.setup-section h3{margin:0;font-size:12px;font-weight:600;color:var(--mute2);text-transform:uppercase;letter-spacing:.04em}
.setup-agents{display:flex;flex-direction:column;gap:6px}.setup-agent-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;border-radius:10px;background:var(--field);font-size:13px}.setup-agent-row strong{font-weight:500;display:inline-flex;align-items:center;gap:7px}.setup-agent-row i{width:7px;height:7px;border-radius:50%;background:var(--ok);flex:none}.setup-agent-row[data-state=none] i{background:var(--faint)}.setup-agent-meta{color:var(--mute);font-size:12px}
.setup-providers{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:6px}.setup-providers button{all:unset;box-sizing:border-box;padding:9px 11px;border-radius:10px;border:1px solid var(--line);background:transparent;color:var(--ink2);font-size:12px;font-weight:500;cursor:pointer;display:flex;flex-direction:column;gap:2px}.setup-providers button:hover{border-color:var(--line2);background:var(--hover);color:var(--ink)}.setup-providers button[aria-pressed=true]{border-color:var(--accent);background:var(--accent-tint);color:var(--accent-ink)}.setup-providers button small{font-size:11px;font-weight:400;color:var(--mute)}
.setup-form{display:flex;flex-direction:column;gap:10px}.setup-form label{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:500;color:var(--ink2)}.setup-form input{all:unset;box-sizing:border-box;width:100%;padding:9px 12px;border-radius:9px;background:var(--field);color:var(--ink);font-size:13px;font-weight:400}.setup-form input::placeholder{color:var(--mute2)}.setup-form input:focus-visible{outline:2px solid var(--accent);outline-offset:-1px}
.setup-hint{margin:0;font-size:12px;color:var(--mute)}.setup-hint a{color:var(--accent-ink);text-underline-offset:2px}
.setup-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:12px;border-top:1px solid var(--line)}.setup-foot-actions{display:flex;align-items:center;gap:8px}
.setup-steps{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:0;padding:0;list-style:none}.setup-step{display:flex;align-items:center;gap:6px;padding:6px 8px;border-radius:8px;background:var(--field);font-size:11px;font-weight:500;color:var(--mute2)}.setup-step b{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;background:var(--panel);color:var(--mute);font-size:11px;flex:none}.setup-step[data-state=active]{background:var(--accent-tint);color:var(--accent-ink)}.setup-step[data-state=active] b{background:var(--accent);color:#fff}.setup-step[data-state=done]{color:var(--ink2)}.setup-step[data-state=done] b{background:var(--ok);color:#fff}
.setup-models{display:flex;flex-direction:column;gap:2px;max-height:180px;overflow:auto;padding:4px;border-radius:9px;background:var(--field)}.setup-model-opt{all:unset;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:7px;font-size:12px;color:var(--ink);cursor:pointer}.setup-model-opt:hover{background:var(--hover)}.setup-model-opt[aria-pressed=true]{background:var(--accent-tint);color:var(--accent-ink);font-weight:500}.setup-model-opt span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.setup-ok{padding:12px 14px;border-radius:10px;background:#16a34a1a;color:var(--ink);font-size:13px;line-height:19px}.setup-ok strong{display:block;color:var(--ok);margin-bottom:2px}
.setup-check{padding:14px;border-radius:10px;background:var(--field);font-size:13px;color:var(--mute);display:flex;align-items:center;gap:8px}
.tweak{border-top:1px solid var(--line);padding-top:12px;flex:none}.tweak>summary{display:flex;align-items:center;gap:8px;cursor:pointer;list-style:none;font-weight:500;color:var(--mute);border-radius:6px}.tweak>summary::-webkit-details-marker{display:none}
.tweak>summary::before{content:"";width:0;height:0;border-style:solid;border-width:4px 0 4px 6px;border-color:transparent transparent transparent var(--mute2);transition:transform var(--m-small) var(--ease)}.tweak[open]>summary::before{transform:rotate(90deg)}
.tweak>summary span:first-child{flex:1}.tweak>summary .dim{font-weight:400;font-size:12px;color:var(--faint)}.tweak>summary:hover{color:var(--ink)}
.tweak-body{padding-top:8px}.tweak-body h4{font-size:12px;font-weight:500;color:var(--mute2);margin:14px 0 4px}
.field{display:grid;grid-template-columns:84px 1fr;gap:8px;align-items:center;padding:4px 0}
.field>span{color:var(--mute);font-size:12px}
.field input[type=text],.field input[type=number],.field select{font:inherit;width:100%;border:0;border-radius:6px;padding:5px 7px;background:var(--field);color:inherit;min-width:0}
.field input:focus,.field select:focus{outline:2px solid var(--accent);outline-offset:-1px}
.slider{display:grid;grid-template-columns:1fr 56px;gap:6px;align-items:center}.slider input[type=range]{width:100%;accent-color:var(--accent)}
.chips{display:flex;flex-wrap:wrap;gap:4px}.chips label{display:inline-flex}.chips input{position:absolute;opacity:0;pointer-events:none}
.chips span,.chip{padding:3px 8px;border-radius:999px;background:var(--field);font-size:12px;cursor:pointer}.chip{cursor:default}.chips input:checked+span{background:var(--accent-tint);color:var(--accent-ink);font-weight:500}.chips input:focus-visible+span{outline:2px solid var(--accent)}
.color{display:grid;grid-template-columns:28px 1fr;gap:6px}.color input[type=color]{width:28px;height:28px;padding:0;border:0;border-radius:6px;background:none}
.switch{display:flex;gap:8px;align-items:center;padding:6px 0;font-size:12px;cursor:pointer}
.note{color:var(--mute);font-size:12px;line-height:1.5;margin:4px 0}.note code{font-size:11px;word-break:break-all}.bad{color:var(--warn-ink)}
.more-fields{margin-top:8px}.more-fields summary{cursor:pointer;font-size:12px;color:var(--mute2);padding:4px 0}
.facts{display:grid;grid-template-columns:64px 1fr;gap:6px 8px;margin:0}.facts dt{color:var(--mute)}.facts dd{margin:0;display:flex;gap:6px;align-items:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dot{width:12px;height:12px;border-radius:3px;box-shadow:inset 0 0 0 1px #0002;flex:none}
.ins-sec h3+.facts{margin-top:2px}.ins-sec .facts+h3{margin-top:6px}
.swatches{display:grid;grid-template-columns:repeat(4,1fr);gap:10px 8px}.sw{display:grid;gap:4px;font-size:11px;color:var(--mute);line-height:1.2}.sw span{height:32px;border-radius:6px;box-shadow:inset 0 0 0 1px #0000001a}.sw code{font-family:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.inspector .hint{margin:0}.comments{display:flex;flex-direction:column;gap:2px}
.citem{all:unset;box-sizing:border-box;display:grid;gap:2px;width:100%;padding:6px 8px;border-radius:7px;cursor:pointer}.citem:hover{background:var(--hover)}.citem .who{font-size:12px;color:var(--mute2)}.citem.resolved .what{text-decoration:line-through;color:var(--mute2)}
.row-ctl{display:flex;align-items:center;gap:6px}
details.sub summary{cursor:pointer;color:var(--mute);font-size:12px;padding:2px 0}
.keys{display:grid;grid-template-columns:1fr auto;gap:6px 8px;margin:8px 0 0;font-size:12px}.keys dt{color:var(--mute)}.keys dd{margin:0;text-align:right}
.btn{all:unset;box-sizing:border-box;padding:6px 12px;border-radius:7px;background:var(--field);font-weight:500;cursor:pointer}.btn:hover{background:var(--hover)}
.primary,.btn.primary{background:var(--btn);color:var(--btn-ink)}.btn.primary:hover{background:var(--btn-hover)}
.pop{position:absolute;z-index:4;width:340px;background:var(--panel);border-radius:12px;box-shadow:0 4px 24px #0003,0 0 0 1px #0000000f;padding:12px;font-size:13px}
.pop[hidden]{display:none}.pop textarea{width:100%;min-height:64px;font:inherit;border:0;border-radius:8px;padding:8px;background:var(--field);color:inherit;resize:vertical}
.pop .btn{white-space:nowrap}.pop .row{display:flex;gap:6px;justify-content:flex-end;margin-top:8px}.pop .msg{margin:0 0 8px}.pop .msg b{font-size:12px;font-weight:500;color:var(--mute2);display:block}
.menu{position:fixed;z-index:5;min-width:190px;background:#1e1e24;color:#fff;border-radius:10px;padding:4px;box-shadow:0 6px 24px #0005}.menu[hidden]{display:none}
.menu button{all:unset;box-sizing:border-box;display:block;width:100%;padding:7px 10px;border-radius:6px;cursor:pointer;font-size:13px}.menu button:hover,.menu button:focus-visible{background:#ffffff1f;outline:0}
#toast{position:fixed;z-index:6;left:50%;bottom:84px;transform:translateX(-50%);background:#b42318;color:#fff;padding:8px 14px;border-radius:8px;font-size:13px;box-shadow:0 6px 24px #0004}#toast.ok{background:#16161d}#toast[hidden]{display:none}
.frame[hidden]{display:none}
.err{color:var(--warn-ink)}
html[data-ui=dark] .frame-body{color:#16161d}.frame.app[data-mode=dark] .frame-body{color:#e6e6e9;background:#0b0b0d}iframe.live-frame{color-scheme:light}.frame.app[data-mode=dark] iframe.live-frame{color-scheme:dark}
.ins-preview-controls{display:flex;flex-direction:column;gap:8px}.seg-full{display:flex;width:100%}.seg-full button{flex:1;text-align:center}
html[data-ui=dark] .slash{color:#4a4a52}html[data-ui=dark] .seg button[aria-pressed=true]{background:#3a3a43}html[data-ui=dark] .avatar{background:#15803d33;color:#86efac}
html[data-ui=dark] .ghost-btn:hover{background:#ffffff12}
${BRAND_PAGE_CSS}
</style><style>
:root{--dt-font-family:${t.theme.fontFamily};--dt-radius:${t.radius}px}
${componentCss}
</style></head><body data-live="${options.live ? "true" : "false"}" data-view="${initialView}">
<header class="bar"><button class="icon-btn" data-canvas-only data-action="toggle-side" aria-pressed="true" aria-label="Frames panel" title="Frames panel ([)">${ICON_LEFT_PANEL}</button><span class="brand"><span class="logo" aria-hidden="true"><i></i><i></i></span>Diatomic</span>${projectLabel}<div class="seg" role="group" aria-label="Workspace view"><button type="button" data-view="canvas" aria-pressed="${initialView === "canvas" ? "true" : "false"}">Canvas</button><button type="button" data-view="brand" aria-pressed="${initialView === "brand" ? "true" : "false"}">Brand</button></div><span id="agent" class="agent-pill" role="status" hidden><i></i><span>Agent editing</span></span><span class="sep"></span>
<div class="actions"><div class="zoom" data-canvas-only><button data-action="zoom-out" title="Zoom out (-)" aria-label="Zoom out">−</button><button id="zoom-level" data-action="zoom-100" title="Zoom to 100% (⇧0)">100%</button><button data-action="zoom-in" title="Zoom in (+)" aria-label="Zoom in">+</button></div><button class="icon-btn ui-theme" data-action="ui-theme" aria-pressed="false" aria-label="Dark interface" title="Dark interface"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 1.7a6.3 6.3 0 0 1 0 12.6z" fill="currentColor"/></svg></button><button class="text-btn" data-canvas-only data-action="pick" aria-pressed="false" title="Select a component inside a frame (V)">Select</button><button class="text-btn" data-canvas-only data-action="comment" aria-pressed="false" title="Comment (C)">Comment</button><button class="text-btn" data-canvas-only data-action="draw" aria-pressed="false" title="Draw on a frame (D)">Draw</button><button class="dark-btn" data-action="export-menu" aria-haspopup="menu">Export</button></div></header>
<aside class="side" id="side" aria-label="Frames">${side}</aside>
<main class="canvas opening" id="canvas" aria-label="Canvas"><div class="opening-screen" id="opening" role="status"><span class="opening-mark" aria-hidden="true"><i></i><i></i></span><span>${options.projectName ? `Opening ${escapeHtml(options.projectName)}` : "Opening the canvas"}</span></div><div class="world" id="world" inert>${appFrames}${frames}</div>
<div class="hint-pill" id="panels-hint" role="status" hidden>Panels hidden · <kbd>[</kbd> frames · <kbd>]</kbd> component or chat</div>
<div class="stepper" id="stepper"><button data-action="prev" aria-label="Previous frame" title="Previous frame (←)">${ICON_PREV}</button><span id="step-pos" aria-live="polite"></span><button data-action="next" aria-label="Next frame" title="Next frame (→)">${ICON_NEXT}</button><i aria-hidden="true"></i><button id="open-toggle" data-action="show-all">All frames</button></div>
<div class="pop" id="composer" hidden><p class="pop-on" id="composer-on" hidden></p><textarea aria-label="Comment" placeholder="Add a comment"></textarea><div class="row"><button class="btn" data-action="cancel-comment">Cancel</button><button class="btn" data-action="send-draft" title="Save it and start a new chat with it (⌘↵)">Send to AI</button><button class="btn primary" data-action="post-comment">Comment</button></div></div>
<div class="pop" id="thread" hidden></div>
<div class="pick-bar" id="pick-bar" role="toolbar" aria-label="Selected component" hidden><span id="pick-name"></span><button type="button" data-action="pick-parent" title="Select what this is inside">Parent</button><i aria-hidden="true"></i><button type="button" data-action="pick-comment">Comment</button><button type="button" data-action="pick-ask">Ask</button><button type="button" data-action="pick-clear" aria-label="Clear selection" title="Clear selection (Esc)">✕</button></div>
<div class="draw-bar" id="draw-bar" role="toolbar" aria-label="Draw on frame" hidden><button type="button" class="draw-swatch" data-action="draw-color" data-color="#ef4444" aria-pressed="true" aria-label="Red" style="background:#ef4444"></button><button type="button" class="draw-swatch" data-action="draw-color" data-color="#3b82f6" aria-pressed="false" aria-label="Blue" style="background:#3b82f6"></button><button type="button" class="draw-swatch" data-action="draw-color" data-color="#f59e0b" aria-pressed="false" aria-label="Amber" style="background:#f59e0b"></button><button type="button" class="draw-swatch" data-action="draw-color" data-color="#10b981" aria-pressed="false" aria-label="Green" style="background:#10b981"></button><i aria-hidden="true"></i><input class="draw-note" id="draw-note" type="text" placeholder="Note for AI (optional)" aria-label="Drawing note" /><button type="button" data-action="draw-undo">Undo</button><button type="button" data-action="draw-clear">Clear</button><button type="button" class="primary" data-action="draw-ask" title="Save drawing and ask AI">Ask</button><button type="button" data-action="draw-save">Save</button><button type="button" data-action="draw-done" aria-label="Exit draw mode" title="Exit draw mode (Esc)">Done</button></div>
<div class="menu" id="menu" role="menu" hidden></div></main>
<div class="agents" id="agents" role="dialog" aria-label="Agent, model and effort" hidden></div>
<div class="setup-backdrop" id="setup-screen" role="dialog" aria-modal="true" aria-labelledby="setup-title" hidden></div>
<main class="brand-page" id="brand-page" aria-label="Brand &amp; Design System">${brandPage}</main>
<aside class="dock inspector" id="inspector" aria-label="Component"></aside>
<aside class="dock ask-panel" id="ask-panel" aria-label="Ask your agent"></aside>
<nav class="rail" id="rail" aria-label="Side panels"><button type="button" class="icon-btn" data-dock="component" aria-controls="inspector" aria-expanded="false" aria-label="Component" title="Component">${ICON_COMPONENT}</button><button type="button" class="icon-btn" data-dock="ask" aria-controls="ask-panel" aria-expanded="false" aria-label="Ask your agent" title="Ask your agent">${ICON_ASK}<i aria-hidden="true"></i></button></nav>
<template id="overview">${overview}</template>
<script type="application/json" id="layout-data">${data}</script>
<script>${CANVAS_SCRIPT}</script>
</body></html>`;
}

/** The variant props as written in the project, for imported components. */
function sourceProps(spec: NormalizedSpec): string {
  const props = spec.source?.props;
  if (!props || Object.keys(props).length === 0) return "";
  return ` · ${Object.entries(props)
    .map(
      ([p, values]) =>
        `<code>${escapeHtml(p)}</code>: ${values.map((v) => escapeHtml(v)).join(", ")}`,
    )
    .join(" · ")}`;
}
