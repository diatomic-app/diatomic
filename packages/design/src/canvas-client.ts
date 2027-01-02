import { chatMarkdown } from "./chat-markdown.js";

/**
 * The preview page's browser script: a pannable, zoomable canvas of component frames, a sidebar
 * navigator, frame dragging saved to diatomic/layout.json, and live reload that keeps the view.
 *
 * Plain ES2020 in a string, so the page needs no build step or bundle. Apart from the chat's
 * Markdown, which is put in from its own source, it contains no backticks and no "${", so it can
 * live in a template literal safely.
 */
export const CANVAS_SCRIPT = String.raw`(() => {
  const chatMarkdown = ${chatMarkdown.toString()};
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const canvas = $("#canvas");
  const world = $("#world");
  const GAP = 120, MIN_Z = 0.1, MAX_Z = 4;
  let data = JSON.parse($("#layout-data").textContent);
  let layout = data.layout;
  let comments = data.comments;
  if (!layout.expanded) layout.expanded = [];
  if (!layout.alone) layout.alone = [];
  let commenting = false;
  // The Select tool is on, what it's over, and the component or element picked inside a frame.
  let picking = false;
  // The Draw tool is on, active/draft strokes, and saved drawings from /api/drawings.
  let drawing = false;
  let drawColor = "#ef4444";
  let drawStroke = null;
  let draftStrokes = [];
  let draftDrawingSlug = "";
  let draftDrawingSize = { width: 0, height: 0 };
  let drawings = [];
  let selections = [];
  let frameIndex = new Map();
  let viewSaveTimer = 0;
  let hover = null;
  let pick = null;
  let draft = null;
  let openThread = "";
  let view = JSON.parse(sessionStorage.getItem("dt-view") || "null");
  // Until the person pans or zooms, keep everything in view as frames load and grow.
  let autoFit = !view;
  let selected = sessionStorage.getItem("dt-selected") || "";
  let spaceDown = false;
  let drag = null;
  let pending = false;

  function apply() {
    world.style.transform = "translate(" + view.x + "px," + view.y + "px) scale(" + view.z + ")";
    // Frame names and comment pins stay the same size on screen, like in Figma.
    // Cap inverse scale at 3 so a 28px title (max 84px in world space) never overlaps the row above.
    world.style.setProperty("--inv", String(Math.min(3, 1 / view.z)));
    const step = 20 * view.z;
    placePickBar();
    canvas.style.backgroundSize = step + "px " + step + "px";
    canvas.style.backgroundPosition = view.x + "px " + view.y + "px";
    const zoom = $("#zoom-level");
    if (zoom) zoom.textContent = Math.round(view.z * 100) + "%";
    clearTimeout(viewSaveTimer);
    viewSaveTimer = setTimeout(() => {
      try { sessionStorage.setItem("dt-view", JSON.stringify(view)); } catch {}
    }, 150);
  }

  // ---- Opening screen ------------------------------------------------------------------------
  // The page starts with its mark over the canvas and the frames hidden. They appear together,
  // already placed and at their real size, once every open frame has rendered. A slow or stuck
  // one holds the rest up for a moment at most, and never keeps the canvas closed.
  const OPEN_REST_MS = 1000, OPEN_MAX_MS = 2500;
  let opening = true;
  let openingTimer = 0;
  let openingBy = 0;
  function waitToOpen(ms) {
    const by = Date.now() + ms;
    if (openingBy && openingBy <= by) return;
    openingBy = by;
    clearTimeout(openingTimer);
    openingTimer = setTimeout(reveal, ms);
  }
  // Called whenever the open frames have been laid out.
  function checkOpening() {
    // Frames don't load behind the Brand page, so the wait starts on the canvas.
    if (!opening || document.body.dataset.view === "brand") return;
    const live = frames().filter((f) => f.querySelector("iframe.live-frame"));
    const ready = live.filter((f) => liveSized.has(f.dataset.slug));
    if (ready.length === live.length) reveal();
    else waitToOpen(ready.length ? OPEN_REST_MS : OPEN_MAX_MS);
  }
  function reveal() {
    if (!opening) return;
    opening = false;
    clearTimeout(openingTimer);
    canvas.classList.remove("opening");
    world.inert = false;
  }

  // ---- Open frames ---------------------------------------------------------------------------
  // The canvas shows the project's components and pages you're working on, not all of them: by
  // default the most recently changed one. Opening one from the sidebar, or the agent editing
  // it, adds it; "Hide frame" takes it away. Kept per project in this browser. A frame's iframe
  // only loads once it's open. Components designed in Diatomic always show.
  const OPEN_KEY = "dt-open:" + (data.project || "");
  let open = new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || "null") || (data.recent || []).slice(0, 1));
  function saveOpen() { localStorage.setItem(OPEN_KEY, JSON.stringify(Array.from(open))); }
  function isShown(f) { return !f.classList.contains("app") || data.showAll || open.has(f.dataset.slug); }
  function rebuildFrameIndex() {
    frameIndex = new Map();
    for (const f of $$(".frame")) frameIndex.set(f.dataset.slug, f);
  }
  function allFrames() { return frameIndex.size ? Array.from(frameIndex.values()) : $$(".frame"); }
  function frames() { return allFrames().filter(isShown); }
  function markFrameLoading(f) {
    if (!f || !f.classList.contains("app") || liveSized.has(f.dataset.slug)) return;
    f.dataset.loading = "true";
    clearTimeout(f._loadTimer);
    f._loadTimer = setTimeout(() => { delete f.dataset.loading; }, 6000);
  }
  function clearFrameLoading(f) {
    if (!f) return;
    clearTimeout(f._loadTimer);
    f._loadTimer = 0;
    delete f.dataset.loading;
  }
  function applyOpen() {
    for (const f of allFrames()) {
      const shown = isShown(f);
      f.hidden = !shown;
      if (f.classList.contains("app")) {
        f.dataset.mode = frameMode(f.dataset.slug);
        f.dataset.device = frameDevice(f.dataset.slug);
      }
      const waiting = shown && f.querySelector("template[data-live]");
      if (waiting) waiting.replaceWith(waiting.content);
      const iframe = f.querySelector("iframe.live-frame");
      if (shown && iframe && !iframe.getAttribute("src") && iframe.dataset.src) {
        if (!iframe.dataset.modeBound) {
          iframe.dataset.modeBound = "1";
          bindLoad(f, iframe);
        }
        markFrameLoading(f);
        iframe.setAttribute("src", iframe.dataset.src);
      }
    }
    for (const b of $$("[data-select]")) {
      const f = allFrames().find((x) => x.dataset.slug === b.dataset.select);
      b.classList.toggle("closed", !!f && !isShown(f));
    }
    // One button: show everything, or go back to only the selected frame.
    const app = allFrames().filter((f) => f.classList.contains("app"));
    const t = $("#open-toggle");
    const all = data.showAll || app.every(isShown);
    if (t) {
      t.hidden = !app.length;
      t.dataset.action = all ? "show-selected" : "show-all";
      t.textContent = all ? "Only this frame" : "All frames";
      t.title = all ? "Show only the selected frame" : "Show all " + app.length + " frames from your project";
    }
    updateStepper();
  }
  // Once a frame's document loads, tell it which mode and device to show.
  function bindLoad(f, iframe) {
    iframe.addEventListener("load", () => {
      sendMode(f, iframe);
      if (f.dataset.kind === "page" || frameDevice(f.dataset.slug) !== "desktop") sendDevice(f, iframe);
    });
  }
  // Frames asked for before the page has them: a component that was just created.
  let arriving = [];
  let focusArriving = "";
  function openArrived() {
    const here = arriving.filter((slug) => allFrames().some((f) => f.dataset.slug === slug));
    if (!here.length) return;
    arriving = arriving.filter((slug) => here.indexOf(slug) < 0);
    openFrames(here);
    markEditing(here, "New", 3000);
    if (focusArriving && here.indexOf(focusArriving) >= 0) {
      const target = focusArriving;
      focusArriving = "";
      select(target, true);
      return;
    }
    // Bring them into view next to what was open.
    autoFit = true;
    fit(frames(), 1, true);
  }
  function openFrames(slugs) {
    let changed = false;
    for (const slug of slugs || []) {
      const f = allFrames().find((x) => x.dataset.slug === slug);
      if (!f && arriving.indexOf(slug) < 0) arriving.push(slug);
      if (f && f.classList.contains("app") && !open.has(slug)) { open.add(slug); changed = true; }
    }
    if (!changed) return;
    saveOpen(); applyOpen(); place(true);
  }
  function hideFrame(slug) {
    open.delete(slug); data.showAll = false; saveOpen(); applyOpen(); place(true);
    if (selected === slug) select("");
  }
  function pos(f) { return { x: parseFloat(f.style.left) || 0, y: parseFloat(f.style.top) || 0 }; }

  // Frames with a saved position go there; the rest flow by the chosen arrangement. Any frames
  // that collide (for example, after a live frame grows) are nudged clear so none overlap.
  let lastDragged = "";
  function place(ease) {
    const from = ease && !calm() ? new Map(frames().map((f) => [f, pos(f)])) : null;
    let x = 0, y = 0, rowH = 0, cx = 0, cy = 0;
    // Rows as wide as makes the whole grid about the canvas's shape, so Fit shows it large.
    const r = canvas.getBoundingClientRect();
    let area = 0;
    for (const f of frames()) area += (f.offsetWidth + GAP) * (f.offsetHeight + GAP);
    const MAX_ROW = Math.max(900, Math.sqrt(area * (r.width / Math.max(1, r.height))) * 1.05);
    for (const f of frames()) {
      const p = layout.frames[f.dataset.slug];
      if (p) { f.style.left = p.x + "px"; f.style.top = p.y + "px"; continue; }
      const w = f.offsetWidth, h = f.offsetHeight;
      let q;
      if (layout.arrange === "row") { q = { x: cx, y: 0 }; cx += w + GAP; }
      else if (layout.arrange === "column") { q = { x: 0, y: cy }; cy += h + GAP; }
      else {
        if (x > 0 && x + w > MAX_ROW) { x = 0; y += rowH + GAP; rowH = 0; }
        q = { x: x, y: y }; x += w + GAP; rowH = Math.max(rowH, h);
      }
      f.style.left = q.x + "px"; f.style.top = q.y + "px";
    }
    const ordered = frames().slice().sort((a, b) => {
      if (a.dataset.slug === lastDragged) return -1;
      if (b.dataset.slug === lastDragged) return 1;
      const ap = layout.frames[a.dataset.slug] ? 0 : 1;
      const bp = layout.frames[b.dataset.slug] ? 0 : 1;
      return ap - bp;
    });
    const placed = [];
    for (const f of ordered) {
      let x0 = parseFloat(f.style.left) || 0;
      let y0 = parseFloat(f.style.top) || 0;
      const w0 = f.offsetWidth, h0 = f.offsetHeight;
      for (let pass = 0; pass < 24; pass++) {
        let hit = null;
        for (const b of placed) {
          if (x0 < b.x + b.w + 24 && x0 + w0 + 24 > b.x && y0 < b.y + b.h + 48 && y0 + h0 + 48 > b.y) {
            hit = b;
            break;
          }
        }
        if (!hit) break;
        if (x0 > hit.x + 10 && layout.arrange !== "column") x0 = hit.x + hit.w + GAP;
        else y0 = hit.y + hit.h + GAP;
      }
      f.style.left = x0 + "px";
      f.style.top = y0 + "px";
      placed.push({ x: x0, y: y0, w: w0, h: h0 });
    }
    followFocus();
    if (!from) return;
    for (const [f, p] of from) {
      const q = pos(f);
      const dx = p.x - q.x, dy = p.y - q.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      f.animate(
        [{ transform: "translate(" + dx + "px," + dy + "px)" }, { transform: "none" }],
        { duration: FRAME_MS, easing: EASE },
      );
    }
  }

  // Frames that load late push the others along. Move the view with the focused one, so it stays
  // where the person is looking.
  function followFocus() {
    const f = recentFocus && frames().find((x) => x.dataset.slug === recentFocus);
    if (!f) return;
    const was = focusPos, now = pos(f);
    focusPos = now;
    if (!was || !view || autoFit || drag) return;
    if (Math.abs(now.x - was.x) < 1 && Math.abs(now.y - was.y) < 1) return;
    glide({ z: view.z, x: view.x - (now.x - was.x) * view.z, y: view.y - (now.y - was.y) * view.z });
  }
  function clearFocus() {
    focusAfterResize = "";
    recentFocus = "";
    pendingRefitSlug = "";
    focusPos = null;
    clearTimeout(focusTimer);
  }

  function bounds(list) {
    if (!list.length) return { x: 0, y: 0, w: 800, h: 600 };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const f of list) {
      const p = pos(f);
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y - 40);
      x1 = Math.max(x1, p.x + f.offsetWidth); y1 = Math.max(y1, p.y + f.offsetHeight);
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  function fit(list, maxZ, smooth) {
    // Showing several frames is a new view, not the focused frame's.
    if (list.length > 1) clearFocus();
    const b = bounds(list);
    const r = canvas.getBoundingClientRect();
    const pad = 64;
    const z = Math.min(maxZ || 1, Math.max(MIN_Z, Math.min((r.width - pad * 2) / b.w, (r.height - pad * 2) / b.h)));
    const next = { z: z, x: (r.width - b.w * z) / 2 - b.x * z, y: (r.height - b.h * z) / 2 - b.y * z };
    if (smooth) glide(next);
    else { view = next; apply(); }
  }

  function zoomAt(factor, cx, cy, smooth) {
    autoFit = false;
    const z = Math.min(MAX_Z, Math.max(MIN_Z, view.z * factor));
    const k = z / view.z;
    const next = { z: z, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k };
    if (smooth) glide(next);
    else { view = next; apply(); }
  }

  function zoomCenter(factor) {
    const r = canvas.getBoundingClientRect();
    zoomAt(factor, r.width / 2, r.height / 2, true);
  }

  function select(slug, focus) {
    const changed = selected !== (slug || "");
    if (pick && pick.slug !== slug) clearPick();
    selected = slug || "";
    sessionStorage.setItem("dt-selected", selected);
    if (slug) openFrames([slug]);
    for (const f of allFrames()) f.classList.toggle("selected", f.dataset.slug === selected);
    for (const b of $$("[data-select]")) {
      const on = b.dataset.select === selected;
      b.setAttribute("aria-current", on ? "true" : "false");
      // The selected row stays in sight even when its group is folded.
      const li = b.closest("li");
      if (li) li.classList.toggle("current", on);
    }
    const f = allFrames().find((x) => x.dataset.slug === selected);
    const awaitingSize = !!(focus && f && f.classList.contains("app") && !liveSized.has(selected));
    if (focus && f) {
      clearFocus();
      recentFocus = selected;
      recentFocusAt = Date.now();
      focusPos = pos(f);
      autoFit = false;
      if (!awaitingSize) fit([f], 1, true);
      else {
        focusAfterResize = selected;
        // A lazy iframe far outside the view never loads, so its size would never come.
        const iframe = f.querySelector("iframe.live-frame");
        if (iframe) iframe.loading = "eager";
        // Go to a slow or broken frame anyway; it's fitted again once its size is known.
        focusTimer = setTimeout(() => {
          const waiting = focusAfterResize && !drag && frames().find((x) => x.dataset.slug === focusAfterResize);
          if (waiting) fit([waiting], 1, true);
        }, 500);
      }
    } else if (changed) clearFocus(); // A reload selects the same frame again and keeps its focus.
    updateStepper();
    renderInspector();
    if (changed && !calm()) $("#inspector").animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 120, easing: EASE });
  }
  function focusFrame(slug) {
    select(slug, true);
  }

  function save() {
    post("/api/layout", layout)
      .then((l) => { if (l) layout = l; })
      .catch(saveFailed);
  }

  function sendDraft() {
    const sent = submitDraft();
    if (sent) sent.then(sendComment);
  }
  function submitDraft() {
    const text = $("#composer textarea").value.trim();
    if (!draft || !text) return;
    return post("/api/comments", { slug: draft.slug, x: draft.x, y: draft.y, target: draft.target, text: text })
      .then((c) => { setCommenting(false); return c; })
      .catch(saveFailed);
  }

  // ---- Selecting inside a frame --------------------------------------------------------------
  // The Select tool, the Comment tool and a right-click find the component or element under the
  // pointer. A live frame is asked what's there (live/picker.ts); a component designed in
  // Diatomic is drawn in this page, so its variants are found here. Outlines are drawn here, so
  // they keep their weight at any zoom.
  function frameOf(slug) { return frameIndex.get(slug) || $$(".frame").find((f) => f.dataset.slug === slug) || null; }
  function liveWindow(frame) {
    const iframe = frame && frame.querySelector("iframe.live-frame:not(.incoming)");
    return iframe ? iframe.contentWindow : null;
  }
  function tellFrame(frame, msg) {
    const w = liveWindow(frame);
    if (w) w.postMessage(msg, "*");
    return !!w;
  }
  let knownNames = null;
  function startPicker(frame, iframe) {
    if (!knownNames) {
      knownNames = allFrames().filter((f) => f.classList.contains("app")).map((f) => f.dataset.name);
      for (const k of Object.keys(data.app || {})) knownNames = knownNames.concat(data.app[k].parts || []);
    }
    const send = (msg) => iframe.contentWindow && iframe.contentWindow.postMessage(msg, "*");
    send({ type: "diatomic:pick-start", name: frame.dataset.name, file: frame.dataset.file || "", known: knownNames });
    // A new build of the frame: find what was picked in it again.
    if (pick && pick.slug === frame.dataset.slug && pick.selector) send({ type: "diatomic:pick-find", selector: pick.selector, name: pick.rawName });
  }
  // What a frame says it found, with the file as the project knows it.
  function readPick(slug, raw) {
    if (!raw || !raw.rect) return null;
    const path = String(raw.file || "").replace(/\\/g, "/");
    const root = String(data.project || "").replace(/\\/g, "/");
    const name = String(raw.name || "").slice(0, 100);
    const apps = allFrames().filter((f) => f.classList.contains("app"));
    const byFile = path && apps.find((f) => f.dataset.file && (path === f.dataset.file || path.endsWith("/" + f.dataset.file)));
    const byName = !path && raw.kind === "component" && apps.find((f) => f.dataset.name === name);
    const known = byFile || byName;
    const n = (v) => (isFinite(v) ? Number(v) : 0);
    return {
      slug: slug,
      kind: raw.kind === "component" ? "component" : raw.kind === "variant" ? "variant" : "element",
      name: raw.kind === "component" && byFile ? byFile.dataset.name : name,
      rawName: name,
      file: known ? known.dataset.file : root && path.indexOf(root + "/") === 0 ? path.slice(root.length + 1) : path.slice(0, 300),
      line: raw.line > 0 ? Math.floor(raw.line) : 0,
      text: String(raw.text || "").slice(0, 100),
      selector: String(raw.selector || "").slice(0, 2000),
      rect: { x: n(raw.rect.x), y: n(raw.rect.y), w: n(raw.rect.width), h: n(raw.rect.height) },
    };
  }
  function pickName(p) { return p.kind === "element" ? p.name + (p.text ? " “" + p.text + "”" : "") : p.name; }
  function pickTarget(p) {
    return p ? { kind: p.kind === "element" ? "element" : "component", name: p.name, file: p.file, line: p.line, text: p.kind === "element" ? p.text : "" } : undefined;
  }
  // Ask what's at a point of the screen. how: hover, select, comment.
  function pickAt(frame, clientX, clientY, how, target) {
    const r = frame.querySelector(".frame-body").getBoundingClientRect();
    if (tellFrame(frame, { type: "diatomic:pick", how: how, x: (clientX - r.left) / view.z, y: (clientY - r.top) / view.z })) return;
    picked(frame, how, variantAt(frame, target));
  }
  function variantAt(frame, target) {
    const cell = target && target.closest && target.closest(".cell");
    if (!cell) return null;
    const el = (cell.firstElementChild || cell).getBoundingClientRect();
    const r = frame.querySelector(".frame-body").getBoundingClientRect();
    const parts = (cell.dataset.instance || "").split("/").filter((x) => x && x !== "default");
    return { kind: "variant", name: [frame.dataset.name].concat(parts).join(" · "),
      rect: { x: (el.left - r.left) / view.z, y: (el.top - r.top) / view.z, width: el.width / view.z, height: el.height / view.z } };
  }
  function picked(frame, how, raw, x, y) {
    const slug = frame.dataset.slug;
    if (how === "hover") {
      hover = picking || commenting ? readPick(slug, raw) : null;
      drawPicks();
      return;
    }
    if (how === "move" || how === "gone") {
      if (!pick || pick.slug !== slug) return;
      const next = how === "move" ? readPick(slug, raw) : null;
      // It has the same place but is something else now: keep nothing picked rather than that.
      pick = next && next.rawName === pick.rawName ? next : null;
      drawPicks();
      syncAskAbout();
      return;
    }
    const next = readPick(slug, raw);
    hover = null;
    if (pick && pick.slug !== slug) clearPick();
    if (selected !== slug) select(slug);
    pick = next;
    if (how === "comment") { if (draft && draft.slug === slug) { draft.target = pickTarget(next); syncComposer(); } }
    else if (how === "select") { if (next) setPicking(false); }
    drawPicks();
    syncAskAbout();
    if (how === "menu") {
      const r = frame.querySelector(".frame-body").getBoundingClientRect();
      frameMenu(slug, r.left + x * view.z, r.top + y * view.z, { x: x, y: y });
    }
  }
  function clearPick() {
    if (!pick) return;
    tellFrame(frameOf(pick.slug), { type: "diatomic:pick-clear" });
    pick = null;
    drawPicks();
    syncAskAbout();
  }
  function setPicking(on) {
    if (on && commenting) setCommenting(false);
    if (on && drawing) setDrawing(false);
    picking = on;
    if (!on) hover = null;
    canvas.classList.toggle("picking", on);
    const b = $("[data-action=pick]");
    if (b) b.setAttribute("aria-pressed", on ? "true" : "false");
    drawPicks();
    broadcastPickMode(on);
  }
  function drawPicks() {
    for (const [id, p] of [["pick-hover", hover], ["pick-box", pick]]) {
      let box = document.getElementById(id);
      const frame = p && frameOf(p.slug);
      if (!frame) { if (box) box.remove(); continue; }
      if (!box) { box = document.createElement("div"); box.id = id; box.className = "pick"; box.setAttribute("aria-hidden", "true"); }
      const body = frame.querySelector(".frame-body");
      if (box.parentElement !== body) body.appendChild(box);
      // What's scrolled out of a page's window isn't outlined past the frame's edge.
      const x0 = Math.max(0, p.rect.x), y0 = Math.max(0, p.rect.y);
      const x1 = Math.min(body.offsetWidth, p.rect.x + p.rect.w), y1 = Math.min(body.offsetHeight, p.rect.y + p.rect.h);
      box.hidden = x1 <= x0 || y1 <= y0;
      box.style.left = x0 + "px"; box.style.top = y0 + "px";
      box.style.width = x1 - x0 + "px"; box.style.height = y1 - y0 + "px";
      box.innerHTML = id === "pick-hover" ? "<span>" + esc(pickName(p)) + "</span>" : "";
    }
    const bar = $("#pick-bar");
    bar.hidden = !pick || ["#composer", "#thread", "#menu"].some((id) => !$(id).hidden);
    if (!bar.hidden) {
      const f = frameOf(pick.slug);
      const refName = pick.kind === "component" ? pick.name : f ? f.dataset.name : "";
      const refTag = refName ? formatMention(refName) : "";
      const label = pick.kind === "component"
        ? refTag
        : refTag
          ? refTag + " › " + pickName(pick)
          : pickName(pick);
      $("#pick-name").textContent = label;
      const where = pick.file ? "\n" + pick.file + (pick.line ? ":" + pick.line : "") : "";
      const hint = refTag ? "\nReference in chat with " + refTag : "";
      $("#pick-name").title = label + where + hint;
      $("[data-action=pick-parent]").hidden = !pick.selector;
      placePickBar();
    }
  }
  // Under what's picked, or over it when there's no room, and always on screen.
  function placePickBar() {
    const bar = $("#pick-bar");
    if (!pick || bar.hidden) return;
    const f = frameOf(pick.slug);
    if (!f) return;
    const p = pos(f), r = canvas.getBoundingClientRect();
    const left = view.x + (p.x + pick.rect.x) * view.z;
    const top = view.y + (p.y + pick.rect.y) * view.z, bottom = top + pick.rect.h * view.z;
    const h = bar.offsetHeight, w = bar.offsetWidth;
    const y = bottom + 8 + h <= r.height - 72 ? bottom + 8 : top - 8 - h;
    bar.style.left = Math.max(8, Math.min(left, r.width - w - 8)) + "px";
    bar.style.top = Math.max(8, Math.min(y, r.height - h - 72)) + "px";
  }
  let hoverAt = null;
  canvas.addEventListener("pointermove", (e) => {
    if (!(picking || (commenting && $("#composer").hidden)) || drag) return;
    const waiting = !!hoverAt;
    hoverAt = e;
    if (waiting) return;
    requestAnimationFrame(() => {
      const at = hoverAt;
      hoverAt = null;
      const frame = at.target.closest && at.target.closest(".frame-body") && at.target.closest(".frame");
      if (frame) pickAt(frame, at.clientX, at.clientY, "hover", at.target);
      else if (hover) { hover = null; drawPicks(); }
    });
  });

  // ---- Comments to the agent -----------------------------------------------------------------
  function openComposer(slug, x, y, clientX, clientY, target) {
    draft = { slug: slug, x: x, y: y, target: target };
    showAt($("#composer"), clientX, clientY);
    $("#composer textarea").value = "";
    syncComposer();
    drawPicks();
    setTimeout(() => $("#composer textarea").focus(), 0);
  }
  function syncComposer() {
    const t = draft && draft.target;
    $("#composer-on").textContent = t ? "On " + pickName(t) : "";
    $("#composer-on").hidden = !t;
  }
  // The comment starts a new chat, so the agent works from it alone.
  function sendComment(c) {
    if (!c) return;
    const f = frameOf(c.slug);
    const name = c.target ? pickName(c.target) : f ? f.dataset.name : c.slug;
    const thread = (c.replies || []).map((m) => m.author + ": " + m.text).join("\n");
    const prompt = c.text + (thread ? "\n\nReplies so far:\n" + thread : "") + "\n\n" + aboutText(c.slug, c.target) +
      "\n\nThis is a comment left in the Diatomic preview (id " + c.id + "). Do what it asks, or answer it if it's a question. Then reply to it with comment_reply, and resolve it if it's done.";
    if (!agentState.connected) { copy(prompt, "Comment copied. Paste it to your agent."); return; }
    post("/api/prompt", { prompt: prompt, shown: c.text, slug: c.slug, name: name, file: (c.target && c.target.file) || (f && f.dataset.file) || "", fresh: true })
      .then((res) => {
        if (panels.dock !== "ask") setDock("ask");
        toast(res.queued ? (agentState.whileBusy === "queue" ? "Your agent starts a new chat on this next." : "Sent to steer your agent.") : "Your agent started a new chat on this comment.", true);
      })
      .catch((e) => toast("Couldn't send the comment: " + e.message, false));
  }

  function typing(t) {
    return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  }

  // The person moves the view themselves: stop fitting it to the frames.
  function takeView() {
    autoFit = false;
    clearFocus();
    stopGlide();
  }
  function wheelZoom(deltaY, x, y) {
    takeView();
    const r = canvas.getBoundingClientRect();
    zoomAt(Math.exp(-deltaY * 0.01), x - r.left, y - r.top);
  }
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) wheelZoom(e.deltaY, e.clientX, e.clientY);
    else { takeView(); view.x -= e.deltaX; view.y -= e.deltaY; apply(); }
  }, { passive: false });
  // A pinch over the panels would zoom the whole browser page and break the layout.
  window.addEventListener("wheel", (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });

  canvas.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".pop, .menu, .stepper, .pick-bar, .draw-bar")) return;
    const title = e.target.closest(".frame-title");
    const frame = e.target.closest(".frame");
    if (e.target.closest(".cpin, .kebab, .count")) return;
    if (drawing && frame && e.target.closest(".frame-body") && e.button === 0 && !spaceDown) {
      const slug = frame.dataset.slug;
      const bodyEl = frame.querySelector(".frame-body");
      const body = bodyEl.getBoundingClientRect();
      const width = Math.max(1, Math.round(body.width / view.z));
      const height = Math.max(1, Math.round(body.height / view.z));
      if (selected !== slug) select(slug, false);
      if (draftDrawingSlug && draftDrawingSlug !== slug) {
        draftStrokes = [];
      }
      draftDrawingSlug = slug;
      draftDrawingSize = { width: width, height: height };
      const x = Math.max(0, Math.min(width, (e.clientX - body.left) / view.z));
      const y = Math.max(0, Math.min(height, (e.clientY - body.top) / view.z));
      drawStroke = {
        slug: slug,
        bodyRect: body,
        width: width,
        height: height,
        stroke: { points: [{ x: x, y: y }], color: drawColor, width: 3 },
      };
      renderDrawings();
      canvas.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    if (commenting && frame && e.button === 0 && !spaceDown) {
      const body = frame.querySelector(".frame-body").getBoundingClientRect();
      select(frame.dataset.slug);
      openComposer(frame.dataset.slug, (e.clientX - body.left) / view.z, (e.clientY - body.top) / view.z, e.clientX, e.clientY);
      pickAt(frame, e.clientX, e.clientY, "comment", e.target);
      e.preventDefault();
      return;
    }
    if (picking && e.target.closest(".frame-body") && e.button === 0 && !spaceDown) {
      pickAt(frame, e.clientX, e.clientY, "select", e.target);
      e.preventDefault();
      return;
    }
    if (picking && frame && frame.classList.contains("spec") && e.button === 0 && !spaceDown) {
      const target = e.target.closest(".frame-body") ? e.target : null;
      if (target && !target.classList.contains("frame-body")) {
        e.preventDefault();
        e.stopPropagation();
        const r = target.getBoundingClientRect();
        const fig = target.closest("figure");
        const variant = fig && fig.querySelector("figcaption") ? fig.querySelector("figcaption").textContent.trim() : "";
        addPickedElement(frame.dataset.slug, {
          tag: target.tagName.toLowerCase(),
          label: (target.getAttribute("aria-label") || target.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
          selector: target.tagName.toLowerCase() + (target.className ? "." + String(target.className).trim().split(/\s+/).slice(0, 2).join(".") : ""),
          variant: variant || undefined,
          rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
        });
        return;
      }
    }
    if (e.button === 1 || spaceDown || (!frame && e.button === 0)) {
      clearFocus();
      stopGlide();
      drag = { kind: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
      canvas.classList.add("panning");
      if (!frame && !spaceDown && e.button === 0) select("");
    } else if (title && e.button === 0) {
      const p = pos(frame);
      drag = { kind: "move", frame: frame, sx: e.clientX, sy: e.clientY, fx: p.x, fy: p.y, moved: false, wasSelected: selected === frame.dataset.slug };
      select(frame.dataset.slug);
    } else if (frame) {
      if (typing(e.target)) {
        if (selected !== frame.dataset.slug) select(frame.dataset.slug);
      } else if (selected !== frame.dataset.slug) {
        focusFrame(frame.dataset.slug);
      }
      return;
    } else return;
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  canvas.addEventListener("pointermove", (e) => {
    if (drawStroke) {
      const x = Math.max(0, Math.min(drawStroke.width, (e.clientX - drawStroke.bodyRect.left) / view.z));
      const y = Math.max(0, Math.min(drawStroke.height, (e.clientY - drawStroke.bodyRect.top) / view.z));
      const pts = drawStroke.stroke.points;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(x - last.x, y - last.y) >= 2) {
        pts.push({ x: x, y: y });
        if (drawStroke.pathEl) drawStroke.pathEl.setAttribute("d", strokePathD(pts));
        else {
          renderDrawings();
          const f = frameOf(drawStroke.slug);
          const layer = f && f.querySelector("svg.draw-layer");
          if (layer) drawStroke.pathEl = layer.lastElementChild;
        }
      }
      return;
    }
    if (!drag) return;
    if (drag.kind === "pan") {
      view.x = drag.vx + e.clientX - drag.sx; view.y = drag.vy + e.clientY - drag.sy; apply();
    } else {
      const dx = (e.clientX - drag.sx) / view.z, dy = (e.clientY - drag.sy) / view.z;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      drag.frame.style.left = Math.round(drag.fx + dx) + "px";
      drag.frame.style.top = Math.round(drag.fy + dy) + "px";
    }
  });

  function endDrag() {
    if (drawStroke) {
      if (drawStroke.stroke.points.length === 1) {
        const p = drawStroke.stroke.points[0];
        drawStroke.stroke.points.push({ x: p.x + 0.5, y: p.y + 0.5 });
      }
      draftStrokes.push(drawStroke.stroke);
      drawStroke = null;
      renderDrawings();
      return;
    }
    if (drag && drag.kind === "move") {
      if (drag.moved) {
        // Save only the dragged frame; auto-placed frames keep reflowing around it.
        lastDragged = drag.frame.dataset.slug;
        layout.frames[lastDragged] = pos(drag.frame);
        save();
      } else if (!drag.wasSelected) {
        focusFrame(drag.frame.dataset.slug);
      }
    }
    drag = null;
    canvas.classList.remove("panning");
    if (pending) reload();
  }
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  document.addEventListener("keydown", (e) => {
    if (e.target.closest && e.target.closest("#composer") && e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) sendDraft(); else submitDraft();
      return;
    }
    if (e.target.closest && e.target.closest("#composer") && e.key === "Escape") { setCommenting(false); return; }
    if ((e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
      e.preventDefault();
      if (!panels.side) setPanel("side", true);
      const input = $("#find");
      if (input) { input.focus(); input.select(); }
      return;
    }
    if (e.target.id === "find") {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = $$("#side li:not([hidden]) [data-select]");
        if (!items.length) return;
        const curIdx = items.findIndex((b) => b.dataset.findActive === "true");
        const nextIdx = e.key === "ArrowDown"
          ? (curIdx < 0 ? 0 : (curIdx + 1) % items.length)
          : (curIdx <= 0 ? items.length - 1 : curIdx - 1);
        for (const b of $$("#side [data-find-active]")) delete b.dataset.findActive;
        const nextBtn = items[nextIdx];
        if (nextBtn) {
          nextBtn.dataset.findActive = "true";
          nextBtn.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      if (e.key === "Escape" || e.key === "Enter") {
        // Enter jumps to the active or first match; either key clears the search.
        const active = e.key === "Enter" ? $("#side li:not([hidden]) [data-select][data-find-active=true]") : null;
        const first = e.key === "Enter" ? (active || $$("#side li:not([hidden]) [data-select]")[0]) : null;
        e.target.value = ""; filterFrames();
        if (first) focusFrame(first.dataset.select);
        e.target.blur();
        return;
      }
    }
    if (typing(e.target)) return;
    // The zoom keys zoom the canvas, not the page. Ctrl/Cmd+0 still resets the browser's zoom.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && /^[=+-]$/.test(e.key)) { e.preventDefault(); zoomCenter(e.key === "-" ? 1 / 1.2 : 1.2); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) { /* leave browser shortcuts alone */ }
    else if (e.key === "[") { setPanel("side", !panels.side); return; }
    else if (e.key === "]") { toggleDock(); return; }
    else if (e.key === "ArrowLeft" && !e.shiftKey) { step(-1); return; }
    else if (e.key === "ArrowRight" && !e.shiftKey) { step(1); return; }
    if ((e.key === "c" || e.key === "C") && !e.metaKey && !e.ctrlKey && !e.altKey) { setCommenting(!commenting); return; }
    if ((e.key === "v" || e.key === "V") && !e.metaKey && !e.ctrlKey && !e.altKey) { setPicking(!picking); return; }
    if ((e.key === "d" || e.key === "D") && !e.metaKey && !e.ctrlKey && !e.altKey) { setDrawing(!drawing); return; }
    if (e.code === "Space") { spaceDown = true; canvas.classList.add("grab"); if (e.target === document.body) e.preventDefault(); }
    else if (e.shiftKey && e.key === "!") fit(frames(), 1, true);
    else if (e.shiftKey && e.key === "@") { const f = frames().find((x) => x.dataset.slug === selected); if (f) fit([f], 1, true); }
    else if (e.shiftKey && e.key === ")") zoomCenter(1 / view.z);
    else if (e.key === "=" || e.key === "+") zoomCenter(1.2);
    else if (e.key === "-") zoomCenter(1 / 1.2);
    else if (e.key === "Escape") escape();
  });
  // One step back at a time: the tool, what's picked, then the frame.
  function escape() {
    if (drawing) setDrawing(false);
    else if (commenting) setCommenting(false);
    else if (picking) setPicking(false);
    else if (pick) clearPick();
    else select("");
  }
  document.addEventListener("keyup", (e) => {
    if (e.code === "Space") { spaceDown = false; canvas.classList.remove("grab"); }
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#menu")) closeMenu();
    const choice = e.target.closest("#agents button");
    if (choice) {
      const d = choice.dataset;
      if (d.agent !== undefined) chooseAgent({ agent: d.agent });
      else if (d.model !== undefined) {
        // An effort level belongs to a model, so one the new model doesn't have is dropped.
        const next = agentMenu.models.find((x) => x.id === d.model);
        const levels = next && next.efforts && next.efforts.length ? next.efforts : agentMenu.efforts;
        modelFind = "";
        chooseAgent(Object.assign({ model: d.model }, agentMenu.effort && !levels.some((l) => l.id === agentMenu.effort) ? { effort: "" } : {}));
      } else if (d.effort !== undefined) chooseAgent({ effort: d.effort });
      else if (d.authAction === "toggle") { authOpen = !authOpen; authError = ""; renderAgents(); }
      else if (d.authAction === "logout") submitAgentLogout();
      else if (d.authAction === "setup") { closeAgents(); openSetup(); }
      return;
    }
    const setupBtn = e.target.closest("#setup-screen button");
    if (setupBtn) {
      const d = setupBtn.dataset;
      if (d.setupAction === "close" || d.setupAction === "skip") { closeSetup(true); return; }
      if (d.setupAction === "done") { closeSetup(false); return; }
      if (d.setupAction === "logout") { submitAgentLogout(); return; }
      if (d.setupAction === "back") { setupBack(); return; }
      if (d.setupAction === "next-key") { setupStep = "key"; authError = ""; renderSetup(); return; }
      if (d.setupAction === "fetch-models") { setupFetchModels(); return; }
      if (d.setupAction === "test-connect") { setupTestAndConnect(); return; }
      if (d.setupProvider !== undefined) {
        authProvider = d.setupProvider;
        setupKey = "";
        setupBaseUrl = "";
        setupModel = "";
        setupModels = [];
        authError = "";
        renderSetup();
        return;
      }
      if (d.setupModel !== undefined) { setupModel = d.setupModel; renderSetup(); return; }
      if (d.setupAgent !== undefined) { chooseAgent({ agent: d.setupAgent }).then(() => closeSetup(false)); return; }
    }
    if (e.target.id === "setup-screen") { closeSetup(true); return; }
    if (!e.target.closest("#agents,[data-action=agents]")) closeAgents();
    const item = e.target.closest("[data-menu-item],[data-menu-href]");
    if (item) {
      closeMenu();
      if (item.dataset.menuHref) { window.open(item.dataset.menuHref, "_blank"); return; }
      const it = $("#menu")._items[Number(item.dataset.menuItem)];
      if (it && it.run) it.run();
      return;
    }
    const vbtn = e.target.closest("button[data-view]");
    if (vbtn && (vbtn.dataset.view === "canvas" || vbtn.dataset.view === "brand")) {
      if (document.body.dataset.view !== vbtn.dataset.view) crossfade(() => setView(vbtn.dataset.view));
      return;
    }
    const fbtn = e.target.closest("[data-brand-filter]");
    if (fbtn) {
      const want = fbtn.dataset.brandFilter || "all";
      for (const b of $$("[data-brand-filter]")) b.setAttribute("aria-pressed", b === fbtn ? "true" : "false");
      for (const card of $$("#brand-page .bp-rule")) card.hidden = want !== "all" && card.dataset.source !== want;
      return;
    }
    if (e.target.id === "find-clear") {
      const input = $("#find");
      if (input) { input.value = ""; filterFrames(); input.focus(); }
      return;
    }
    const t = e.target.closest("[data-action],button[data-dock],[data-select],[data-arrange],[data-comment]");
    if (!t) return;
    if (t.dataset.action === "brand-study-toggle") {
      const panel = $("#brand-study-panel");
      if (panel) panel.hidden = !panel.hidden;
      return;
    }
    if (t.dataset.action === "brand-infer") {
      const prev = t.textContent;
      t.disabled = true;
      t.textContent = "Generating…";
      post("/api/brand/infer", {})
        .then(() => { toast("Brand guidelines generated from project.", true); reload(true); })
        .catch(saveFailed)
        .finally(() => { t.disabled = false; t.textContent = prev; });
      return;
    }
    if (t.dataset.action === "show-problems") {
      showProblems(t.closest(".frame").dataset.slug);
      return;
    }
    if (t.dataset.action === "frame-menu") {
      const f = t.closest(".frame");
      const r = t.getBoundingClientRect();
      frameMenu(f.dataset.slug, r.left, r.bottom + 4, null);
      return;
    }
    if (t.dataset.action === "export-menu") {
      const r = t.getBoundingClientRect();
      openMenu([
        { label: "Design tokens (DTCG JSON)", href: "/export/tokens.json" },
        { label: "CSS variables", href: "/export/tokens.css" },
        { label: "Component CSS", href: "/export/components.css" },
        { label: "Brand guidelines (Markdown)", href: "/export/brand.md" },
      ], r.right - 200, r.bottom + 4);
      return;
    }
    if (t.dataset.action === "reset-motion") {
      const spec = data.specs[selected];
      if (!spec) return;
      const body = JSON.parse(JSON.stringify(spec)); delete body.slug; delete body.motion;
      post("/api/component", { spec: body }).catch(saveFailed);
      return;
    }
    if (t.dataset.comment) {
      const c = comments.find((x) => x.id === t.dataset.comment);
      if (c && (t.classList.contains("citem") || t.classList.contains("comment"))) {
        const f = frames().find((x) => x.dataset.slug === c.slug);
        if (f) { select(c.slug); fit([f], 1, true); }
      }
      showThread(t.dataset.comment);
      return;
    }
    if (t.dataset.dock) setDock(panels.dock === t.dataset.dock ? "" : t.dataset.dock, true);
    else if (t.dataset.select) focusFrame(t.dataset.select);
    else if (t.dataset.arrange) {
      layout = { arrange: t.dataset.arrange, frames: {} };
      place(true); fit(frames(), 1, true); save(); syncArrange();
    } else {
      const a = t.dataset.action;
      if (a === "toggle-side") setPanel("side", !panels.side);
      else if (a === "more") {
        const g = t.closest(".group");
        g.classList.add("opening");
        setTimeout(() => g.classList.remove("opening"), VIEW_MS);
        setGroup(g, !g.classList.contains("open"));
      }
      else if (a === "prev") step(-1);
      else if (a === "next") step(1);
      else if (a === "copy-fix") copy(fixes[Number(t.dataset.i)] || "", "Fix prompt copied. Paste it to your agent.");
      else if (a === "agents") openAgents();
      else if (a === "stop-turn") sendTurn("/api/prompt/stop", {}, "Couldn't stop the agent");
      else if (a === "mode") setMode(t.dataset.mode);
      else if (a === "answer") {
        for (const b of t.parentElement.children) b.disabled = true;
        sendTurn("/api/agents/answer", { id: t.dataset.id, answer: t.dataset.answer }, "Couldn't answer").then(() => {
          syncChatFeed();
          ($(".ask-btns button") || $("#ask textarea")).focus();
        });
      }
      else if (a === "undo-turn") { t.disabled = true; sendTurn("/api/prompt/undo", { id: t.dataset.id }, "Couldn't undo").then(() => { t.disabled = false; }); }
      else if (a === "show-me") { const f = frames().find((x) => x.dataset.slug === selected); if (f) { autoFit = false; fit([f], 1, true); } }
      else if (a === "zoom-in") zoomCenter(1.2);
      else if (a === "zoom-out") zoomCenter(1 / 1.2);
      else if (a === "zoom-fit") fit(frames(), 1, true);
      else if (a === "show-all") { data.showAll = true; open = new Set(allFrames().filter((f) => f.classList.contains("app")).map((f) => f.dataset.slug)); saveOpen(); applyOpen(); place(true); fit(frames(), 1, true); }
      else if (a === "show-selected") { open = new Set(selected ? [selected] : (data.recent || []).slice(0, 1)); data.showAll = false; saveOpen(); applyOpen(); place(true); fit(frames(), 1, true); }
      else if (a === "zoom-100") zoomCenter(1 / view.z);
      else if (a === "reset") { layout.frames = {}; place(true); fit(frames(), 1, true); save(); }
      else if (a === "pick") setPicking(!picking);
      else if (a === "draw") setDrawing(!drawing);
      else if (a === "draw-color") {
        drawColor = t.dataset.color || "#ef4444";
        for (const sw of $$(".draw-swatch")) sw.setAttribute("aria-pressed", sw === t ? "true" : "false");
      }
      else if (a === "draw-undo") {
        if (draftStrokes.length) {
          draftStrokes.pop();
          renderDrawings();
        } else {
          const slug = selected || draftDrawingSlug;
          const matching = drawings.filter((d) => !slug || d.slug === slug);
          const last = matching[matching.length - 1];
          if (last) {
            post("/api/drawings", { action: "remove", id: last.id }).then((next) => {
              if (Array.isArray(next)) { drawings = next; renderDrawings(); }
            }).catch(saveFailed);
          }
        }
      }
      else if (a === "draw-clear") {
        draftStrokes = [];
        const slug = selected || draftDrawingSlug;
        renderDrawings();
        if (slug && drawings.some((d) => d.slug === slug)) {
          post("/api/drawings", { action: "clear", slug: slug }).then((next) => {
            if (Array.isArray(next)) { drawings = next; renderDrawings(); }
          }).catch(saveFailed);
        }
      }
      else if (a === "draw-save") {
        saveDraftDrawing().then((saved) => {
          if (saved) toast("Drawing saved for AI.", true);
        }).catch(saveFailed);
      }
      else if (a === "draw-ask") {
        saveDraftDrawing().then(() => {
          setDrawing(false);
          setDock("ask", true);
          const ta = $("#ask textarea");
          if (ta) ta.focus();
        }).catch(saveFailed);
      }
      else if (a === "draw-done") setDrawing(false);
      else if (a === "voice") toggleVoice();
      else if (a === "tts") toggleTts();
      else if (a === "pick-parent") { if (pick) tellFrame(frameOf(pick.slug), { type: "diatomic:pick-parent" }); }
      else if (a === "pick-clear") { if (t.classList.contains("pick-clear")) clearPickedElements(); else clearPick(); }
      else if (a === "pick-focus") { if (t.dataset.slug) focusFrame(t.dataset.slug); }
      else if (a === "pick-remove") { if (t.dataset.id) removePickedElement(t.dataset.id); }
      else if (a === "pick-ask") askAboutPick();
      else if (a === "pick-comment") commentOnPick();
      else if (a === "send-draft") sendDraft();
      else if (a === "send-comment") {
        // A reply that's typed but not posted goes along with it.
        const c = comments.find((x) => x.id === openThread), more = $("#thread textarea").value.trim();
        closeThread();
        if (more) post("/api/comments/" + encodeURIComponent(c.id), { reply: more }).then(sendComment).catch(saveFailed);
        else sendComment(c);
      }
      else if (a === "comment") setCommenting(!commenting);
      else if (a === "cancel-comment") setCommenting(false);
      else if (a === "post-comment") submitDraft();
      else if (a === "close-thread") closeThread();
      else if (a === "toggle-resolved" || a === "reply") {
        const c = comments.find((x) => x.id === openThread);
        if (!c) return;
        const text = $("#thread textarea").value.trim();
        const body = a === "reply" ? { reply: text } : { resolved: !c.resolved };
        if (a === "reply" && !text) return;
        post("/api/comments/" + encodeURIComponent(c.id), body).then(() => {
          if (a === "toggle-resolved") closeThread();
        }).catch(saveFailed);
      }
    }
  });

  function showAt(el, clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    el.hidden = false;
    el.style.left = Math.min(clientX - r.left + 12, r.width - 352) + "px";
    el.style.top = Math.min(clientY - r.top, r.height - el.offsetHeight - 12) + "px";
  }

  function askAboutPick() {
    setDock("ask", true);
    const f = pick && frameOf(pick.slug);
    const refName = pick ? (pick.kind === "component" ? pick.name : f ? f.dataset.name : "") : "";
    if (!refName) return;
    const mention = formatMention(refName);
    const ta = $("#ask textarea");
    if (!ta) return;
    if (askDraft.indexOf(mention) < 0) {
      const next = askDraft && !/\s$/.test(askDraft) ? askDraft + " " + mention + " " : askDraft + mention + " ";
      askDraft = next;
      ta.value = next;
    }
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }
  function commentOnPick(at) {
    if (!pick) return;
    const f = frameOf(pick.slug), r = f.querySelector(".frame-body").getBoundingClientRect();
    const x = at ? at.x : pick.rect.x + 8, y = at ? at.y : pick.rect.y + 8;
    openComposer(pick.slug, x, y, r.left + x * view.z, r.top + y * view.z, pickTarget(pick));
  }
  function setCommenting(on) {
    if (on && picking) setPicking(false);
    if (on && drawing) setDrawing(false);
    commenting = on;
    canvas.classList.toggle("commenting", on);
    const b = $("[data-action=comment]");
    if (b) b.setAttribute("aria-pressed", on ? "true" : "false");
    if (!on) { $("#composer").hidden = true; draft = null; hover = null; }
    drawPicks();
  }

  function broadcastPickMode(on) {
    for (const iframe of $$("iframe.live-frame")) {
      if (iframe.contentWindow) iframe.contentWindow.postMessage({ type: "diatomic:pick-mode", enabled: on }, "*");
    }
  }

  function setDrawing(on) {
    if (on && commenting) setCommenting(false);
    if (on && picking) setPicking(false);
    drawing = on;
    canvas.classList.toggle("drawing", on);
    const b = $("[data-action=draw]");
    if (b) b.setAttribute("aria-pressed", on ? "true" : "false");
    const bar = $("#draw-bar");
    if (bar) bar.hidden = !on;
    if (!on) drawStroke = null;
    renderDrawings();
  }

  function strokePathD(points) {
    if (!points || !points.length) return "";
    return points.map((p, i) => (i === 0 ? "M" : "L") + p.x.toFixed(1) + " " + p.y.toFixed(1)).join(" ");
  }

  function renderDrawings() {
    for (const f of allFrames()) {
      const slug = f.dataset.slug;
      const body = f.querySelector(".frame-body");
      if (!body) continue;
      const savedForFrame = drawings.filter((d) => d.slug === slug);
      const hasDraft = draftDrawingSlug === slug && (draftStrokes.length > 0 || (drawStroke && drawStroke.slug === slug));
      let layer = body.querySelector("svg.draw-layer");
      if (!savedForFrame.length && !hasDraft) {
        if (layer) layer.remove();
        continue;
      }
      if (!layer) {
        layer = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        layer.setAttribute("class", "draw-layer");
        layer.setAttribute("aria-hidden", "true");
        body.appendChild(layer);
      }
      const latest = savedForFrame[savedForFrame.length - 1];
      const w = hasDraft && draftDrawingSize.width ? draftDrawingSize.width : latest ? latest.width : Math.max(1, Math.round(body.clientWidth));
      const h = hasDraft && draftDrawingSize.height ? draftDrawingSize.height : latest ? latest.height : Math.max(1, Math.round(body.clientHeight));
      layer.setAttribute("viewBox", "0 0 " + w + " " + h);
      layer.setAttribute("preserveAspectRatio", "none");
      const allStrokes = [];
      for (const d of savedForFrame) {
        for (const s of d.strokes || []) allStrokes.push(s);
      }
      if (draftDrawingSlug === slug) {
        for (const s of draftStrokes) allStrokes.push(s);
        if (drawStroke && drawStroke.slug === slug) allStrokes.push(drawStroke.stroke);
      }
      layer.innerHTML = allStrokes.map((s) =>
        "<path d=\"" + strokePathD(s.points) + "\" fill=\"none\" stroke=\"" + esc(s.color || "#ef4444") + "\" stroke-width=\"" + (s.width || 3) + "\" stroke-linecap=\"round\" stroke-linejoin=\"round\" />"
      ).join("");
    }
  }

  function saveDraftDrawing() {
    if (!draftStrokes.length || !draftDrawingSlug) return Promise.resolve(false);
    const slug = draftDrawingSlug;
    const f = allFrames().find((x) => x.dataset.slug === slug);
    const spec = data.specs[slug];
    const frameName = f ? f.dataset.name : spec ? spec.name : slug;
    const frameFile = f && f.dataset.file ? f.dataset.file : spec && spec.source ? spec.source.file : undefined;
    const noteEl = $("#draw-note");
    const note = noteEl ? noteEl.value.trim() : "";
    const payload = {
      slug: slug,
      frameName: frameName,
      frameFile: frameFile,
      width: draftDrawingSize.width || 320,
      height: draftDrawingSize.height || 240,
      strokes: draftStrokes.slice(),
      note: note || undefined,
    };
    return post("/api/drawings", { action: "add", drawing: payload }).then((next) => {
      if (Array.isArray(next)) drawings = next;
      draftStrokes = [];
      if (noteEl) noteEl.value = "";
      renderDrawings();
      return true;
    });
  }

  function pickChipsHtml() {
    if (!selections.length) return "";
    return selections.map((s, i) => {
      const target = s.component ? s.component + " <" + s.tag + ">" : "<" + s.tag + ">";
      const text = s.label ? " \"" + s.label + "\"" : "";
      const title = (s.frameName || s.slug) + " · " + target + text + "\n" + s.selector + (s.source && s.source.fileName ? "\n" + s.source.fileName + (s.source.lineNumber ? ":" + s.source.lineNumber : "") : "");
      return "<span class=pick-chip title=\"" + esc(title) + "\">" +
        "<span class=pick-label data-action=pick-focus data-slug=\"" + esc(s.slug) + "\">[" + (i + 1) + "] " + esc(s.frameName || s.slug) + " · " + esc(target) + esc(text) + "</span>" +
        "<button type=button class=pick-del data-action=pick-remove data-id=\"" + esc(s.id) + "\" aria-label=\"Remove selection\">×</button></span>";
    }).join("") + "<button type=button class=pick-clear data-action=pick-clear>Clear</button>";
  }

  function syncPickChips() {
    const el = $("#pick-chips");
    if (!el) return;
    el.innerHTML = pickChipsHtml();
    el.hidden = !selections.length;
  }

  function addPickedElement(slug, element) {
    const f = allFrames().find((x) => x.dataset.slug === slug);
    const spec = data.specs[slug];
    const frameName = f ? f.dataset.name : spec ? spec.name : slug;
    const frameFile = f && f.dataset.file ? f.dataset.file : spec && spec.source ? spec.source.file : undefined;
    const payload = Object.assign({ slug: slug, frameName: frameName, frameFile: frameFile }, element);
    post("/api/selections", { action: "add", element: payload }).then((next) => {
      if (Array.isArray(next)) { selections = next; syncPickChips(); }
      if (!panels.inspector) setPanel("inspector", true);
      if (selected !== slug) select(slug, false);
      toast("Selected " + (element.component || "<" + element.tag + ">") + ".", true);
    }).catch(saveFailed);
  }

  function removePickedElement(id) {
    post("/api/selections", { action: "remove", id: id }).then((next) => {
      if (Array.isArray(next)) { selections = next; syncPickChips(); }
    }).catch(saveFailed);
  }

  function clearPickedElements() {
    post("/api/selections", { action: "clear" }).then((next) => {
      if (Array.isArray(next)) { selections = next; syncPickChips(); }
    }).catch(saveFailed);
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
  }

  function closeThread() {
    $("#thread").hidden = true;
    openThread = "";
    for (const p of $$(".cpin")) p.classList.remove("active");
    drawPicks();
  }
  function showThread(id) {
    const c = comments.find((x) => x.id === id);
    const pop = $("#thread");
    if (!c) { pop.hidden = true; openThread = ""; return; }
    openThread = id;
    for (const p of $$(".cpin")) p.classList.toggle("active", p.dataset.comment === id);
    const msgs = [{ author: c.author, text: c.text }].concat(c.replies || [])
      .map((m) => "<p class=msg><b>" + esc(m.author) + "</b>" + esc(m.text) + "</p>").join("");
    const on = c.target ? "<p class=pop-on>On " + esc(pickName(c.target)) + "</p>" : "";
    pop.innerHTML = on + msgs + "<textarea aria-label=Reply placeholder=Reply></textarea><div class=row>" +
      "<button class=btn data-action=close-thread>Close</button>" +
      "<button class=btn data-action=toggle-resolved>" + (c.resolved ? "Reopen" : "Resolve") + "</button>" +
      (c.resolved ? "" : "<button class=btn data-action=send-comment title=\"Start a new chat with this comment\">Send to AI</button>") +
      "<button class='btn primary' data-action=reply>Reply</button></div>";
    const pin = $$(".cpin").find((p) => p.dataset.comment === id);
    const f = frames().find((x) => x.dataset.slug === c.slug);
    if (pin) { const r = pin.getBoundingClientRect(); showAt(pop, r.right, r.top); }
    else if (f) { const r = f.getBoundingClientRect(); showAt(pop, r.left, r.top); }
    else showAt(pop, 300, 80);
    drawPicks();
  }

  function post(url, body) {
    return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then((r) => r.ok ? r.json() : r.text().then((t) => Promise.reject(new Error(t || "HTTP " + r.status))));
  }

  // A save that fails must say so: otherwise a drag, comment or edit looks saved when it isn't.
  let toastTimer = 0;
  function saveFailed(error) {
    toast("Couldn't save: " + ((error && error.message) || "the preview server didn't answer"), false);
  }
  function toast(message, ok) {
    let t = $("#toast");
    if (!t) {
      t = document.createElement("div");
      t.id = "toast";
      t.setAttribute("role", "alert");
      document.body.appendChild(t);
    }
    t.textContent = message;
    t.className = ok ? "ok" : "";
    t.setAttribute("role", ok ? "status" : "alert");
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, ok ? 2400 : 6000);
  }


  // ---- Menus -------------------------------------------------------------------------------
  function openMenu(items, clientX, clientY) {
    const menu = $("#menu");
    menu.innerHTML = items.map((it, i) => it.href
      ? "<button role=menuitem data-menu-href=\"" + esc(it.href) + "\">" + esc(it.label) + "</button>"
      : "<button role=menuitem data-menu-item=\"" + i + "\">" + esc(it.label) + "</button>").join("");
    menu._items = items;
    menu.hidden = false;
    drawPicks();
    menu.style.left = Math.min(clientX, innerWidth - 200) + "px";
    menu.style.top = Math.min(clientY, innerHeight - menu.offsetHeight - 8) + "px";
    const first = menu.querySelector("button");
    if (first) first.focus();
  }
  function closeMenu() { $("#menu").hidden = true; drawPicks(); }
  // A click in a live frame never reaches this page, but it takes the focus from it.
  window.addEventListener("blur", closeMenu);

  function frameMenu(slug, clientX, clientY, point) {
    const expanded = layout.expanded.indexOf(slug) >= 0;
    const frame = allFrames().find((f) => f.dataset.slug === slug);
    select(slug);
    const on = pick && pick.slug === slug ? pick : null;
    const what = on ? pickName(on) : "";
    const short = what.length > 32 ? what.slice(0, 31) + "…" : what;
    const items = on ? [
      { label: "Comment on " + short, run: () => commentOnPick(point) },
      { label: "Ask about " + short, run: askAboutPick },
      ...(on.selector ? [{ label: "Select parent", run: () => tellFrame(frame, { type: "diatomic:pick-parent" }) }] : []),
    ] : [];
    // A page with an app layout can show inside it; a spec component can show all its states.
    if (frame && frame.dataset.shell) {
      const inShell = layout.alone.indexOf(slug) < 0;
      items.push({ label: inShell ? "Show page alone" : "Show in app layout", run: () => toggleShell(slug) });
    } else if (!frame || !frame.classList.contains("app")) {
      items.push({ label: expanded ? "Show live components" : "Show all states", run: () => toggleExpanded(slug) });
    }
    const isProto = Boolean(frame && frame.dataset.prototype === "true");
    items.push({
      label: isProto ? "Remove prototype flag" : "Mark as prototype",
      run: () => togglePrototype(slug, frame, !isProto),
    });
    openMenu(items.concat([
      { label: "Zoom to frame", run: () => select(slug, true) },
      ...(frame && frame.classList.contains("app") ? [{ label: "Hide frame", run: () => hideFrame(slug) }] : []),
      ...(on ? [] : [{ label: "Comment here", run: () => {
        const at = point || { x: 16, y: 16 };
        openComposer(slug, at.x, at.y, clientX, clientY);
      } }]),
      { label: "Copy component CSS", run: () => {
        fetch("/export/components.css").then((r) => r.text()).then((css) => {
          const start = css.indexOf("/* " + (data.specs[slug] || {}).name + " (");
          const next = start >= 0 ? css.indexOf("\n/* ", start + 4) : -1;
          const part = start >= 0 ? css.slice(start, next >= 0 ? next : undefined) : css;
          if (navigator.clipboard) navigator.clipboard.writeText(part);
        });
      } },
    ]), clientX, clientY);
  }

  function toggleShell(slug) {
    const i = layout.alone.indexOf(slug);
    if (i >= 0) layout.alone.splice(i, 1); else layout.alone.push(slug);
    save();
  }

  function toggleExpanded(slug) {
    const i = layout.expanded.indexOf(slug);
    if (i >= 0) layout.expanded.splice(i, 1); else layout.expanded.push(slug);
    save();
  }

  // ---- Inspector ---------------------------------------------------------------------------
  let timer = null;
  function later(fn) { clearTimeout(timer); timer = setTimeout(fn, 180); }

  function field(label, control) { return "<label class=field><span>" + esc(label) + "</span>" + control + "</label>"; }
  function text(name, value) { return "<input type=text data-k=\"" + name + "\" value=\"" + esc(value == null ? "" : value) + "\">"; }
  function slider(name, value, min, max, step, unit) {
    return "<span class=slider><input type=range data-k=\"" + name + "\" min=" + min + " max=" + max + " step=" + step + " value=\"" + value + "\"><input type=number data-k=\"" + name + "\" min=" + min + " max=" + max + " step=" + step + " value=\"" + value + "\" aria-label=\"" + esc(name) + (unit ? " in " + unit : "") + "\"></span>";
  }
  function chips(name, options, chosen) {
    return "<span class=chips>" + options.map((o) => "<label><input type=checkbox data-k=\"" + name + "\" value=\"" + o + "\"" + (chosen.indexOf(o) >= 0 ? " checked" : "") + "><span>" + o + "</span></label>").join("") + "</span>";
  }
  function easingSelect(name, value, inherit) {
    const opts = Object.keys(data.easings).map((k) => "<option value=\"" + esc(data.easings[k]) + "\"" + (data.easings[k] === value ? " selected" : "") + ">" + k + "</option>");
    const known = Object.values(data.easings).indexOf(value) >= 0;
    return "<select data-k=\"" + name + "\">" + (inherit ? "<option value=\"\"" + (value ? "" : " selected") + ">theme (" + esc(inherit) + ")</option>" : "") + opts.join("") + (value && !known ? "<option selected value=\"" + esc(value) + "\">" + esc(value) + "</option>" : "") + "</select>";
  }

  // ---- Component panel -----------------------------------------------------------------------
  // The selected frame's checks, comments and, folded away, the controls to tweak it by hand. With nothing selected: the library, all comments and layout.
  const WARN_ICON = "<svg aria-hidden=true width=16 height=16 viewBox='0 0 16 16'><circle cx=8 cy=8 r=7 fill='#ea580c'/><rect x=7.25 y=4 width=1.5 height=5 rx=.75 fill='#fff'/><circle cx=8 cy=11.3 r=.9 fill='#fff'/></svg>";
  const PASS_ICON = "<svg aria-hidden=true width=16 height=16 viewBox='0 0 16 16' fill=none stroke='#16a34a' stroke-width=1.6 stroke-linecap=round stroke-linejoin=round><path d='M3.5 8.5l3 3 6-6.5'/></svg>";
  const SEND_ICON = "<svg aria-hidden=true width=12 height=12 viewBox='0 0 12 12' fill=none stroke=currentColor stroke-width=1.5 stroke-linecap=round stroke-linejoin=round><path d='M6 10V2M2.5 5.5L6 2l3.5 3.5'/></svg>";
  const MIC_ICON = "<svg aria-hidden=true width=12 height=12 viewBox='0 0 12 12' fill=none stroke=currentColor stroke-width=1.3 stroke-linecap=round stroke-linejoin=round><rect x='4.2' y='1.2' width='3.6' height='5.8' rx='1.8'/><path d='M2.4 5.8a3.6 3.6 0 0 0 7.2 0M6 9.4v1.6'/></svg>";
  const SPEAKER_ICON = "<svg aria-hidden=true width=12 height=12 viewBox='0 0 12 12' fill=none stroke=currentColor stroke-width=1.3 stroke-linecap=round stroke-linejoin=round><path d='M2 4.5h2l2.8-2.2v7.4L4 7.5H2zM8.8 4.2a2.5 2.5 0 0 1 0 3.6'/></svg>";
  let voiceListening = false;
  let voiceRec = null;
  let voicePrefix = "";
  let ttsEnabled = sessionStorage.getItem("dt-tts") === "1";
  let lastSpokenId = "";
  function speakReply(msg) {
    if (!ttsEnabled || !msg || msg.role !== "assistant" || msg.status === "streaming" || !msg.text || msg.id === lastSpokenId) return;
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    lastSpokenId = msg.id;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(msg.text.slice(0, 500));
      window.speechSynthesis.speak(u);
    } catch {}
  }
  function syncVoiceButtons() {
    const vb = $("[data-action=voice]");
    if (vb) {
      vb.setAttribute("aria-pressed", voiceListening ? "true" : "false");
      vb.title = voiceListening ? "Stop voice dictation" : "Dictate prompt (voice-to-text)";
    }
    const tb = $("[data-action=tts]");
    if (tb) tb.setAttribute("aria-pressed", ttsEnabled ? "true" : "false");
  }
  function toggleTts() {
    ttsEnabled = !ttsEnabled;
    sessionStorage.setItem("dt-tts", ttsEnabled ? "1" : "0");
    if (!ttsEnabled && typeof window !== "undefined" && "speechSynthesis" in window) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    syncVoiceButtons();
    toast(ttsEnabled ? "Spoken replies on." : "Spoken replies off.", true);
  }
  function toggleVoice() {
    if (voiceListening && voiceRec) {
      voiceListening = false;
      try { voiceRec.stop(); } catch {}
      syncVoiceButtons();
      return;
    }
    const SR = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!SR) {
      toast("Voice dictation isn't supported in this browser.", false);
      return;
    }
    try {
      const rec = new SR();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = navigator.language || "en-US";
      voicePrefix = askDraft.trim() ? askDraft.trim() + " " : "";
      rec.onresult = (ev) => {
        let transcript = "";
        for (let i = 0; i < ev.results.length; i++) transcript += ev.results[i][0].transcript;
        askDraft = (voicePrefix + transcript).trim();
        const ta = $("#ask textarea");
        if (ta) ta.value = askDraft;
      };
      rec.onerror = () => { voiceListening = false; syncVoiceButtons(); };
      rec.onend = () => { voiceListening = false; syncVoiceButtons(); };
      voiceRec = rec;
      voiceListening = true;
      rec.start();
      syncVoiceButtons();
      toast("Listening… speak your prompt.", true);
    } catch {
      voiceListening = false;
      syncVoiceButtons();
      toast("Couldn't start microphone dictation.", false);
    }
  }
  let fixes = [];
  let askDraft = "";
  let unread = false;
  let agentState = data.agent || { connected: false };
  function askStatusMeta() {
    if (agentState.connected && agentState.waiting) {
      return {
        text: agentState.label,
        title: "Answer above, or type what to do instead",
        actionLabel: "Say what to do instead",
        actionTitle: "Say no, and send this instead (↵ or ⌘↵)",
      };
    }
    if (agentState.connected && agentState.busy) {
      return {
        text: agentState.label || "Agent working…",
        title: agentState.whileBusy === "queue"
          ? "Your agent is working. What you send now runs next."
          : "Agent is running — submitting steers it before its next step",
        actionLabel: agentState.whileBusy === "queue" ? "Send next" : "Steer agent",
        actionTitle: agentState.whileBusy === "queue" ? "Send when the agent is done (↵ or ⌘↵)" : "Send to steer agent (↵ or ⌘↵)",
      };
    }
    if (agentState.connected) {
      return {
        text: agentState.label || "Agent connected",
        title: agentState.agent ? "Choose the agent, model and effort" : "Connected to your Diatomic agent — prompts run directly",
        actionLabel: "Send prompt",
        actionTitle: "Send to your agent (↵ or ⌘↵)",
      };
    }
    if (!agentState.connected && agentState.canConfigure) {
      return {
        text: "Set up agent",
        title: "Choose an agent or sign in with an API key",
        actionLabel: "Copy prompt",
        actionTitle: "No agent connected yet — submit to copy prompt",
      };
    }
    return {
      text: "Agent offline · copies prompt",
      title: "No live agent connected — submit to copy a prompt with this frame",
      actionLabel: "Copy prompt",
      actionTitle: "Copy prompt (↵ or ⌘↵)",
    };
  }
  function syncAskStatus() {
    const form = $("#ask");
    if (!form) return;
    const m = askStatusMeta();
    const st = form.querySelector(".ask-status");
    const clickable = !!(agentState.agent || agentState.canConfigure);
    if (st && clickable !== (st.tagName === "BUTTON")) st.outerHTML = askStatusHtml();
    else if (st) {
      st.dataset.connected = agentState.connected ? "true" : "false";
      st.dataset.busy = agentState.connected && agentState.busy ? "true" : "false";
      st.title = m.title;
      const span = st.querySelector("span");
      if (span) span.textContent = m.text;
    }
    const btn = form.querySelector(".send:not(.stop)");
    if (btn) {
      btn.setAttribute("aria-label", m.actionLabel);
      btn.title = m.actionTitle;
    }
    const stop = form.querySelector(".stop");
    if (stop) stop.hidden = !agentState.canStop;
    const mode = form.querySelector("#mode");
    mode.hidden = !agentState.mode;
    for (const b of mode.children) b.setAttribute("aria-pressed", b.dataset.mode === agentState.mode ? "true" : "false");
    syncRail();
  }

  function ago(iso) {
    const s = (Date.now() - Date.parse(iso)) / 1000;
    if (!(s >= 0)) return "";
    if (s < 60) return "now";
    if (s < 3600) return Math.floor(s / 60) + "m";
    if (s < 86400) return Math.floor(s / 3600) + "h";
    return Math.floor(s / 86400) + "d";
  }
  function head(title, lede) {
    return "<div class=ins-head><h2>" + esc(title) + "</h2><p class=lede>" + lede + "</p></div>";
  }
  function checks(items, pass, name, file) {
    fixes = items.map((f) => "Fix this accessibility problem in " + name + (file ? " (" + file + ")" : "") + ": " +
      f.title + (f.detail ? " " + f.detail : "") + ". Keep the change small, then check it in the Diatomic preview.");
    return "<section class=ins-sec><h3>Checks</h3>" + items.map((f, i) =>
      "<div class=finding><div class=f-row>" + WARN_ICON + "<div><p class=f-title>" + esc(f.title) + "</p>" +
      (f.detail ? "<p class=f-detail>" + esc(f.detail) + "</p>" : "") + "</div></div>" +
      "<div class=f-actions><button class=chip-btn data-action=copy-fix data-i=" + i + ">Copy fix prompt</button>" +
      "<button class=ghost-btn data-action=show-me>Show me</button></div></div>").join("") +
      (pass ? "<p class=pass>" + PASS_ICON + esc(pass) + "</p>" : "") + "</section>";
  }
  function commentList(slug) {
    const list = comments.filter((c) => c.slug === slug && !c.resolved);
    return "<section class=ins-sec><div class=sec-head><h3>Comments</h3><span>Press <kbd>C</kbd> to add</span></div>" +
      (list.length ? list.map((c) => "<button class=comment data-comment=\"" + esc(c.id) + "\"><span class=avatar aria-hidden=true>" +
        esc((c.author || "?").charAt(0).toUpperCase()) + "</span><span class=c-body><span class=c-text>" + esc(c.text) +
        "</span><span class=c-meta>" + esc(c.author) + (ago(c.createdAt) ? " · " + ago(c.createdAt) : "") +
        (c.replies && c.replies.length ? " · " + c.replies.length + (c.replies.length === 1 ? " reply" : " replies") : "") +
        "</span></span></button>").join("") : "<p class=empty>No comments on this frame yet.</p>") + "</section>";
  }
  let chatMessages = [];
  let promptHistory = [];
  let promptHistIdx = -1;
  // Something the agent wants to do, with the change it would make.
  function askCardHtml(m) {
    const waiting = m.answer === "waiting";
    const what = m.ask === "command" ? "run a command" : m.ask === "edit" ? "make a change" : "use a tool";
    const title = waiting ? "Your agent wants to " + what : (m.answer === "yes" ? "You allowed this" : "Not allowed");
    const diff = m.diff ? "<pre class=ask-diff tabindex=0 aria-label=\"What changes\">" + m.diff.split("\n").map((l) =>
      "<span" + (l[0] === "+" ? " class=add" : l[0] === "-" ? " class=del" : "") + ">" + (esc(l) || " ") + "</span>").join("") + "</pre>" : "";
    const btn = (answer, label, cls) => "<button type=button class=" + cls + " data-action=answer data-answer=" + answer + " data-id=\"" + esc(m.id) + "\">" + label + "</button>";
    return "<div class=\"chat-msg ask-card\" data-answer=" + esc(m.answer || "no") + "><p class=ask-title>" + title + "</p><p class=ask-what>" + esc(m.text) + "</p>" +
      (waiting ? diff + "<div class=ask-btns>" + btn("yes", "Allow", "allow-btn") + (m.ask === "edit" ? btn("all", "Allow all edits", "ghost-btn") : "") + btn("no", "Don't allow", "ghost-btn") + "</div>" +
        "<p class=ask-hint>Or type what to do instead.</p>"
        : m.diff ? "<details><summary>Show the change</summary>" + diff + "</details>" : "") + "</div>";
  }
  function chatMsgHtml(m) {
    const idAttr = m.id ? " data-msg-id=\"" + esc(m.id) + "\"" : "";
    if (m.role === "tool") {
      return "<div class=\"chat-msg tool\"" + idAttr + " data-status=\"" + esc(m.status || "done") + "\"><i></i><span>" +
        esc((m.tool || "tool") + (m.text ? " " + m.text : "")) + "</span></div>";
    }
    if (m.role === "ask") return askCardHtml(m);
    if (m.role === "note") return "<div class=\"chat-msg note-line\"" + idAttr + ">" + esc(m.text) + "</div>";
    if (m.role === "changes") {
      const files = m.files || [];
      const undone = m.undo === "done";
      return "<div class=\"chat-msg changes\"" + idAttr + "><details><summary>" + (undone ? "Put back " : "Changed ") + files.length +
        (files.length === 1 ? " file" : " files") + "</summary><ul>" + files.map((f) => "<li>" + esc(f) + "</li>").join("") + "</ul></details>" +
        (undone ? "" : "<button type=button class=ghost-btn data-action=undo-turn data-id=\"" + esc(m.id) + "\">Undo</button>") +
        (m.text ? "<p>" + esc(m.text) + "</p>" : "") + "</div>";
    }
    if (m.role !== "user" && m.status !== "error") {
      return "<div class=\"chat-msg assistant md\"" + idAttr + ">" + chatMarkdown(m.text || "") + "</div>";
    }
    const cls = m.role === "user" ? "user" : "assistant error";
    return "<div class=\"chat-msg " + cls + "\"" + idAttr + ">" + esc(m.text || "") + "</div>";
  }
  function chatFeedHtml() {
    const shown = chatMessages.slice(-40);
    const items = shown.map(chatMsgHtml);
    // A new chat starts clean, with the one before it folded above.
    const start = shown.map((m) => !!m.fresh).lastIndexOf(true);
    if (start > 0) items.unshift("<details class=earlier><summary>Earlier chat</summary><div>" + items.splice(0, start).join("") + "</div></details>");
    if (agentState.connected && agentState.busy && !agentState.waiting) {
      const label = agentState.label || "Working…";
      items.push("<div class=chat-typing><span class=dots aria-hidden=true><i></i><i></i><i></i></span><span>" + esc(label) + "</span></div>");
    }
    return items.join("");
  }
  function syncChatFeed() {
    const feed = $("#chat-feed");
    if (!feed) return;
    const unfolded = $$("#chat-feed details").map((d) => d.open);
    const keep = keepChatPlace();
    feed.innerHTML = chatFeedHtml();
    $$("#chat-feed details").forEach((d, i) => { if (unfolded[i]) d.open = true; });
    keep();
  }
  // Call before the chat is redrawn, and call the result after: it stays at the newest message,
  // unless the person has scrolled up to read.
  function keepChatPlace() {
    const old = $("#chat-feed");
    const top = old ? old.scrollTop : 0;
    const follow = !old || old.scrollHeight - old.clientHeight - top < 24;
    return () => {
      const feed = $("#chat-feed");
      if (feed) feed.scrollTop = follow ? feed.scrollHeight : top;
    };
  }
  function upsertChat(msg) {
    if (!msg || !msg.id) return;
    const i = chatMessages.findIndex((x) => x.id === msg.id);
    const existed = i >= 0;
    if (existed) chatMessages[i] = msg;
    else chatMessages.push(msg);
    if (chatMessages.length > 100) chatMessages = chatMessages.slice(-100);
    if (panels.dock !== "ask" && (msg.role === "assistant" || msg.role === "changes" || msg.role === "ask")) {
      unread = true;
      syncRail();
      if (msg.role === "ask" && msg.answer === "waiting") toast("Your agent is asking before it goes on. Open the chat to answer.", true);
    }
    const feed = $("#chat-feed");
    const node = existed && feed && (msg.role === "assistant" || msg.role === "user" || msg.role === "tool")
      ? Array.from(feed.querySelectorAll("[data-msg-id]")).find((el) => el.dataset.msgId === msg.id)
      : null;
    if (node) {
      const keep = keepChatPlace();
      const tpl = document.createElement("template");
      tpl.innerHTML = chatMsgHtml(msg);
      if (tpl.content.firstElementChild) node.replaceWith(tpl.content.firstElementChild);
      keep();
    } else {
      syncChatFeed();
    }
    speakReply(msg);
  }
  // The chat is drawn once, so a redraw of the component's panel never touches what's typed here.
  function askStatusHtml() {
    const m = askStatusMeta();
    const clickable = !!(agentState.agent || agentState.canConfigure);
    return (clickable ? "<button type=button class=ask-status data-action=agents aria-haspopup=dialog" : "<span class=ask-status") + " data-connected=\"" + (agentState.connected ? "true" : "false") + "\" data-busy=\"" + (agentState.connected && agentState.busy ? "true" : "false") + "\" title=\"" + esc(m.title) + "\"><i></i><span>" + esc(m.text) + "</span>" + (clickable ? CHEVRON + "</button>" : "</span>");
  }
  // Whether the agent makes changes itself, or asks before each one.
  function modeHtml() {
    const seg = (mode, label, title) => "<button type=button data-action=mode data-mode=" + mode + " aria-pressed=" + (agentState.mode === mode ? "true" : "false") + " title=\"" + title + "\">" + label + "</button>";
    return "<div class=mode id=mode role=group aria-label=\"How changes are made\"" + (agentState.mode ? "" : " hidden") + ">" +
      seg("auto", "Auto", "Your agent makes changes itself. You can undo them.") + seg("ask", "Ask", "Your agent asks you before each change.") + "</div>";
  }
  function setMode(mode) {
    if (mode === agentState.mode) return;
    sendTurn("/api/agents/mode", { mode: mode }, "Couldn't change the mode");
  }
  function drawAsk() {
    const m = askStatusMeta();
    const hasTts = typeof window !== "undefined" && "speechSynthesis" in window;
    $("#ask-panel").innerHTML = "<div class=ask-head><h2>Ask</h2><span id=ask-about></span><button type=button class=ghost-btn data-action=pick-clear id=ask-whole hidden>Whole frame</button></div>" +
      "<div class=chat-feed id=chat-feed aria-live=polite>" + chatFeedHtml() + "</div>" +
      "<div class=pick-chips id=pick-chips" + (selections.length ? "" : " hidden") + ">" + pickChipsHtml() + "</div>" +
      "<form class=ask id=ask><div class=mention-pop id=mention-pop role=listbox aria-label=\"Reference a component\" hidden></div><textarea rows=1 aria-label=\"Ask your agent\"></textarea>" +
      "<div class=ask-row>" + askStatusHtml() + modeHtml() +
      "<span class=ask-actions>" +
      (hasTts ? "<button type=button class=voice-btn data-action=tts aria-pressed=\"" + (ttsEnabled ? "true" : "false") + "\" aria-label=\"Read agent replies aloud\" title=\"Read agent replies aloud\">" + SPEAKER_ICON + "</button>" : "") +
      "<button type=button class=voice-btn data-action=voice aria-pressed=\"" + (voiceListening ? "true" : "false") + "\" aria-label=\"Dictate prompt\" title=\"" + (voiceListening ? "Stop voice dictation" : "Dictate prompt (voice-to-text)") + "\">" + MIC_ICON + "</button>" +
      "<button type=button class=\"send stop\" data-action=stop-turn aria-label=\"Stop the agent\" title=\"Stop the agent\"" + (agentState.canStop ? "" : " hidden") + "><svg aria-hidden=true width=12 height=12 viewBox='0 0 12 12' fill=currentColor><rect x=2.5 y=2.5 width=7 height=7 rx=1.5 /></svg></button>" +
      "<button type=submit class=send aria-label=\"" + esc(m.actionLabel) + "\" title=\"" + esc(m.actionTitle) + "\">" + SEND_ICON + "</button></span></div></form>";
  }
  // What the next prompt is about: the selected frame.
  function syncAskAbout() {
    if (!$("#ask")) drawAsk();
    const name = askContext().name;
    $("#ask-whole").hidden = !pick;
    $("#ask-about").textContent = name ? "about " + name : "";
    $("#ask-about").title = name;
    $("#ask textarea").placeholder = name ? "Ask about " + name + "… (@ to reference)" : "Ask your agent… (@ to reference a component)";
  }

  // The agent menu: which agent answers, its model and how hard it thinks. An agent is asked what
  // it offers when it's opened here, which can take a moment, so that part fills in after.
  const CHEVRON = "<svg class=chev aria-hidden=true width=10 height=10 viewBox='0 0 10 10' fill=none stroke=currentColor stroke-width=1.4 stroke-linecap=round stroke-linejoin=round><path d='M2.5 4L5 6.5 7.5 4'/></svg>";
  let agentMenu = null;
  let modelFind = "";
  let agentAsk = 0;
  function openAgents() {
    if (!agentState.connected && agentState.canConfigure) return openSetup();
    const pop = $("#agents");
    if (!pop.hidden) return closeAgents();
    modelFind = "";
    const r = $("#ask").getBoundingClientRect();
    pop.style.width = r.width + "px";
    pop.style.left = r.left + "px";
    pop.style.bottom = innerHeight - r.top + 8 + "px";
    pop.style.maxHeight = r.top - 72 + "px";
    pop.innerHTML = "<p class=empty role=status>Looking for agents…</p>";
    pop.hidden = false;
    loadAgents("");
  }
  function closeAgents() {
    const pop = $("#agents");
    if (pop.hidden) return;
    const inside = pop.contains(document.activeElement);
    pop.hidden = true;
    agentAsk++;
    const b = $("[data-action=agents]");
    if (inside && b) b.focus();
  }
  let setupStep = "choose"; // "choose" | "key" | "model" | "test"
  let setupKey = "";
  let setupBaseUrl = "";
  let setupModel = "";
  let setupModelQuery = "";
  let setupModels = [];
  let setupModelsError = "";
  let setupModelsLoading = false;
  let setupTestState = "idle"; // "idle" | "testing" | "ok" | "error"
  let setupTestMsg = "";
  function openSetup() {
    const el = $("#setup-screen");
    if (!el) return;
    closeAgents();
    setupStep = "choose";
    setupTestState = "idle";
    setupTestMsg = "";
    setupModelsError = "";
    authError = "";
    el.hidden = false;
    if (!agentMenu) {
      el.innerHTML = "<div class=setup-card><div class=setup-head><div><span class=setup-brand><span class=logo aria-hidden=true><i></i><i></i></span>Diatomic</span><h2 id=setup-title>Connect an agent</h2><p>Checking available agents and credentials…</p></div><button type=button class=setup-close data-setup-action=close aria-label=Close>✕</button></div></div>";
    } else {
      renderSetup();
    }
    loadAgents("");
  }
  function closeSetup(remember) {
    const el = $("#setup-screen");
    if (!el || el.hidden) return;
    el.hidden = true;
    if (remember) {
      try { sessionStorage.setItem("dt-skip-setup", "1"); } catch {}
    }
  }
  function setupBack() {
    authError = "";
    if (setupStep === "test") setupStep = "model";
    else if (setupStep === "model") setupStep = "key";
    else setupStep = "choose";
    renderSetup();
  }
  function activeSetupProvider() {
    const auth = agentMenu && agentMenu.auth;
    const providers = (auth && auth.providers) || [];
    const pid = authProvider || (auth && auth.provider) || (providers[0] && providers[0].id) || "";
    return providers.find((x) => x.id === pid) || providers[0];
  }
  function setupFetchModels() {
    const p = activeSetupProvider();
    if (!p || setupModelsLoading) return;
    const keyInput = $("#setup-key");
    const baseInput = $("#setup-base-url");
    if (keyInput) setupKey = keyInput.value.trim();
    if (baseInput) setupBaseUrl = baseInput.value.trim();
    const auth = agentMenu && agentMenu.auth;
    const baseUrl = setupBaseUrl || (auth && p.id === auth.provider && auth.baseUrl ? auth.baseUrl : p.baseUrl);
    if (p.id === "custom" && !/^https?:\/\//i.test(baseUrl)) {
      authError = "Base URL must start with http:// or https://";
      renderSetup();
      return;
    }
    if (p.requiresKey && !setupKey && !p.configured) {
      authError = "Enter your " + p.label + " API key to continue.";
      renderSetup();
      return;
    }
    authError = "";
    setupModelsError = "";
    setupModels = [];
    setupModelsLoading = true;
    setupModel = setupModel || (auth && p.id === auth.provider && auth.model ? auth.model : p.defaultModel);
    setupModelQuery = "";
    setupStep = "model";
    renderSetup();
    fetch("/api/agents/models", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: p.id, apiKey: setupKey, baseUrl: setupBaseUrl }),
    }).then((r) => r.ok ? r.json() : r.text().then((m) => { throw new Error(m); }))
      .then((res) => {
        setupModelsLoading = false;
        setupModels = Array.isArray(res.models) ? res.models : [];
        setupModelsError = res.error || "";
        renderSetup();
      }).catch((e) => {
        setupModelsLoading = false;
        setupModelsError = e.message || "Could not fetch models.";
        renderSetup();
      });
  }
  function setupTestAndConnect() {
    const p = activeSetupProvider();
    if (!p || authBusy) return;
    const modelInput = $("#setup-model");
    if (modelInput) setupModel = modelInput.value.trim() || setupModel || p.defaultModel;
    authBusy = true;
    authError = "";
    setupStep = "test";
    setupTestState = "testing";
    setupTestMsg = "Verifying credentials and connecting to " + p.label + "…";
    renderSetup();
    fetch("/api/agents/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: p.id,
        apiKey: setupKey,
        baseUrl: setupBaseUrl,
        model: setupModel || p.defaultModel,
      }),
    }).then((r) => r.ok ? r.json() : r.text().then((m) => { throw new Error(m); }))
      .then((next) => {
        authBusy = false;
        authOpen = false;
        authProvider = next.auth && next.auth.provider ? next.auth.provider : p.id;
        setupKey = "";
        agentMenu = next;
        setupTestState = "ok";
        setupTestMsg = p.label + " (" + (setupModel || p.defaultModel) + ") is saved and connected.";
        renderAgents();
        renderSetup();
      }).catch((e) => {
        authBusy = false;
        setupTestState = "error";
        setupTestMsg = e.message || "Couldn't save credentials.";
        renderSetup();
      });
  }
  function renderSetup() {
    const el = $("#setup-screen"), m = agentMenu;
    if (!el || el.hidden || !m) return;
    const auth = m.auth;
    const providers = (auth && auth.providers) || [];
    const p = activeSetupProvider();
    const hasSaved = providers.some((x) => x.source === "saved");
    const stepOrder = ["choose", "key", "model", "test"];
    const stepLabels = ["Provider", "API key", "Model", "Connect"];
    const curIdx = stepOrder.indexOf(setupStep);
    const stepper = "<ol class=setup-steps aria-label=\"Setup steps\">" + stepLabels.map((lbl, i) => {
      const st = i < curIdx || (setupStep === "test" && setupTestState === "ok" && i === 3) ? "done" : i === curIdx ? "active" : "todo";
      return "<li class=setup-step data-state=" + st + "><b>" + (st === "done" ? "✓" : i + 1) + "</b><span>" + lbl + "</span></li>";
    }).join("") + "</ol>";
    let body = "";
    if (setupStep === "choose") {
      const agentsHtml = m.agents.length
        ? m.agents.map((a) =>
            "<div class=setup-agent-row data-state=ok><strong><i></i><span>" + esc(a.name) + "</span></strong>" +
            "<span class=setup-agent-meta>" + esc(a.id === "diatomic" && auth ? sourceLabel(auth.source) : (a.version ? "v" + a.version + " · Ready" : "Ready")) +
            (a.id !== m.active ? " <button type=button class=btn data-setup-agent=\"" + esc(a.id) + "\">Use</button>" : " · Active") + "</span></div>").join("")
        : "<div class=setup-agent-row data-state=none><strong><i></i><span>No agent connected yet</span></strong><span class=setup-agent-meta>Choose a provider below</span></div>";
      const cards = providers.map((x) =>
        "<button type=button data-setup-provider=\"" + esc(x.id) + "\" aria-pressed=\"" + (p && x.id === p.id ? "true" : "false") + "\"><span>" + esc(x.label) + "</span><small>" + esc(x.configured ? sourceLabel(x.source) : x.requiresKey ? "API key" : "URL / optional key") + "</small></button>").join("");
      body =
        "<section class=setup-section><h3>Agent status</h3><div class=setup-agents>" + agentsHtml + "</div></section>" +
        (providers.length ? "<section class=setup-section><h3>Choose an API provider</h3><div class=setup-providers role=group aria-label=Provider>" + cards + "</div></section>" : "") +
        "<div class=setup-foot><div class=setup-foot-actions>" +
          (p ? "<button type=button class=\"btn primary\" data-setup-action=next-key>Next: Enter key →</button>" : "") +
          (hasSaved ? "<button type=button class=btn data-setup-action=logout" + (authBusy ? " disabled" : "") + ">Log out</button>" : "") +
        "</div><button type=button class=ghost-btn data-setup-action=skip>Skip for now</button></div>";
    } else if (setupStep === "key" && p) {
      const baseVal = setupBaseUrl || (auth && p.id === auth.provider && auth.baseUrl ? auth.baseUrl : p.baseUrl);
      body =
        "<form class=setup-form id=setup-key-form>" +
        (p.id === "custom" ? "<label>Base URL<input id=setup-base-url name=baseUrl type=url autocomplete=off placeholder=\"" + esc(p.baseUrl) + "\" value=\"" + esc(baseVal) + "\"></label>" : "") +
        "<label>" + (p.requiresKey ? p.label + " API key" : "API key (optional)") +
        "<input id=setup-key name=apiKey type=password autocomplete=off spellcheck=false placeholder=\"" + (p.configured ? "Saved — enter a new key to replace, or leave blank" : "Paste your " + esc(p.label) + " API key") + "\" value=\"" + esc(setupKey) + "\"></label>" +
        (p.keyUrl ? "<p class=setup-hint>Get a key at <a href=\"" + esc(p.keyUrl) + "\" target=_blank rel=noreferrer>" + esc(p.keyUrl.replace(/^https?:\/\//, "")) + "</a>. Stored locally in ~/.config/diatomic/config.json (mode 0600).</p>" : "<p class=setup-hint>Stored locally in ~/.config/diatomic/config.json (mode 0600). Keys are never sent back to the browser.</p>") +
        (authError ? "<p class=agent-error role=alert>" + esc(authError) + "</p>" : "") +
        "<div class=setup-foot><div class=setup-foot-actions><button type=button class=btn data-setup-action=back>← Back</button><button type=submit class=\"btn primary\">Next: Pick model →</button></div><button type=button class=ghost-btn data-setup-action=skip>Skip for now</button></div></form>";
    } else if (setupStep === "model" && p) {
      const q = setupModelQuery.trim().toLowerCase();
      const hits = setupModels.filter((x) => !q || (x.name + " " + x.id).toLowerCase().indexOf(q) >= 0);
      const listHtml = setupModelsLoading
        ? "<div class=setup-check role=status>Fetching available models from " + esc(p.label) + "…</div>"
        : setupModels.length
          ? "<input id=setup-model-query type=search autocomplete=off spellcheck=false placeholder=\"Filter models…\" value=\"" + esc(setupModelQuery) + "\">" +
            "<div class=setup-models role=group aria-label=\"Available models\">" +
            (hits.slice(0, 120).map((x) => "<button type=button class=setup-model-opt data-setup-model=\"" + esc(x.id) + "\" aria-pressed=\"" + (x.id === setupModel ? "true" : "false") + "\"><span>" + esc(x.name) + "</span>" + (x.id === setupModel ? PASS_ICON : "") + "</button>").join("") || "<p class=empty>No matching models.</p>") +
            "</div>"
          : (setupModelsError ? "<p class=setup-hint>Couldn't fetch models (" + esc(setupModelsError) + "). Enter a model ID manually below.</p>" : "");
      body =
        "<form class=setup-form id=setup-model-form>" + listHtml +
        "<label>Model ID<input id=setup-model name=model type=text autocomplete=off spellcheck=false placeholder=\"" + esc(p.defaultModel) + "\" value=\"" + esc(setupModel || p.defaultModel) + "\"></label>" +
        "<div class=setup-foot><div class=setup-foot-actions><button type=button class=btn data-setup-action=back>← Back</button><button type=submit class=\"btn primary\"" + (setupModelsLoading ? " disabled" : "") + ">Test & connect →</button></div><button type=button class=ghost-btn data-setup-action=skip>Skip for now</button></div></form>";
    } else if (setupStep === "test") {
      const statusBox = setupTestState === "ok"
        ? "<div class=setup-ok role=status><strong>Connected</strong>" + esc(setupTestMsg) + "</div>"
        : setupTestState === "error"
          ? "<p class=agent-error role=alert>" + esc(setupTestMsg) + "</p>"
          : "<div class=setup-check role=status>" + esc(setupTestMsg) + "</div>";
      body =
        statusBox +
        "<div class=setup-foot><div class=setup-foot-actions>" +
          (setupTestState === "error" ? "<button type=button class=btn data-setup-action=back>← Back</button><button type=button class=\"btn primary\" data-setup-action=test-connect>Try again</button>" : "") +
          (setupTestState === "ok" ? "<button type=button class=\"btn primary\" data-setup-action=done>Start designing</button>" : "") +
        "</div><button type=button class=ghost-btn data-setup-action=skip>" + (setupTestState === "ok" ? "Close" : "Skip for now") + "</button></div>";
    }
    el.innerHTML =
      "<div class=setup-card>" +
        "<div class=setup-head><div><span class=setup-brand><span class=logo aria-hidden=true><i></i><i></i></span>Diatomic</span>" +
        "<h2 id=setup-title>Connect an agent</h2><p>Set up an AI provider right here in the preview — no terminal needed.</p></div>" +
        "<button type=button class=setup-close data-setup-action=close aria-label=Close>✕</button></div>" +
        stepper + body +
      "</div>";
  }
  function showAgents(res) {
    const mine = ++agentAsk;
    return res.then((r) => r.ok ? r.json() : r.text().then((m) => { throw new Error(m); })).then((next) => {
      if (mine !== agentAsk) return;
      agentMenu = next;
      renderAgents();
      renderSetup();
    }).catch((e) => { if (mine === agentAsk) { toast("Couldn't change the agent: " + e.message, false); if (agentMenu) { renderAgents(); renderSetup(); } } });
  }
  function loadAgents(id) { return showAgents(fetch("/api/agents" + (id ? "?agent=" + encodeURIComponent(id) : ""))); }
  function chooseAgent(change) {
    const next = Object.assign({ agent: agentMenu.shown }, change);
    if (change.agent && change.agent !== agentMenu.shown) {
      modelFind = "";
      agentMenu = Object.assign({}, agentMenu, { active: change.agent, shown: change.agent, models: [], efforts: [], error: "", model: "", effort: "", loading: true });
      renderAgents();
    }
    return showAgents(fetch("/api/agents", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(next) }));
  }
  function modelRows() {
    const m = agentMenu, q = modelFind.trim().toLowerCase();
    const row = (id, name, on) => "<button type=button class=opt data-model=\"" + esc(id) + "\" aria-pressed=" + (on ? "true" : "false") + " title=\"" + esc(name) + "\"><span>" + esc(name) + "</span>" + (on ? PASS_ICON : "") + "</button>";
    const hits = m.models.filter((x) => !q || (x.name + " " + x.id).toLowerCase().indexOf(q) >= 0);
    const rows = [];
    if (!q) rows.push(row("", "Default", !m.model));
    // A typed model that isn't in the list still shows as the one in use.
    if (!q && m.model && !m.models.some((x) => x.id === m.model)) rows.push(row(m.model, m.model, true));
    for (const x of hits.slice(0, 200)) rows.push(row(x.id, x.name, x.id === m.model));
    if (q && m.customModel && !m.models.some((x) => x.id.toLowerCase() === q)) rows.push(row(modelFind.trim(), "Use “" + modelFind.trim() + "”", false));
    return rows.join("") || "<p class=empty>No model matches.</p>";
  }
  let authOpen = false;
  let authProvider = "";
  let authError = "";
  let authBusy = false;
  function sourceLabel(source) {
    if (source === "saved") return "Saved key";
    if (source === "env") return "Environment key";
    if (source === "ant") return "ant CLI";
    return "Not signed in";
  }
  function agentStateHtml(m) {
    const active = m.agents.find((a) => a.id === m.shown);
    const hasAgents = m.agents.length > 0;
    const isOk = !!(active && !m.error && !m.loading);
    const isWarn = !!m.error || !hasAgents;
    const title = active ? active.name : "No agent connected";
    let detail = "";
    if (m.loading) detail = "Checking…";
    else if (m.error) detail = "Needs attention";
    else if (active && active.id === "diatomic" && m.auth) detail = sourceLabel(m.auth.source);
    else if (active) detail = active.version ? "Ready · v" + active.version : "Ready";
    else detail = "Set up below";
    return "<div class=agent-state data-ok=\"" + (isOk ? "true" : "false") + "\" data-warn=\"" + (isWarn ? "true" : "false") + "\"><strong><i></i><span>" + esc(title) + "</span></strong><span>" + esc(detail) + "</span></div>";
  }
  function agentAuthHtml(m) {
    const auth = m.auth;
    if (!auth || !auth.providers || !auth.providers.length) return "";
    const hasSaved = auth.providers.some((p) => p.source === "saved");
    const open = authOpen || m.agents.length === 0;
    const pid = authProvider || auth.provider || auth.providers[0].id;
    const p = auth.providers.find((x) => x.id === pid) || auth.providers[0];
    const current = auth.source !== "none" ? (auth.providers.find((x) => x.id === auth.provider)?.label || auth.provider) + " · " + sourceLabel(auth.source) : "Not signed in";
    let body = "";
    if (open) {
      const opts = auth.providers.map((x) => "<option value=\"" + esc(x.id) + "\"" + (x.id === p.id ? " selected" : "") + ">" + esc(x.label) + (x.configured ? " (" + sourceLabel(x.source) + ")" : "") + "</option>").join("");
      const baseVal = p.id === auth.provider && auth.baseUrl ? auth.baseUrl : p.baseUrl;
      const modelVal = p.id === auth.provider && auth.model ? auth.model : p.defaultModel;
      body = "<form class=agent-auth-form id=agent-auth-form>" +
        "<label>Provider<select id=auth-provider name=provider>" + opts + "</select></label>" +
        (p.id === "custom" ? "<label>Base URL<input id=auth-base-url name=baseUrl type=url autocomplete=off placeholder=\"" + esc(p.baseUrl) + "\" value=\"" + esc(baseVal) + "\"></label>" : "") +
        "<label>" + (p.requiresKey ? "API key" : "API key (optional)") + "<input id=auth-key name=apiKey type=password autocomplete=off spellcheck=false placeholder=\"" + (p.configured ? "Saved — enter a new key to replace" : "Paste your " + esc(p.label) + " key") + "\"></label>" +
        "<label>Model<input id=auth-model name=model type=text autocomplete=off spellcheck=false placeholder=\"" + esc(p.defaultModel) + "\" value=\"" + esc(modelVal) + "\"></label>" +
        (p.keyUrl ? "<p class=agent-auth-hint>Get a key at <a href=\"" + esc(p.keyUrl) + "\" target=_blank rel=noreferrer>" + esc(p.keyUrl.replace(/^https?:\/\//, "")) + "</a></p>" : "") +
        (authError ? "<p class=agent-error role=alert>" + esc(authError) + "</p>" : "") +
        "<div class=agent-auth-actions>" +
          "<button type=submit class=agent-save" + (authBusy ? " disabled" : "") + ">" + (authBusy ? "Saving…" : p.configured ? "Update & connect" : "Log in & connect") + "</button>" +
          (hasSaved ? "<button type=button class=\"agent-link danger\" data-auth-action=logout" + (authBusy ? " disabled" : "") + ">Log out</button>" : "") +
        "</div></form>";
    }
    return "<div class=agent-auth><div class=agent-auth-head><span><strong>Diatomic API</strong> · " + esc(current) + "</span>" +
      "<span class=agent-auth-actions>" +
        (!open && hasSaved ? "<button type=button class=\"agent-link danger\" data-auth-action=logout>Log out</button>" : "") +
        "<button type=button class=agent-link data-auth-action=setup>Setup screen</button>" +
        (m.agents.length > 0 ? "<button type=button class=agent-link data-auth-action=toggle>" + (open ? "Hide" : auth.source === "none" ? "Log in" : "Configure") + "</button>" : "") +
      "</span></div>" + body + "</div>";
  }
  function submitAgentLogin(form) {
    if (authBusy) return;
    authBusy = true;
    authError = "";
    const provider = form.provider.value;
    const apiKey = form.apiKey ? form.apiKey.value.trim() : "";
    const baseUrl = form.baseUrl ? form.baseUrl.value.trim() : "";
    const model = form.model ? form.model.value.trim() : "";
    renderAgents();
    renderSetup();
    fetch("/api/agents/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider, apiKey, baseUrl, model }),
    }).then((r) => r.ok ? r.json() : r.text().then((m) => { throw new Error(m); }))
      .then((next) => {
        authBusy = false;
        authOpen = false;
        authError = "";
        authProvider = next.auth && next.auth.provider ? next.auth.provider : "";
        agentMenu = next;
        renderAgents();
        closeSetup(false);
        toast("Connected to Diatomic API.", true);
      }).catch((e) => {
        authBusy = false;
        authError = e.message || "Couldn't save credentials.";
        renderAgents();
        renderSetup();
      });
  }
  function submitAgentLogout() {
    if (authBusy) return;
    authBusy = true;
    authError = "";
    renderAgents();
    renderSetup();
    fetch("/api/agents/logout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }).then((r) => r.ok ? r.json() : r.text().then((m) => { throw new Error(m); }))
      .then((next) => {
        authBusy = false;
        authOpen = next.agents.length === 0;
        authError = "";
        agentMenu = next;
        renderAgents();
        renderSetup();
        toast("Logged out of saved API keys.", true);
      }).catch((e) => {
        authBusy = false;
        authError = e.message || "Couldn't log out.";
        renderAgents();
        renderSetup();
      });
  }
  function renderAgents() {
    const pop = $("#agents"), m = agentMenu;
    if (pop.hidden) return;
    // Rendering again keeps the keyboard where it was.
    const at = document.activeElement && pop.contains(document.activeElement) ? document.activeElement : null;
    const key = at && ["agent", "model", "effort"].map((k) => at.dataset[k] !== undefined ? "[data-" + k + "=" + JSON.stringify(at.dataset[k]) + "]" : "").join("");
    const picked = m.models.find((x) => x.id === m.model);
    const levels = (picked && picked.efforts && picked.efforts.length ? picked : m).efforts;
    pop.innerHTML =
      agentStateHtml(m) +
      (m.agents.length ? "<div class=agent-tabs role=group aria-label=Agent>" + m.agents.map((a) =>
        "<button type=button data-agent=\"" + esc(a.id) + "\" aria-pressed=" + (a.id === m.shown ? "true" : "false") + (a.version ? " title=\"" + esc(a.name + " " + a.version) + "\"" : "") + ">" + esc(a.name) + "</button>").join("") + "</div>" : "") +
      (m.loading ? "<p class=empty role=status>Asking what it offers…</p>" : "") +
      (m.error ? "<p class=agent-error role=status>" + esc(m.error) + " Check that it works in your terminal, then choose it again.</p>" : "") +
      (m.models.length ? "<input id=model-find type=search autocomplete=off spellcheck=false aria-label=\"Find a model\" placeholder=\"" + (m.customModel ? "Find a model, or type its id" : "Find a model") + "\" value=\"" + esc(modelFind) + "\"><div class=opts role=group aria-label=Model>" + modelRows() + "</div>" : "") +
      (levels.length ? "<h4>Effort</h4><div class=efforts role=group aria-label=Effort>" + [{ id: "", name: "Default" }].concat(levels).map((l) =>
        "<button type=button data-effort=\"" + esc(l.id) + "\" aria-pressed=" + (l.id === (m.effort || "") ? "true" : "false") + ">" + esc(l.name) + "</button>").join("") + "</div>" : "") +
      agentAuthHtml(m);
    const next = (at && at.id === "model-find" && $("#model-find")) || (at && at.id && $("#" + at.id)) || (key && pop.querySelector(key)) || pop.querySelector("[data-agent][aria-pressed=true]");
    if (next) { next.focus(); if (next.id === "model-find") next.setSelectionRange(next.value.length, next.value.length); }
    const on = pop.querySelector(".opt[aria-pressed=true]");
    if (on && !modelFind) on.parentElement.scrollTop = on.offsetTop - 60;
  }
  function sendTurn(path, body, failed) {
    return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) =>
      r.ok ? r.json() : r.text().then((m) => { throw new Error(m); })).catch((e) => { toast(failed + ": " + e.message, false); });
  }
  function tweak(hint, body) {
    const open = sessionStorage.getItem("dt-tweak") === "1";
    return "<details class=tweak id=tweak" + (open ? " open" : "") + "><summary><span>Tweak by hand</span><span class=dim>" + esc(hint) + "</span></summary><div class=tweak-body>" + body + "</div></details>";
  }
  function themeFields(theme) {
    return "<h4>Colour</h4>" + field("Brand", "<span class=color><input type=color data-k=seed value=\"" + esc(theme.seed) + "\" aria-label=\"Brand colour\">" + text("seed", theme.seed) + "</span>") +
      "<h4>Shape</h4>" + field("Radius", slider("radius", theme.radius, 0, 24, 1, "px")) +
      "<h4>Motion</h4>" + field("Duration", slider("motionDuration", theme.motionDuration, 0, 600, 10, "ms")) +
      field("Easing", easingSelect("motionEasing", theme.motionEasing)) +
      "<details class=more-fields><summary>Type and spacing</summary>" +
      field("Grid", slider("spacingBase", theme.spacingBase, 2, 12, 1, "px")) +
      field("Body text", slider("typeBase", theme.typeBase, 12, 22, 1, "px")) +
      field("Type ratio", slider("typeRatio", theme.typeRatio, 1.05, 1.6, 0.005)) +
      field("Font", text("fontFamily", theme.fontFamily)) +
      "<p class=note>The agent takes sizes from these. You rarely need to change them.</p></details>";
  }

  function previewControls(slug) {
    const m = frameMode(slug);
    const d = frameDevice(slug);
    return "<section class=ins-sec><h3>Preview</h3><div class=ins-preview-controls>" +
      "<div class=\"seg seg-full\" role=group aria-label=\"Frame theme\">" +
        "<button type=button data-mode=light aria-pressed=\"" + (m === "light" ? "true" : "false") + "\" title=\"Show frame in light mode\">Light</button>" +
        "<button type=button data-mode=dark aria-pressed=\"" + (m === "dark" ? "true" : "false") + "\" title=\"Show frame in dark mode\">Dark</button>" +
      "</div>" +
      "<div class=\"seg seg-full\" role=group aria-label=\"Frame viewport\">" +
        "<button type=button data-device=desktop aria-pressed=\"" + (d === "desktop" ? "true" : "false") + "\" title=\"Desktop, 1280 × 800\">Desktop</button>" +
        "<button type=button data-device=tablet aria-pressed=\"" + (d === "tablet" ? "true" : "false") + "\" title=\"Tablet, 768 × 1024\">Tablet</button>" +
        "<button type=button data-device=mobile aria-pressed=\"" + (d === "mobile" ? "true" : "false") + "\" title=\"Mobile, 390 × 844\">Mobile</button>" +
      "</div>" +
    "</div></section>";
  }

  function renderInspector() {
    syncAskAbout();
    const el = $("#inspector");
    if (!el) return;
    const spec = data.specs[selected];
    const theme = data.theme;
    const app = !spec && selected ? frames().find((f) => f.dataset.slug === selected && f.classList.contains("app")) : null;
    if (app) {
      const list = liveFindings.get(selected) || [];
      const info = (data.app || {})[selected] || {};
      const name = app.dataset.name, file = app.dataset.file;
      const lede = info.route
        ? "A page from your project, rendered with your CSS. Ask your agent for changes and they show up here."
        : "From your project, rendered with your CSS. Ask your agent for changes and they show up here.";
      const loaded = liveFindings.has(selected);
      const pass = !loaded ? "Checking…" : list.length ? "Everything else passes and renders" : "Text contrast passes, and it renders";
      const props = info.props && Object.keys(info.props).length
        ? "<h4>Variants</h4>" + Object.keys(info.props).map((k) => field(k, "<span class=chips>" + info.props[k].map((v) => "<span class=chip>" + esc(v) + "</span>").join("") + "</span>")).join("") : "";
      const parts = info.parts && info.parts.length ? "<h4>Parts</h4><p class=note>" + info.parts.map(esc).join(", ") + "</p>" : "";
      el.innerHTML = head(name, lede) + previewControls(selected) + checks(list.map((f) => ({ title: f })), pass, name, file) + commentList(selected) +
        tweak(props ? "variants, parts" : "source", props + parts + "<p class=note>Rendered from <code>" + esc(file) + "</code>" +
          (info.stories ? " using <code>" + esc(info.stories) + "</code>" : "") + ". Edit the source, or ask your agent to, and it updates here.</p>");
      el.dataset.target = selected;
      return;
    }
    if (!spec) {
      const tpl = $("#overview");
      fixes = [];
      el.innerHTML = head("Overview",
        "Select a frame to audit it, or open the Brand page to manage colour, typography and guidelines.") +
        (tpl ? tpl.innerHTML : "");
      el.dataset.target = "overview";
      syncArrange();
      return;
    }
    const kind = data.kinds[spec.kind];
    const m = spec.motion || {};
    const expanded = layout.expanded.indexOf(selected) >= 0;
    const found = (data.findings || {})[selected] || [];
    const total = spec.variants.intent.length * spec.variants.size.length * spec.states.length;
    const flagged = new Set(found.map((f) => f.instance)).size;
    const label = (inst) => inst === "*" ? spec.name : inst.split("/").filter((p) => p && p !== "default").join(" · ") || spec.name;
    let content = field(spec.kind === "card" ? "Title" : spec.kind === "input" ? "Label" : "Text", text("label", spec.label));
    if (spec.kind === "input") content += field("Placeholder", text("placeholder", spec.placeholder)) + field("Help", text("description", spec.description));
    if (spec.kind === "card") content += field("Body", text("description", spec.description));
    if (spec.kind === "button") content += field("Icon", "<select data-k=icon>" + ["none", "leading", "trailing", "only"].map((o) => "<option" + (spec.icon === o ? " selected" : "") + ">" + o + "</option>").join("") + "</select>");
    const file = spec.source ? spec.source.file : "";
    el.innerHTML = head(spec.name, (file ? "From <code>" + esc(file) + "</code>. " : "Designed in Diatomic. ") + "Ask your agent for changes, or tweak it by hand below.") +
      checks(found.map((f) => ({ title: label(f.instance), detail: f.message })),
        total - flagged > 0 ? (flagged ? (total - flagged) + " other variants pass" : "All " + total + " variants pass") : "", spec.name, file) +
      commentList(selected) +
      tweak("radius, colour, motion",
        "<label class=switch><input type=checkbox data-k=expanded" + (expanded ? " checked" : "") + "> Show all states on the canvas</label>" +
        "<h4>Content</h4>" + content +
        "<h4>Variants</h4>" + field("Intent", chips("intent", kind.intents, spec.variants.intent)) +
        field("Size", chips("size", kind.sizes, spec.variants.size)) +
        field("States", chips("states", kind.states, spec.states)) +
        "<h4>Motion</h4>" + field("Duration", slider("m.duration", m.duration != null ? m.duration : theme.motionDuration, 0, 600, 10, "ms")) +
        field("Easing", easingSelect("m.easing", m.easing || "", theme.motionEasing)) +
        field("Press scale", slider("m.pressScale", m.pressScale != null ? m.pressScale : (spec.kind === "button" ? 0.98 : 1), 0.8, 1.05, 0.005)) +
        field("Hover lift", slider("m.hoverLift", m.hoverLift != null ? m.hoverLift : (spec.kind === "card" ? 2 : 0), 0, 8, 1, "px")) +
        "<p class=note><button class=btn data-action=reset-motion>Use theme motion</button></p>" +
        "<p class=\"note bad\" id=inspector-error></p>");
    el.dataset.target = selected;
  }

  // Copy text for the person's agent, and say so.
  function copy(textToCopy, done) {
    if (!textToCopy) return;
    const ok = () => toast(done, true);
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(textToCopy).then(ok, () => fallback());
    else fallback();
    function fallback() {
      const ta = document.createElement("textarea");
      ta.value = textToCopy; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); ok(); } catch { toast("Couldn't copy. Select the text and copy it yourself.", false); }
      ta.remove();
    }
  }
  let mentionState = null; // { start, end, items, idx }
  function formatMention(name) {
    const clean = String(name || "").trim();
    if (!clean) return "";
    return /[\s[\]]/.test(clean) ? "@[" + clean + "]" : "@" + clean;
  }
  function mentionTargets() {
    const seen = new Set();
    const out = [];
    for (const f of allFrames()) {
      const name = f.dataset.name || f.dataset.slug;
      if (!name) continue;
      const spec = data.specs[f.dataset.slug];
      const file = f.dataset.file || (spec && spec.source ? spec.source.file : "") || "";
      const key = name.toLowerCase() + "|" + file.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name: name, file: file, slug: f.dataset.slug, kind: f.dataset.kind || "component" });
    }
    return out;
  }
  function findMentionQuery(ta) {
    if (!ta) return null;
    const pos = typeof ta.selectionStart === "number" ? ta.selectionStart : ta.value.length;
    const before = ta.value.slice(0, pos);
    const m = /(?:^|[\s(])@([^\s@\[\]]*)$/.exec(before);
    if (!m) return null;
    const query = m[1];
    return { start: pos - query.length - 1, end: pos, query: query };
  }
  function closeMentionPop() {
    mentionState = null;
    const pop = $("#mention-pop");
    if (pop) { pop.hidden = true; pop.innerHTML = ""; }
  }
  function renderMentionPop() {
    const pop = $("#mention-pop");
    if (!pop || !mentionState || !mentionState.items.length) {
      if (pop) { pop.hidden = true; pop.innerHTML = ""; }
      return;
    }
    pop.innerHTML = mentionState.items.map((item, i) =>
      "<button type=button role=option aria-selected=\"" + (i === mentionState.idx ? "true" : "false") + "\" class=\"mention-opt" + (i === mentionState.idx ? " active" : "") + "\" data-mention-idx=\"" + i + "\">" +
      "<span class=m-name>" + esc(formatMention(item.name)) + "</span>" +
      (item.file ? "<span class=m-file>" + esc(item.file) + "</span>" : "") +
      "</button>"
    ).join("");
    pop.hidden = false;
    const act = pop.querySelector(".active");
    if (act && act.scrollIntoView) act.scrollIntoView({ block: "nearest" });
  }
  function updateMentionPop(ta) {
    const found = findMentionQuery(ta);
    if (!found) { closeMentionPop(); return; }
    const q = found.query.toLowerCase();
    const hits = mentionTargets().filter((t) =>
      !q || t.name.toLowerCase().indexOf(q) >= 0 || t.file.toLowerCase().indexOf(q) >= 0
    ).sort((a, b) => {
      const ap = a.name.toLowerCase().indexOf(q) === 0 ? 0 : 1;
      const bp = b.name.toLowerCase().indexOf(q) === 0 ? 0 : 1;
      return ap - bp || a.name.localeCompare(b.name);
    }).slice(0, 8);
    if (!hits.length) { closeMentionPop(); return; }
    const prev = mentionState && mentionState.items[mentionState.idx];
    const idx = prev ? Math.max(0, hits.findIndex((h) => h.slug === prev.slug && h.name === prev.name)) : 0;
    mentionState = { start: found.start, end: found.end, items: hits, idx: idx };
    renderMentionPop();
  }
  function applyMention(idx) {
    const ta = $("#ask textarea");
    if (!ta || !mentionState) return;
    const item = mentionState.items[idx];
    if (!item) return;
    const token = formatMention(item.name) + " ";
    const next = ta.value.slice(0, mentionState.start) + token + ta.value.slice(mentionState.end);
    const caret = mentionState.start + token.length;
    ta.value = next;
    askDraft = next;
    ta.focus();
    ta.setSelectionRange(caret, caret);
    closeMentionPop();
  }
  function referencedComponentsText(text) {
    const targets = mentionTargets();
    if (!targets.length || !text || text.indexOf("@") < 0) return "";
    const matched = [];
    const seen = new Set();
    const re = /@\[([^\]]+)\]|@([A-Za-z0-9_.-]+)/g;
    let m;
    while ((m = re.exec(text))) {
      const raw = (m[1] || m[2] || "").trim().toLowerCase();
      if (!raw) continue;
      for (const t of targets) {
        if (t.name.toLowerCase() === raw && !seen.has(t.slug)) {
          seen.add(t.slug);
          matched.push(t.name + (t.file ? " (" + t.file + ")" : ""));
        }
      }
    }
    return matched.length ? "Referenced components: " + matched.join(", ") + "." : "";
  }
  function askContext() {
    const f = allFrames().find((x) => x.dataset.slug === selected);
    const spec = data.specs[selected];
    if (pick && pick.slug === selected) return { name: pickName(pick), file: pick.file || (f && f.dataset.file) || "" };
    return {
      name: f ? f.dataset.name : spec ? spec.name : "",
      file: f && f.dataset.file ? f.dataset.file : spec && spec.source ? spec.source.file : "",
    };
  }
  // What a prompt is about, in a line: the picked component or element, and the frame it's in.
  function aboutText(slug, target) {
    const f = frameOf(slug), spec = data.specs[slug];
    const name = f ? f.dataset.name : spec ? spec.name : slug;
    const file = f && f.dataset.file ? f.dataset.file : spec && spec.source ? spec.source.file : "";
    const frame = name + (file ? " (" + file + ")" : "");
    if (!target) return "This is about " + frame + ".";
    const at = target.file ? target.file + (target.line ? ":" + target.line : "") : "";
    const what = target.kind === "element" ? "the <" + target.name + "> element" + (target.text ? " “" + target.text + "”" : "") : target.name;
    if (target.kind !== "element" && target.name === name) return "This is about " + frame + ".";
    return "This is about " + what + (at ? " (" + at + ")" : "") + ", shown in " + frame + ".";
  }
  function askPrompt() {
    const body = askDraft.trim();
    const refs = referencedComponentsText(body);
    const ctxLine = askContext().name ? aboutText(selected, pick ? pickTarget(pick) : undefined) : "";
    const extra = [refs, ctxLine].filter(Boolean).join("\n");
    if (!extra) return body;
    const about = body + "\n\n" + extra;
    // A connected agent has Diatomic's own instructions; one it's pasted into may not.
    return agentState.connected ? about
      : about + " It's open in the Diatomic preview. Use the Diatomic MCP tools to see it render and check it after your change.";
  }
  document.addEventListener("submit", (e) => {
    if (e.target.id !== "ask") return;
    e.preventDefault();
    closeMentionPop();
    const ta = e.target.querySelector("textarea");
    if (!askDraft.trim()) { if (ta) ta.focus(); return; }
    const text = askPrompt();
    if (!agentState.connected) {
      copy(text, "Prompt copied. Paste it to your agent.");
      return;
    }
    const btn = e.target.querySelector(".send:not(.stop)");
    const ctx = askContext();
    if (btn) btn.disabled = true;
    fetch("/api/prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: text, shown: askDraft.trim(), slug: selected, name: ctx.name, file: ctx.file }),
    }).then((r) => {
      if (r.ok) return r.json().then((res) => ({ ok: true, res: res }));
      return r.text().then((msg) => ({ ok: false, status: r.status, msg: msg }));
    }).then((out) => {
      if (btn) btn.disabled = false;
      if (out.ok) {
        const sent = askDraft.trim();
        if (sent && promptHistory[promptHistory.length - 1] !== sent) promptHistory.push(sent);
        promptHistIdx = -1;
        askDraft = "";
        if (ta) ta.value = "";
        toast(out.res && out.res.queued ? (agentState.whileBusy === "queue" ? "Your agent does this next." : "Sent to steer your agent.") : "Sent to your agent.", true);
      } else if (out.status === 503) {
        agentState = { connected: false };
        syncAskStatus();
        syncChatFeed();
        copy(text, "Agent disconnected — prompt copied instead.");
      } else {
        toast("Couldn't send prompt: " + (out.msg || "HTTP " + out.status), false);
      }
    }).catch(() => {
      if (btn) btn.disabled = false;
      agentState = { connected: false };
      syncAskStatus();
      syncChatFeed();
      copy(text, "Agent disconnected — prompt copied instead.");
    });
  });
  document.addEventListener("input", (e) => {
    if (e.target.closest && e.target.closest("#ask")) {
      askDraft = e.target.value;
      promptHistIdx = -1;
      if (e.target.tagName === "TEXTAREA") updateMentionPop(e.target);
    }
    if (e.target.id === "find") filterFrames();
    if (e.target.id === "model-find") { modelFind = e.target.value; const list = $("#agents .opts"); list.innerHTML = modelRows(); list.scrollTop = 0; }
    if (e.target.id === "setup-model-query") {
      setupModelQuery = e.target.value;
      const list = $("#setup-screen .setup-models");
      if (list) {
        const q = setupModelQuery.trim().toLowerCase();
        const hits = setupModels.filter((x) => !q || (x.name + " " + x.id).toLowerCase().indexOf(q) >= 0);
        list.innerHTML = hits.slice(0, 120).map((x) => "<button type=button class=setup-model-opt data-setup-model=\"" + esc(x.id) + "\" aria-pressed=\"" + (x.id === setupModel ? "true" : "false") + "\"><span>" + esc(x.name) + "</span>" + (x.id === setupModel ? PASS_ICON : "") + "</button>").join("") || "<p class=empty>No matching models.</p>";
      }
    }
  });
  document.addEventListener("click", (e) => {
    const opt = e.target.closest && e.target.closest("[data-mention-idx]");
    if (opt) {
      e.preventDefault();
      applyMention(parseInt(opt.dataset.mentionIdx, 10));
      return;
    }
    if (mentionState && !(e.target.closest && e.target.closest("#ask"))) closeMentionPop();
  });
  document.addEventListener("change", (e) => {
    if (e.target.id === "auth-provider") { authProvider = e.target.value; authError = ""; renderAgents(); }
  });
  document.addEventListener("submit", (e) => {
    if (e.target && e.target.id === "agent-auth-form") {
      e.preventDefault();
      submitAgentLogin(e.target);
    } else if (e.target && e.target.id === "setup-key-form") {
      e.preventDefault();
      setupFetchModels();
    } else if (e.target && e.target.id === "setup-model-form") {
      e.preventDefault();
      setupTestAndConnect();
    }
  });
  document.addEventListener("keydown", (e) => {
    const askForm = e.target.closest && e.target.closest("#ask");
    if (!askForm) return;
    if (mentionState && mentionState.items.length) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        mentionState.idx = (mentionState.idx + 1) % mentionState.items.length;
        renderMentionPop();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        mentionState.idx = (mentionState.idx - 1 + mentionState.items.length) % mentionState.items.length;
        renderMentionPop();
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        applyMention(mentionState.idx);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeMentionPop();
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      askForm.requestSubmit();
      return;
    }
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && promptHistory.length && e.target.tagName === "TEXTAREA") {
      const ta = e.target;
      if (e.key === "ArrowUp" && ta.selectionStart === 0 && ta.selectionEnd === 0) {
        e.preventDefault();
        promptHistIdx = promptHistIdx < 0 ? promptHistory.length - 1 : Math.max(0, promptHistIdx - 1);
        ta.value = promptHistory[promptHistIdx] || "";
        askDraft = ta.value;
      } else if (e.key === "ArrowDown" && promptHistIdx >= 0 && ta.selectionStart === ta.value.length) {
        e.preventDefault();
        promptHistIdx++;
        if (promptHistIdx >= promptHistory.length) { promptHistIdx = -1; ta.value = ""; }
        else ta.value = promptHistory[promptHistIdx] || "";
        askDraft = ta.value;
      }
    }
  });
  document.addEventListener("toggle", (e) => {
    if (e.target.id === "tweak") sessionStorage.setItem("dt-tweak", e.target.open ? "1" : "0");
  }, true);

  function fail(message) {
    const e = $("#inspector-error");
    if (e) e.textContent = message;
  }

  function onInspectorInput(e) {
    const t = e.target;
    const k = t.dataset && t.dataset.k;
    if (!k) return;
    // Keep a slider and its number box in step.
    for (const twin of $$("#inspector [data-k=\"" + k + "\"]")) if (twin !== t && twin.type !== "checkbox" && twin.tagName === "INPUT" && t.tagName === "INPUT") twin.value = t.value;
    const target = $("#inspector").dataset.target;
    if (target === "theme") {
      if (k === "seed" && !/^#[0-9a-fA-F]{6}$/.test(t.value)) return;
      if (k === "seed") for (const x of $$("#inspector [data-k=seed]")) if (x !== t) x.value = t.value;
      const value = t.type === "range" || t.type === "number" ? parseFloat(t.value) : t.value;
      if (typeof value === "number" && isNaN(value)) return;
      const patch = {}; patch[k] = value;
      data.theme[k] = value;
      later(() => post("/api/theme", patch).catch(saveFailed));
      return;
    }
    const spec = data.specs[target];
    if (!spec) return;
    if (k === "expanded") { toggleExpanded(target); return; }
    const next = JSON.parse(JSON.stringify(spec));
    delete next.slug;
    if (k === "intent" || k === "size" || k === "states") {
      const values = $$("#inspector input[data-k=\"" + k + "\"]:checked").map((x) => x.value);
      if (!values.length) { t.checked = true; return; }
      if (k === "states") next.states = values; else next.variants[k] = values;
    } else if (k.indexOf("m.") === 0) {
      const name = k.slice(2);
      next.motion = next.motion || {};
      if (name === "easing") { if (t.value) next.motion.easing = t.value; else delete next.motion.easing; }
      else { const v = parseFloat(t.value); if (isNaN(v)) return; next.motion[name] = v; }
    } else if (k === "icon") next.icon = t.value;
    else next[k] = t.value;
    data.specs[target] = Object.assign(next, { slug: target });
    later(() => {
      const body = JSON.parse(JSON.stringify(next)); delete body.slug;
      post("/api/component", { spec: body }).then(() => fail("")).catch(() => fail("Couldn't save that value."));
    });
  }

  function syncArrange() {
    for (const b of $$("[data-arrange]")) b.setAttribute("aria-pressed", b.dataset.arrange === layout.arrange ? "true" : "false");
  }

  // ---- Frames panel and panels -------------------------------------------------------------
  // Long groups fold under "N more"; the search shows every match. "[" and "]" hide the frames
  // panel and the right-hand one, kept for every project in this browser.
  function setGroup(g, on) {
    if (!g) return;
    g.classList.toggle("open", on);
    sessionStorage.setItem("dt-group-" + g.dataset.group, on ? "1" : "0");
    const more = g.querySelector(".more");
    if (more) more.textContent = on ? "Show less" : more.dataset.more;
  }
  function restoreGroups() {
    for (const g of $$("#side .group")) if (sessionStorage.getItem("dt-group-" + g.dataset.group) === "1") setGroup(g, true);
  }
  function filterFrames() {
    const input = $("#find");
    const q = input ? input.value.trim().toLowerCase() : "";
    const side = $("#side");
    side.classList.toggle("searching", !!q);
    const clearBtn = $("#find-clear");
    if (clearBtn) clearBtn.hidden = !q;
    for (const b of $$("#side [data-find-active]")) delete b.dataset.findActive;
    let totalHits = 0;
    for (const g of $$("#side .group")) {
      let any = false;
      for (const li of Array.from(g.querySelectorAll("li"))) {
        const b = li.querySelector("[data-select]");
        const hit = !q || (b.textContent + " " + (b.title || "")).toLowerCase().indexOf(q) >= 0;
        li.hidden = !hit;
        any = any || hit;
        if (hit) totalHits++;
      }
      g.classList.toggle("none", !any);
    }
    const empty = $("#find-empty");
    if (empty) empty.hidden = !q || totalHits > 0;
  }
  // On the right, a strip of icons opens one of two panels: the selected component, or the chat.
  const DOCKS = { component: "#inspector", ask: "#ask-panel" };
  let panels = JSON.parse(localStorage.getItem("dt-panels") || "{}");
  panels = { side: panels.side !== false, dock: panels.dock !== undefined ? panels.dock : panels.inspector === false ? "" : "component", last: panels.last || "component" };
  let hintTimer = 0;
  function setPanel(which, on) {
    // The canvas takes its new size at once and the panel slides over it, so the frames stay
    // where they are on screen and nothing is laid out again on the way.
    const before = canvas.getBoundingClientRect().left;
    panels[which] = on;
    localStorage.setItem("dt-panels", JSON.stringify(panels));
    applyPanels();
    stopGlide();
    view.x += before - canvas.getBoundingClientRect().left;
    apply();
    if (autoFit) fit(frames(), 1, true);
    const hint = $("#panels-hint");
    if (hint) {
      hint.hidden = panels.side || !!panels.dock;
      clearTimeout(hintTimer);
      if (!hint.hidden) hintTimer = setTimeout(() => { hint.hidden = true; }, 5000);
    }
  }
  function setDock(name, focus) {
    const swap = panels.dock && name;
    if (name) panels.last = name;
    closeAgents();
    if (name === "ask") unread = false;
    setPanel("dock", name);
    if (swap && !calm()) $(DOCKS[name]).animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 120, easing: EASE });
    if (focus && name === "ask") $("#ask textarea").focus();
  }
  function toggleDock() { setDock(panels.dock ? "" : panels.last); }
  function applyPanels() {
    document.documentElement.classList.toggle("no-side", !panels.side);
    document.documentElement.dataset.dock = panels.dock;
    const s = $("[data-action=toggle-side]");
    if (s) { s.setAttribute("aria-pressed", panels.side ? "true" : "false"); s.title = (panels.side ? "Hide" : "Show") + " frames ([)"; }
    syncRail();
  }
  // The chat's icon shows that the agent is working, or has replied, while its panel is closed.
  function syncRail() {
    for (const b of $$("#rail [data-dock]")) {
      const on = panels.dock === b.dataset.dock;
      const ask = b.dataset.dock === "ask";
      const working = ask && !on && !!(agentState.connected && agentState.busy);
      const name = ask ? "Ask your agent" : "Component";
      b.setAttribute("aria-expanded", on ? "true" : "false");
      b.dataset.busy = working ? "true" : "false";
      b.dataset.unread = ask && !on && unread ? "true" : "false";
      b.setAttribute("aria-label", name + (working ? ", working" : ask && !on && unread ? ", new reply" : ""));
      b.title = (on ? "Hide " + (ask ? "chat" : "component") : name) + (on || (!panels.dock && panels.last === b.dataset.dock) ? " (])" : "");
    }
  }

  // ---- Stepper -------------------------------------------------------------------------------
  // Steps through the frames in the frames panel's order. While you look at one frame at a
  // time, stepping swaps it for the next; with more open, it adds the next one.
  function togglePrototype(slug, frame, on) {
    post("/api/prototypes", {
      action: on ? "flag" : "unflag",
      slug: slug,
      ...(frame && frame.dataset.file ? { file: frame.dataset.file } : {}),
      ...(frame && frame.dataset.name ? { name: frame.dataset.name } : {}),
    })
      .then(() => { toast(on ? "Marked as prototype" : "Removed prototype flag", true); reload(); })
      .catch(saveFailed);
  }

  function order() {
    const have = new Set(allFrames().map((f) => f.dataset.slug));
    const seen = new Set();
    return $$("#side [data-select]").map((b) => b.dataset.select).filter((s) => {
      if (!have.has(s) || seen.has(s)) return false;
      seen.add(s);
      return true;
    });
  }
  function step(d) {
    const o = order();
    if (!o.length) return;
    let i = o.indexOf(selected);
    i = i < 0 ? (d > 0 ? 0 : o.length - 1) : (i + d + o.length) % o.length;
    const slug = o[i];
    const target = allFrames().find((f) => f.dataset.slug === slug);
    const shownApp = frames().filter((f) => f.classList.contains("app"));
    if (target && target.classList.contains("app") && !data.showAll && shownApp.length <= 1) {
      open = new Set([slug]); saveOpen(); applyOpen(); place();
    }
    select(slug, true);
  }
  function updateStepper() {
    const el = $("#step-pos");
    if (!el) return;
    const o = order();
    const i = o.indexOf(selected);
    el.innerHTML = i >= 0 ? "<b>" + (i + 1) + "</b> of " + o.length : o.length + (o.length === 1 ? " frame" : " frames");
  }

  function init(first) {
    rebuildFrameIndex();
    applyPanels();
    restoreGroups();
    filterFrames();
    syncArrange();
    applyOpen();
    place(!first);
    if (first && !view) fit(frames());
    else apply();
    select(frames().some((f) => f.dataset.slug === selected) ? selected : "");
    for (const f of allFrames()) if (liveFindings.has(f.dataset.slug)) showLiveFindings(f);
    updateStatus();
    if (!frames().length && allFrames().length) select(allFrames()[0].dataset.slug, false);
    // ?open=<file or name>: show that frame first (diatomic preview src/components/button.tsx).
    const want = first ? new URLSearchParams(location.search).get("open") : null;
    if (want) {
      const w = want.toLowerCase().replace(/\\/g, "/");
      const f = allFrames().find((x) => x.dataset.slug === w || (x.dataset.file || "").toLowerCase() === w ||
        (x.dataset.name || "").toLowerCase() === w || (x.dataset.file || "").toLowerCase().endsWith("/" + w));
      if (f) { openFrames([f.dataset.slug]); select(f.dataset.slug, true); }
      history.replaceState(null, "", location.pathname);
    }
    checkOpening();
  }

  // The newest iframe of a frame's live component, whether or not it has been opened yet.
  function liveFrameOf(f) {
    const waiting = f.querySelector("template[data-live]");
    const root = waiting ? waiting.content : f;
    return root.querySelector("iframe.incoming") || root.querySelector("iframe.live-frame");
  }
  // Frames of the project's own components keep their iframe when its address is unchanged, so
  // a reload for a comment or a drag doesn't re-render every component.
  function swapFrames(next) {
    if (!next) return;
    const world = $("#world");
    const old = new Map();
    for (const f of Array.from(world.children)) old.set(f.dataset.slug, f);
    const kept = new Set();
    const sizes = new Map();
    for (const nf of Array.from(next.children)) {
      const cur = old.get(nf.dataset.slug);
      const a = cur && liveFrameOf(cur), b = liveFrameOf(nf);
      if (a && b && a.dataset.src === b.dataset.src) {
        // Same component build: update the title and pins around the frame, keep the frame.
        refreshTitle(cur, nf);
        kept.add(cur);
        showLiveFindings(cur);
      } else if (a && b && a.getAttribute("src") && !cur.hidden && cur.dataset.kind === nf.dataset.kind) {
        // A new build of the same component: load it behind the one on screen, then crossfade.
        refreshTitle(cur, nf);
        const pending = cur.querySelector("iframe.incoming");
        if (pending) pending.remove();
        loadIncoming(cur, document.importNode(b, true));
        kept.add(cur);
      } else if (cur) sizes.set(nf.dataset.slug, sizeOf(cur.querySelector(".frame-body")));
    }
    for (const f of Array.from(world.children)) if (!kept.has(f)) f.remove();
    for (const nf of Array.from(next.children)) {
      const cur = old.get(nf.dataset.slug);
      if (cur && kept.has(cur)) continue;
      const added = world.appendChild(document.importNode(nf, true));
      // A frame that was already here (a spec whose states were expanded) eases to its new size.
      const from = sizes.get(nf.dataset.slug);
      if (from) { easeBody(added.querySelector(".frame-body"), from); }
    }
    if (sizes.size) afterResize();
    rebuildFrameIndex();
  }
  function refreshTitle(cur, nf) {
    cur.querySelector(".frame-title").innerHTML = nf.querySelector(".frame-title").innerHTML;
    for (const p of Array.from(cur.querySelectorAll(".cpin"))) p.remove();
    for (const p of Array.from(nf.querySelectorAll(".cpin"))) cur.querySelector(".frame-body").appendChild(p);
  }
  function loadIncoming(frame, iframe) {
    const shown = frame.querySelector("iframe.live-frame");
    iframe.classList.add("incoming");
    // Same window as the one on screen, so it lays out as it will be shown.
    iframe.style.cssText = shown.style.cssText;
    iframe.removeAttribute("loading");
    iframe.dataset.modeBound = "1";
    bindLoad(frame, iframe);
    // A build that never reports still has to replace the old one.
    iframe.addEventListener("load", () => setTimeout(() => { if (iframe.isConnected) showIncoming(frame, iframe); }, 3000), { once: true });
    frame.querySelector(".frame-body").appendChild(iframe);
    iframe.setAttribute("src", iframe.dataset.src);
  }
  function showIncoming(frame, iframe) {
    if (!iframe.classList.contains("incoming")) return;
    iframe.classList.remove("incoming");
    for (const old of Array.from(frame.querySelectorAll("iframe.live-frame"))) {
      if (old === iframe) continue;
      old.className = "outgoing";
      const done = () => old.remove();
      if (calm()) done();
      else old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FRAME_MS, easing: EASE, fill: "forwards" }).finished.then(done, done);
    }
  }

  // Each live frame reports its size and findings once its component renders.
  const liveFindings = new Map();
  const liveSized = new Set();
  let focusAfterResize = "";
  let recentFocus = "";
  let recentFocusAt = 0;
  // Where the focused frame was last placed, and the wait before going to one with no size yet.
  let focusPos = null;
  let focusTimer = 0;
  let pendingRefitSlug = "";
  let replaceTimer = 0;
  let keepSlug = "";
  // Nothing eases into place behind the opening screen either.
  const calm = () => opening || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // The motion tokens in gallery.ts, for what's animated from here: --m-frame, --m-view, --ease.
  const FRAME_MS = 200, VIEW_MS = 240;
  const EASE = "cubic-bezier(0.2, 0, 0, 1)";

  // Ease a frame's box from a size to the one it has now. An ease that's already running is
  // replaced, starting from wherever it had got to.
  function easeBody(body, from) {
    for (const a of body.getAnimations()) if (a.id === "size") a.cancel();
    if (calm() || drag || !body.offsetParent || !from.h) return;
    const w = body.offsetWidth, h = body.offsetHeight;
    if (Math.abs(from.w - w) < 1 && Math.abs(from.h - h) < 1) return;
    const a = body.animate(
      [
        { width: from.w + "px", height: from.h + "px", overflow: "hidden" },
        { width: w + "px", height: h + "px", overflow: "hidden" },
      ],
      { duration: FRAME_MS, easing: EASE },
    );
    a.id = "size";
  }
  function sizeOf(body) { return { w: body.offsetWidth, h: body.offsetHeight }; }
  // Keep a frame's box as it is while its content takes a new device size and reports back.
  function holdBody(body) {
    const from = sizeOf(body);
    body.style.width = from.w + "px"; body.style.height = from.h + "px"; body.style.overflow = "hidden";
    clearTimeout(body._hold);
    body._hold = setTimeout(() => { if (releaseBody(body)) { easeBody(body, from); afterResize(); } }, 800);
  }
  function releaseBody(body) {
    if (!body._hold) return false;
    clearTimeout(body._hold);
    body._hold = 0;
    body.style.width = body.style.height = body.style.overflow = "";
    return true;
  }

  // Size a live frame to its content. The iframe takes its new size at once, so the content
  // inside never sees an in-between window, and the frame around it eases from the old size to
  // the new one. A component runs in a browser-sized window (win), and the iframe's margins and
  // clip leave only its content showing. Returns whether the size changed.
  function setWindow(iframe, w, h, win) {
    const ww = Math.max(w, Math.min(2400, (win && win.width) || 0));
    const wh = Math.max(h, Math.min(4000, (win && win.height) || 0));
    iframe.style.width = ww + "px";
    iframe.style.height = wh + "px";
    iframe.style.margin = "0 " + (w - ww) + "px " + (h - wh) + "px 0";
    iframe.style.clipPath = ww > w || wh > h ? "inset(0 " + (ww - w) + "px " + (wh - h) + "px 0 round 10px)" : "none";
  }
  function resizeFrame(frame, iframe, width, height, win) {
    const pad = frame.dataset.kind === "page" ? 2 : 0;
    const w = Math.max(240, Math.min(2400, (width || 0) + pad));
    const h = Math.max(40, Math.min(4000, height || 0));
    const box = getComputedStyle(iframe);
    const ow = iframe.offsetWidth + parseFloat(box.marginRight);
    const oh = iframe.offsetHeight + parseFloat(box.marginBottom);
    const body = iframe.parentElement;
    const before = sizeOf(body);
    const held = releaseBody(body);
    setWindow(iframe, w, h, win);
    if (!held && Math.abs(ow - w) < 1 && Math.abs(oh - h) < 1) return false;
    easeBody(body, before);
    return true;
  }

  // Pan, and zoom out if it has to, so a frame the person is using stays on screen. Nothing
  // moves while it's already in view.
  function keepInView(slug) {
    const f = frames().find((x) => x.dataset.slug === slug);
    if (!f) return;
    const r = canvas.getBoundingClientRect();
    const p = pos(f);
    const pad = 48;
    const box = { x: p.x, y: p.y - 28, w: f.offsetWidth, h: f.offsetHeight + 28 };
    const left = view.x + box.x * view.z, top = view.y + box.y * view.z;
    const right = left + box.w * view.z, bottom = top + box.h * view.z;
    if (left >= pad && top >= pad && right <= r.width - pad && bottom <= r.height - pad) return;
    let z = view.z;
    const fits = Math.min((r.width - pad * 2) / box.w, (r.height - pad * 2) / box.h);
    if (fits < z) z = Math.max(MIN_Z, fits);
    const sw = box.w * z, sh = box.h * z;
    let x = view.x + (z === view.z ? 0 : (left - view.x) - box.x * z);
    let y = view.y + (z === view.z ? 0 : (top - view.y) - box.y * z);
    // Move just far enough: the frame's far edge in, then its near edge if it's still out.
    const sx = x + box.x * z, sy = y + box.y * z;
    if (sx + sw > r.width - pad) x -= sx + sw - (r.width - pad);
    if (sx < pad) x += pad - sx;
    if (sy + sh > r.height - pad) y -= sy + sh - (r.height - pad);
    if (sy < pad) y += pad - sy;
    glide({ z: z, x: x, y: y });
  }

  // Change the view with a short ease, unless the person asked for less motion. Another glide
  // carries on from where this one is; panning, wheel and pinch take over at once (stopGlide).
  let gliding = 0;
  function glide(next) {
    view = next;
    if (calm()) { apply(); return; }
    canvas.classList.add("gliding");
    apply();
    clearTimeout(gliding);
    gliding = setTimeout(() => { gliding = 0; canvas.classList.remove("gliding"); }, VIEW_MS + 20);
  }
  function stopGlide() {
    if (!gliding) return;
    clearTimeout(gliding);
    gliding = 0;
    const m = new DOMMatrix(getComputedStyle(world).transform);
    view = { z: m.a, x: m.e, y: m.f };
    canvas.classList.remove("gliding");
    apply();
  }
  window.addEventListener("message", (e) => {
    const msg = e.data;
    if (!msg || !/^diatomic:(frame|focus|key|zoom|picked|pick-ready)$/.test(msg.type)) return;
    const iframe = $$("iframe.live-frame").find((f) => f.contentWindow === e.source);
    if (!iframe) return;
    // The frame has the keyboard after a click in it, so it passes the panel shortcuts on.
    if (msg.type === "diatomic:key") {
      if (msg.key === "[") setPanel("side", !panels.side);
      else if (msg.key === "]") toggleDock();
      else if (/^[=+-]$/.test(msg.key)) zoomCenter(msg.key === "-" ? 1 / 1.2 : 1.2);
      else if (msg.key === "v") setPicking(!picking);
      else if (msg.key === "c") setCommenting(!commenting);
      else if (msg.key === "Escape" && (picking || commenting || pick)) escape();
      return;
    }
    if (msg.type === "diatomic:zoom") {
      const r = iframe.getBoundingClientRect();
      if (Number.isFinite(msg.deltaY)) wheelZoom(msg.deltaY, r.left + msg.x * view.z, r.top + msg.y * view.z);
      return;
    }
    if (msg.type === "diatomic:pick-ready") { startPicker(iframe.closest(".frame"), iframe); return; }
    if (msg.type === "diatomic:picked") {
      // A build that's still loading behind the one on screen has nothing to say yet.
      if (!iframe.classList.contains("incoming") || msg.how === "move") picked(iframe.closest(".frame"), String(msg.how), msg.pick, Number(msg.x) || 0, Number(msg.y) || 0);
      return;
    }
    if (msg.type === "diatomic:focus") {
      if (!panels.dock) setDock("component");
      focusFrame(iframe.closest(".frame").dataset.slug);
      return;
    }
    const frame = iframe.closest(".frame");
    const slug = frame.dataset.slug;
    if (iframe.classList.contains("incoming")) showIncoming(frame, iframe);
    const targetDevice = frameDevice(slug);
    if (msg.device && msg.device !== targetDevice) sendDevice(frame, iframe);
    else if (frame.dataset.kind === "page" && msg.width !== DEVICES[targetDevice].width) sendDevice(frame, iframe);
    if (msg.mode && msg.mode !== frameMode(slug)) sendMode(frame, iframe);
    liveSized.add(slug);
    clearFrameLoading(frame);
    const resized = resizeFrame(frame, iframe, msg.width, msg.height, msg.window);
    if (resized && !msg.interactive && slug === recentFocus && Date.now() - recentFocusAt < 5000) {
      pendingRefitSlug = slug;
    }
    liveFindings.set(slug, (msg.errors || []).concat(msg.findings || []));
    showLiveFindings(frame);
    // The person opened or closed something in this frame: keep it in view once it settles.
    if (resized && msg.interactive) keepSlug = slug;
    // Frames that grew push the auto-placed ones along.
    afterResize();
    if (slug === selected && !busy()) renderInspector();
  });
  // Lay the frames out again once they've settled at their new sizes, and keep what the person
  // is looking at in view.
  let layoutRun = 0;
  function afterResize() {
    const run = ++layoutRun;
    clearTimeout(replaceTimer);
    replaceTimer = setTimeout(() => {
      if (drag) return;
      // Lay out by the frames' new sizes, so wait for any that are still easing to them.
      const easing = frames().flatMap((f) => {
        const body = f.querySelector(".frame-body");
        return body ? body.getAnimations() : [];
      });
      Promise.all(easing.map((a) => a.finished.catch(() => {}))).then(() => {
        if (drag) return;
        place(true);
        if (autoFit) fit(frames(), 1, true);
        // Another frame reported meanwhile and may still be easing: focus once that has settled.
        else if (run !== layoutRun && (focusAfterResize || pendingRefitSlug)) return;
        else if (focusAfterResize && liveSized.has(focusAfterResize)) {
          const target = frames().find((x) => x.dataset.slug === focusAfterResize);
          focusAfterResize = "";
          pendingRefitSlug = "";
          if (target) fit([target], 1, true);
        } else if (pendingRefitSlug) {
          const target = frames().find((x) => x.dataset.slug === pendingRefitSlug);
          pendingRefitSlug = "";
          if (target && selected === target.dataset.slug) fit([target], 1, true);
        } else if (keepSlug) keepInView(keepSlug);
        keepSlug = "";
        checkOpening();
      });
    }, 60);
  }
  // Don't redraw the component panel under someone typing or dragging a slider in it.
  function busy() {
    const a = document.activeElement;
    return !!(a && a.closest && a.closest("#inspector") && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  }

  // ---- Per-frame viewport and theme ----------------------------------------------------------
  // Each app frame (page or component) has its own light/dark mode and desktop/tablet/mobile
  // viewport, chosen in the component panel and kept per project in this browser.
  // Diatomic's own interface has its own dark theme, kept for every project.
  const DEVICES = { desktop: { width: 1280, height: 800 }, tablet: { width: 768, height: 1024 }, mobile: { width: 390, height: 844 } };
  const DEVICE_KEY = "dt-devices:" + (data.project || "");
  const MODE_KEY = "dt-modes:" + (data.project || "");
  function readMap(key) {
    try { const v = JSON.parse(localStorage.getItem(key) || "{}"); return v && typeof v === "object" ? v : {}; }
    catch { return {}; }
  }
  const frameDevices = readMap(DEVICE_KEY);
  const frameModes = readMap(MODE_KEY);
  function uiTheme() { return document.documentElement.dataset.ui === "dark" ? "dark" : "light"; }
  function frameDevice(slug) { return DEVICES[frameDevices[slug]] ? frameDevices[slug] : "desktop"; }
  function frameMode(slug) { return frameModes[slug] === "dark" || frameModes[slug] === "light" ? frameModes[slug] : uiTheme(); }
  function sendDevice(frame, iframe) {
    const dev = frameDevice(frame.dataset.slug);
    const size = DEVICES[dev];
    frame.dataset.device = dev;
    if (iframe) {
      if (frame.dataset.kind === "page") {
        iframe.style.width = size.width + 2 + "px";
        iframe.style.height = size.height + "px";
      } else {
        setWindow(iframe, Math.min(size.width, 1100), size.height, size);
      }
      if (iframe.contentWindow) iframe.contentWindow.postMessage({ type: "diatomic:device", device: dev, width: size.width, height: size.height }, "*");
    }
  }
  function applyFrameDevice(slug) {
    const dev = frameDevice(slug);
    for (const b of $$("#inspector [data-device]")) b.setAttribute("aria-pressed", b.dataset.device === dev ? "true" : "false");
    const frame = allFrames().find((f) => f.dataset.slug === slug);
    if (!frame) return;
    const iframe = frame.querySelector("iframe.live-frame");
    const body = frame.querySelector(".frame-body");
    if (frame.dataset.kind === "page" || !iframe) {
      const from = sizeOf(body);
      sendDevice(frame, iframe);
      easeBody(body, from);
    } else {
      // A component's size at the new width is only known once it reports back.
      holdBody(body);
      sendDevice(frame, iframe);
    }
    afterResize();
  }
  function sendMode(frame, iframe) {
    const m = frameMode(frame.dataset.slug);
    frame.dataset.mode = m;
    if (iframe && iframe.contentWindow) iframe.contentWindow.postMessage({ type: "diatomic:mode", mode: m, contrast: data.contrast }, "*");
  }
  function applyFrameMode(slug) {
    const m = frameMode(slug);
    for (const b of $$("#inspector button[data-mode]")) b.setAttribute("aria-pressed", b.dataset.mode === m ? "true" : "false");
    const frame = allFrames().find((f) => f.dataset.slug === slug);
    if (!frame) return;
    sendMode(frame, frame.querySelector("iframe.live-frame"));
  }
  // Fade the whole interface from how it looks now to how it looks after the change.
  function crossfade(change) {
    if (calm() || !document.startViewTransition) change();
    else document.startViewTransition(change);
  }
  function applyUiTheme() {
    const dark = document.documentElement.dataset.ui === "dark";
    const b = $("[data-action=ui-theme]");
    if (b) { b.setAttribute("aria-pressed", dark ? "true" : "false"); b.title = dark ? "Light interface" : "Dark interface"; b.setAttribute("aria-label", b.title); }
  }
  document.addEventListener("click", (e) => {
    const devBtn = e.target.closest("button[data-device]");
    if (devBtn && DEVICES[devBtn.dataset.device] && selected) {
      frameDevices[selected] = devBtn.dataset.device;
      localStorage.setItem(DEVICE_KEY, JSON.stringify(frameDevices));
      applyFrameDevice(selected);
      return;
    }
    const modeBtn = e.target.closest("button[data-mode]");
    if (modeBtn && selected) {
      const next = modeBtn.dataset.mode === "dark" ? "dark" : "light";
      if (next === uiTheme()) delete frameModes[selected];
      else frameModes[selected] = next;
      localStorage.setItem(MODE_KEY, JSON.stringify(frameModes));
      applyFrameMode(selected);
      return;
    }
    if (e.target.closest("[data-action=ui-theme]")) {
      const dark = document.documentElement.dataset.ui !== "dark";
      localStorage.setItem("dt-ui", dark ? "dark" : "light");
      crossfade(() => {
        if (dark) document.documentElement.dataset.ui = "dark"; else delete document.documentElement.dataset.ui;
        applyUiTheme();
        for (const f of allFrames()) {
          if (!f.classList.contains("app") || frameModes[f.dataset.slug]) continue;
          sendMode(f, f.querySelector("iframe.live-frame"));
        }
        if (selected && !frameModes[selected]) {
          const m = frameMode(selected);
          for (const b of $$("#inspector button[data-mode]")) b.setAttribute("aria-pressed", b.dataset.mode === m ? "true" : "false");
        }
      });
    }
  });
  for (const f of allFrames()) {
    if (!f.classList.contains("app")) continue;
    f.dataset.mode = frameMode(f.dataset.slug);
    f.dataset.device = frameDevice(f.dataset.slug);
  }
  applyUiTheme();

  function showLiveFindings(frame) {
    const list = liveFindings.get(frame.dataset.slug) || [];
    const ol = frame.querySelector("[data-live-findings]");
    if (ol) ol.innerHTML = list.map((f) => "<li class=error>" + esc(f) + "</li>").join("");
    const n = frame.querySelector("[data-live-count]");
    if (n) { n.hidden = list.length === 0; n.textContent = String(list.length); n.setAttribute("aria-label", "Show " + list.length + (list.length === 1 ? " problem" : " problems")); }
    for (const row of $$("#side [data-select]")) {
      if (row.dataset.select !== frame.dataset.slug) continue;
      const badge = row.querySelector(".badge");
      if (badge && frame.classList.contains("app") && badge.textContent !== "!") { badge.hidden = list.length === 0; badge.textContent = String(list.length); }
    }
    updateStatus();
  }

  function updateStatus() {
    const st = $("#status");
    if (!st) return;
    let n = Number(st.dataset.specErrors || 0);
    for (const list of liveFindings.values()) if (list.length) n++;
    const total = Number(st.dataset.total || allFrames().length);
    st.innerHTML = total + (total === 1 ? " frame" : " frames") + (n
      ? " · <button type=button class=problems data-next-problem title='Show the next frame with problems'>" + n + " with problems</button>"
      : "");
  }

  // The problem count steps through the frames that have problems, one per click.
  let problemIndex = -1;
  function nextProblem() {
    const withProblems = frames().filter((f) =>
      (liveFindings.get(f.dataset.slug) || []).length > 0 ||
      Number((f.querySelector("[data-live-count]") || {}).textContent || 0) > 0 ||
      f.querySelector(".frame-title .count:not([hidden])"));
    if (!withProblems.length) return;
    problemIndex = (problemIndex + 1) % withProblems.length;
    const slug = withProblems[problemIndex].dataset.slug;
    showProblems(slug);
    focusFrame(slug);
  }
  // Open the component panel at the frame's checks. They light up for a moment, so the click
  // shows where to look when the panel was open already.
  function showProblems(slug) {
    if (selected !== slug) select(slug);
    if (panels.dock !== "component") setDock("component");
    const found = $$("#inspector .finding");
    if (!found.length) return;
    found[0].closest(".ins-sec").scrollIntoView({ block: "nearest", behavior: calm() ? "auto" : "smooth" });
    if (calm()) return;
    for (const f of found) f.animate([{ backgroundColor: "#ea580c40" }, {}], { duration: 900, easing: "ease-out" });
  }
  document.addEventListener("click", (e) => {
    if (e.target.closest && e.target.closest("[data-next-problem]")) nextProblem();
  });

  // ---- Live editing --------------------------------------------------------------------------
  // Frames the agent is changing, or whose files just changed, light up in the agent's colour.
  const editing = new Map();
  const WRITERS = ["write", "edit", "component_save", "component_examples_save", "component_examples_generate", "theme_set", "comment_reply", "project_import"];
  function markEditing(slugs, label, ms) {
    const until = ms ? Date.now() + ms : Infinity;
    for (const slug of slugs || []) editing.set(slug, { label: label, until: until });
    applyEditing();
    if (ms) setTimeout(applyEditing, ms + 20);
  }
  function applyEditing() {
    const now = Date.now();
    for (const [slug, e] of Array.from(editing)) if (e.until <= now) editing.delete(slug);
    for (const f of allFrames()) {
      const e = editing.get(f.dataset.slug);
      f.classList.toggle("editing", !!e);
      const t = f.querySelector(".frame-title");
      if (t) { if (e) t.dataset.editLabel = e.label; else delete t.dataset.editLabel; }
    }
    for (const b of $$("#side [data-select]")) b.classList.toggle("editing", editing.has(b.dataset.select));
  }
  let agentTimer = 0;
  function onAgent(d) {
    if (WRITERS.indexOf(d.tool) < 0 && !(d.slugs && d.slugs.length)) return;
    const pill = $("#agent");
    if (!d.done) openFrames(d.slugs);
    const names = (d.slugs || []).map((s) => { const f = allFrames().find((x) => x.dataset.slug === s); return f ? f.dataset.name : s; });
    if (!d.done) {
      clearTimeout(agentTimer);
      pill.hidden = false;
      pill.querySelector("span").textContent = "Agent editing" + (names.length ? " " + names.join(", ") : "");
      markEditing(d.slugs, "Agent editing", 0);
    } else {
      markEditing(d.slugs, "Agent edited", 2200);
      agentTimer = setTimeout(() => { pill.hidden = true; }, 1600);
    }
  }

  function setView(next) {
    document.body.dataset.view = next;
    for (const b of $$("header [data-view]")) {
      b.setAttribute("aria-pressed", b.dataset.view === next ? "true" : "false");
    }
    const targetPath = next === "brand" ? "/brand" : "/";
    if (location.pathname !== targetPath) history.replaceState(null, "", targetPath);
    if (next === "canvas") {
      place();
      if (autoFit) fit(frames());
      else apply();
      checkOpening();
    }
  }

  function onBrandInput(e) {
    const t = e.target;
    const k = t.dataset && t.dataset.brandK;
    if (!k) return;
    for (const twin of $$("#brand-page [data-brand-k=\"" + k + "\"]")) {
      if (twin !== t && twin.tagName === "INPUT" && t.tagName === "INPUT") twin.value = t.value;
    }
    if (k === "seed" && !/^#[0-9a-fA-F]{6}$/.test(t.value)) return;
    const value = t.type === "range" || t.type === "number" ? parseFloat(t.value) : t.value;
    if (typeof value === "number" && isNaN(value)) return;
    const patch = {}; patch[k] = value;
    data.theme[k] = value;
    later(() => post("/api/theme", patch).catch(saveFailed));
  }

  document.addEventListener("submit", (e) => {
    if (e.target.id !== "brand-study-panel") return;
    e.preventDefault();
    const form = e.target;
    const urlVal = (form.querySelector("[name=url]") || {}).value || "";
    const nameVal = (form.querySelector("[name=name]") || {}).value || "";
    const textVal = (form.querySelector("[name=text]") || {}).value || "";
    if (!urlVal.trim() && !textVal.trim()) {
      toast("Paste brand guideline text or enter a URL first.", false);
      return;
    }
    const btn = form.querySelector("button[type=submit]");
    if (btn) btn.disabled = true;
    post("/api/brand/study", { url: urlVal.trim(), name: nameVal.trim(), text: textVal.trim() })
      .then(() => {
        form.hidden = true;
        toast("Brand guidelines interpreted and saved.", true);
        reload(true);
      })
      .catch(saveFailed)
      .finally(() => { if (btn) btn.disabled = false; });
  });

  // Live reload: swap the sidebar, header, brand page and frames, keep the view, selection and panels.
  function reload(forceBrand) {
    if (drag) { pending = true; return; }
    pending = false;
    const partialUrl = location.pathname + (location.search ? location.search + "&partial=1" : "?partial=1");
    fetch(partialUrl, { headers: { "x-diatomic-partial": "1" } }).then((r) => r.text()).then((html) => {
      const d = new DOMParser().parseFromString(html, "text/html");
      const q = $("#find") ? $("#find").value : "";
      const groupsOpen = $$("#side .group.open").map((g) => g.dataset.group);
      const active = document.activeElement;
      const editingBrand = !forceBrand && !!(active && active.closest && active.closest("#brand-page") && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
      for (const id of ["side", "overview", "layout-data"]) {
        const next = d.getElementById(id), cur = document.getElementById(id);
        if (next && cur) cur.innerHTML = next.innerHTML;
      }
      if (!editingBrand) {
        const nextBrand = d.getElementById("brand-page"), curBrand = document.getElementById("brand-page");
        if (nextBrand && curBrand) curBrand.innerHTML = nextBrand.innerHTML;
      }
      if ($("#find")) $("#find").value = q;
      for (const g of $$("#side .group")) if (groupsOpen.indexOf(g.dataset.group) >= 0) setGroup(g, true);
      swapFrames(d.getElementById("world"));
      applyEditing();
      data = JSON.parse($("#layout-data").textContent);
      layout = data.layout;
      comments = data.comments;
      if (data.agent) { agentState = data.agent; syncAskStatus(); }
      knownNames = null;
      init(false);
      drawPicks();
      if (!(active && active.closest && active.closest("#inspector"))) renderInspector();
      if (openThread) showThread(openThread);
      openArrived();
    });
  }

  if (document.body.dataset.live === "true") {
    let es;
    const connect = () => {
      es = new EventSource("/events");
      es.onmessage = reload;
      es.addEventListener("agent", (e) => onAgent(JSON.parse(e.data)));
      es.addEventListener("status", (e) => { agentState = JSON.parse(e.data) || { connected: false }; syncAskStatus(); syncChatFeed(); });
      es.addEventListener("chat-history", (e) => { chatMessages = JSON.parse(e.data) || []; syncChatFeed(); });
      es.addEventListener("chat", (e) => upsertChat(JSON.parse(e.data)));
      es.addEventListener("drawings", (e) => { const list = JSON.parse(e.data); if (Array.isArray(list)) { drawings = list; renderDrawings(); } });
      es.addEventListener("changed", (e) => { const d = JSON.parse(e.data); openFrames(d.slugs); markEditing(d.slugs.concat(d.also || []), "Updated", 3600); });
      // EventSource fires its own "open" event, with no data, when it connects.
      es.addEventListener("open", (e) => {
        if (!e.data) return;
        const slugs = JSON.parse(e.data).slugs || [];
        openFrames(slugs);
        if (slugs[0]) {
          if (frameOf(slugs[0])) select(slugs[0], true);
          else focusArriving = slugs[0];
        }
      });
      es.onerror = () => { if (agentState.connected) { agentState = { connected: false }; syncAskStatus(); syncChatFeed(); } es.close(); setTimeout(connect, 1000); };
    };
    connect();
  }

  canvas.addEventListener("contextmenu", (e) => {
    const frame = e.target.closest(".frame");
    if (!frame) return;
    e.preventDefault();
    const body = frame.querySelector(".frame-body").getBoundingClientRect();
    if (e.target.closest(".cell")) {
      picked(frame, "menu", variantAt(frame, e.target), (e.clientX - body.left) / view.z, (e.clientY - body.top) / view.z);
      return;
    }
    frameMenu(frame.dataset.slug, e.clientX, e.clientY, { x: (e.clientX - body.left) / view.z, y: (e.clientY - body.top) / view.z });
  });
  canvas.addEventListener("dblclick", (e) => {
    const frame = e.target.closest(".frame");
    if (!frame) return;
    if (!panels.dock) setDock("component");
    focusFrame(frame.dataset.slug);
  });
  $("#inspector").addEventListener("input", onInspectorInput);
  $("#inspector").addEventListener("change", (e) => { if (e.target.tagName === "SELECT" || e.target.type === "checkbox") onInspectorInput(e); });
  const bp = $("#brand-page");
  if (bp) {
    bp.addEventListener("input", onBrandInput);
    bp.addEventListener("change", (e) => { if (e.target.tagName === "SELECT") onBrandInput(e); });
  }
  // Escape closes what's open on top, and does nothing else then.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("#setup-screen").hidden) { e.preventDefault(); e.stopImmediatePropagation(); closeSetup(true); return; }
    if (!$("#menu").hidden) { e.preventDefault(); e.stopImmediatePropagation(); closeMenu(); return; }
    if (!$("#agents").hidden) { e.preventDefault(); e.stopImmediatePropagation(); closeAgents(); }
  }, true);
  window.addEventListener("resize", closeAgents);
  if (!agentState.connected && agentState.canConfigure) {
    let skipped = false;
    try { skipped = sessionStorage.getItem("dt-skip-setup") === "1"; } catch {}
    if (!skipped) setTimeout(() => { if (!agentState.connected && agentState.canConfigure) openSetup(); }, 120);
  }

  window.addEventListener("resize", apply);
  if (document.body.dataset.live === "true") {
    fetch("/api/selections").then((r) => (r.ok ? r.json() : [])).then((list) => {
      if (Array.isArray(list)) { selections = list; syncPickChips(); }
    }).catch(() => {});
    fetch("/api/drawings").then((r) => (r.ok ? r.json() : [])).then((list) => {
      if (Array.isArray(list)) { drawings = list; renderDrawings(); }
    }).catch(() => {});
  }
  init(true);
})();`;
