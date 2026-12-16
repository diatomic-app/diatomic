/**
 * The preview page's browser script: a pannable, zoomable canvas of component frames, a sidebar
 * navigator, frame dragging saved to diatomic/layout.json, and live reload that keeps the view.
 *
 * Plain ES2020 in a string, so the page needs no build step or bundle. It contains no backticks
 * and no "${", so it can live in a template literal safely.
 */
export const CANVAS_SCRIPT = String.raw`(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const canvas = $("#canvas");
  const world = $("#world");
  const GAP = 96, MIN_Z = 0.1, MAX_Z = 4;
  let data = JSON.parse($("#layout-data").textContent);
  let layout = data.layout;
  let comments = data.comments;
  if (!layout.expanded) layout.expanded = [];
  if (!layout.alone) layout.alone = [];
  let commenting = false;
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
    world.style.setProperty("--inv", String(Math.min(4, 1 / view.z)));
    const step = 24 * view.z;
    canvas.style.backgroundSize = step + "px " + step + "px";
    canvas.style.backgroundPosition = view.x + "px " + view.y + "px";
    const zoom = $("#zoom-level");
    if (zoom) zoom.textContent = Math.round(view.z * 100) + "%";
    sessionStorage.setItem("dt-view", JSON.stringify(view));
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
  function allFrames() { return $$(".frame"); }
  function frames() { return allFrames().filter(isShown); }
  function applyOpen() {
    for (const f of allFrames()) {
      const shown = isShown(f);
      f.hidden = !shown;
      const iframe = f.querySelector("iframe.live-frame");
      if (shown && iframe && !iframe.getAttribute("src") && iframe.dataset.src) iframe.setAttribute("src", iframe.dataset.src);
    }
    for (const b of $$("[data-select]")) {
      const f = allFrames().find((x) => x.dataset.slug === b.dataset.select);
      b.classList.toggle("closed", !!f && !isShown(f));
    }
    const n = $("#open-count");
    if (n) {
      const app = allFrames().filter((f) => f.classList.contains("app"));
      n.textContent = data.showAll ? "All " + app.length + " shown" : app.filter(isShown).length + " of " + app.length + " shown";
      // One link: show everything, or go back to only the selected frame.
      const t = $("#open-toggle");
      const all = data.showAll || app.every(isShown);
      if (t) { t.dataset.action = all ? "show-selected" : "show-all"; t.textContent = all ? "Only selected" : "Show all"; }
    }
  }
  function openFrames(slugs) {
    let changed = false;
    for (const slug of slugs || []) {
      const f = allFrames().find((x) => x.dataset.slug === slug);
      if (f && f.classList.contains("app") && !open.has(slug)) { open.add(slug); changed = true; }
    }
    if (!changed) return;
    saveOpen(); applyOpen(); place();
  }
  function hideFrame(slug) {
    open.delete(slug); data.showAll = false; saveOpen(); applyOpen(); place();
    if (selected === slug) select("");
  }
  function pos(f) { return { x: parseFloat(f.style.left) || 0, y: parseFloat(f.style.top) || 0 }; }

  // Frames with a saved position go there; the rest flow by the chosen arrangement. With ease,
  // frames that move because another one grew slide to their new place instead of jumping.
  function place(ease) {
    const from = ease && !calm() ? new Map(frames().map((f) => [f, pos(f)])) : null;
    let x = 0, y = 0, rowH = 0, cx = 0, cy = 0;
    const saved = Object.values(layout.frames);
    // Rows as wide as makes the whole grid about the canvas's shape, so Fit shows it large.
    const r = canvas.getBoundingClientRect();
    let area = 0;
    for (const f of frames()) area += (f.offsetWidth + GAP) * (f.offsetHeight + GAP);
    const MAX_ROW = Math.max(900, Math.sqrt(area * (r.width / Math.max(1, r.height))) * 1.05);
    const bottom = saved.length ? Math.max.apply(null, saved.map((p) => p.y)) : 0;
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
      // Keep auto-placed frames clear of the ones the user placed by hand.
      if (saved.length) q.y += bottom + 400;
      f.style.left = q.x + "px"; f.style.top = q.y + "px";
    }
    if (!from) return;
    for (const [f, p] of from) {
      const q = pos(f);
      const dx = p.x - q.x, dy = p.y - q.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      f.animate(
        [{ transform: "translate(" + dx + "px," + dy + "px)" }, { transform: "none" }],
        { duration: 200, easing: EASE },
      );
    }
  }

  function bounds(list) {
    if (!list.length) return { x: 0, y: 0, w: 800, h: 600 };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const f of list) {
      const p = pos(f);
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y - 28);
      x1 = Math.max(x1, p.x + f.offsetWidth); y1 = Math.max(y1, p.y + f.offsetHeight);
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  function fit(list, maxZ) {
    const b = bounds(list);
    const r = canvas.getBoundingClientRect();
    const pad = 64;
    const z = Math.min(maxZ || 1, Math.max(MIN_Z, Math.min((r.width - pad * 2) / b.w, (r.height - pad * 2) / b.h)));
    view = { z: z, x: (r.width - b.w * z) / 2 - b.x * z, y: (r.height - b.h * z) / 2 - b.y * z };
    apply();
  }

  function zoomAt(factor, cx, cy) {
    autoFit = false;
    const z = Math.min(MAX_Z, Math.max(MIN_Z, view.z * factor));
    const k = z / view.z;
    view = { z: z, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k };
    apply();
  }

  function zoomCenter(factor) {
    const r = canvas.getBoundingClientRect();
    zoomAt(factor, r.width / 2, r.height / 2);
  }

  function select(slug, focus) {
    selected = slug || "";
    sessionStorage.setItem("dt-selected", selected);
    if (slug) openFrames([slug]);
    for (const f of allFrames()) f.classList.toggle("selected", f.dataset.slug === selected);
    for (const b of $$("[data-select]")) b.setAttribute("aria-current", b.dataset.select === selected ? "true" : "false");
    const info = $("#selection");
    const f = allFrames().find((x) => x.dataset.slug === selected);
    if (info) info.textContent = f ? f.dataset.name + " · " + f.dataset.kind : "";
    if (focus && f) { autoFit = false; fit([f], 1); }
    renderInspector();
  }

  function save() {
    post("/api/layout", layout)
      .then((l) => { if (l) layout = l; })
      .catch(saveFailed);
  }

  function submitDraft() {
    const text = $("#composer textarea").value.trim();
    if (!draft || !text) return;
    post("/api/comments", { slug: draft.slug, x: draft.x, y: draft.y, text: text })
      .then(() => setCommenting(false))
      .catch(saveFailed);
  }

  function typing(t) {
    return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  }

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    autoFit = false;
    const r = canvas.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
    else { view.x -= e.deltaX; view.y -= e.deltaY; apply(); }
  }, { passive: false });

  canvas.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".pop, .menu")) return;
    const title = e.target.closest(".frame-title");
    const frame = e.target.closest(".frame");
    if (e.target.closest(".cpin") || e.target.closest(".kebab")) return;
    if (commenting && frame && e.button === 0 && !spaceDown) {
      const body = frame.querySelector(".frame-body").getBoundingClientRect();
      draft = { slug: frame.dataset.slug, x: (e.clientX - body.left) / view.z, y: (e.clientY - body.top) / view.z };
      select(frame.dataset.slug);
      showAt($("#composer"), e.clientX, e.clientY);
      $("#composer textarea").value = "";
      setTimeout(() => $("#composer textarea").focus(), 0);
      e.preventDefault();
      return;
    }
    if (e.button === 1 || spaceDown || (!frame && e.button === 0)) {
      drag = { kind: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
      canvas.classList.add("panning");
      if (!frame && !spaceDown && e.button === 0) select("");
    } else if (title && e.button === 0) {
      const p = pos(frame);
      drag = { kind: "move", frame: frame, sx: e.clientX, sy: e.clientY, fx: p.x, fy: p.y, moved: false };
      select(frame.dataset.slug);
    } else if (frame) {
      select(frame.dataset.slug);
      return;
    } else return;
    canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  canvas.addEventListener("pointermove", (e) => {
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
    if (drag && drag.kind === "move" && drag.moved) {
      // Pin every frame where it is now, so moving one doesn't reflow the others.
      for (const f of frames()) layout.frames[f.dataset.slug] = pos(f);
      save();
    }
    drag = null;
    canvas.classList.remove("panning");
    if (pending) reload();
  }
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  document.addEventListener("keydown", (e) => {
    if (e.target.closest && e.target.closest("#composer") && e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submitDraft(); return; }
    if (e.target.closest && e.target.closest("#composer") && e.key === "Escape") { setCommenting(false); return; }
    if (typing(e.target)) return;
    if ((e.key === "c" || e.key === "C") && !e.metaKey && !e.ctrlKey && !e.altKey) { setCommenting(!commenting); return; }
    if (e.code === "Space") { spaceDown = true; canvas.classList.add("grab"); if (e.target === document.body) e.preventDefault(); }
    else if (e.shiftKey && e.key === "!") fit(frames());
    else if (e.shiftKey && e.key === "@") { const f = frames().find((x) => x.dataset.slug === selected); if (f) fit([f], 1); }
    else if (e.shiftKey && e.key === ")") { view.z = 1; apply(); }
    else if (e.key === "=" || e.key === "+") zoomCenter(1.2);
    else if (e.key === "-") zoomCenter(1 / 1.2);
    else if (e.key === "Escape") { if (commenting) setCommenting(false); else select(""); }
  });
  document.addEventListener("keyup", (e) => {
    if (e.code === "Space") { spaceDown = false; canvas.classList.remove("grab"); }
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#menu")) closeMenu();
    const item = e.target.closest("[data-menu-item],[data-menu-href]");
    if (item) {
      closeMenu();
      if (item.dataset.menuHref) { window.open(item.dataset.menuHref, "_blank"); return; }
      const it = $("#menu")._items[Number(item.dataset.menuItem)];
      if (it && it.run) it.run();
      return;
    }
    const t = e.target.closest("[data-action],[data-select],[data-arrange],[data-comment],.panel-toggle");
    if (!t) return;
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
      if (c && t.classList.contains("citem")) {
        const f = frames().find((x) => x.dataset.slug === c.slug);
        if (f) { select(c.slug); fit([f], 1); }
      }
      showThread(t.dataset.comment);
      return;
    }
    if (t.dataset.select) select(t.dataset.select, true);
    else if (t.dataset.arrange) {
      layout = { arrange: t.dataset.arrange, frames: {} };
      place(); fit(frames()); save(); syncArrange();
    } else if (t.classList.contains("panel-toggle")) {
      const panel = t.closest(".panel");
      const open = panel.classList.toggle("closed") ? "0" : "1";
      sessionStorage.setItem("dt-panel-" + panel.dataset.panel, open);
      t.setAttribute("aria-expanded", open === "1" ? "true" : "false");
    } else {
      const a = t.dataset.action;
      if (a === "zoom-in") zoomCenter(1.2);
      else if (a === "zoom-out") zoomCenter(1 / 1.2);
      else if (a === "zoom-fit") fit(frames());
      else if (a === "show-all") { data.showAll = true; open = new Set(allFrames().filter((f) => f.classList.contains("app")).map((f) => f.dataset.slug)); saveOpen(); applyOpen(); place(); fit(frames()); }
      else if (a === "show-selected") { open = new Set(selected ? [selected] : (data.recent || []).slice(0, 1)); data.showAll = false; saveOpen(); applyOpen(); place(); fit(frames()); }
      else if (a === "zoom-100") { view.z = 1; apply(); }
      else if (a === "reset") { layout.frames = {}; place(); fit(frames()); save(); }
      else if (a === "comment") setCommenting(!commenting);
      else if (a === "cancel-comment") setCommenting(false);
      else if (a === "post-comment") submitDraft();
      else if (a === "close-thread") { $("#thread").hidden = true; openThread = ""; for (const p of $$(".cpin")) p.classList.remove("active"); }
      else if (a === "toggle-resolved" || a === "reply") {
        const c = comments.find((x) => x.id === openThread);
        if (!c) return;
        const text = $("#thread textarea").value.trim();
        const body = a === "reply" ? { reply: text } : { resolved: !c.resolved };
        if (a === "reply" && !text) return;
        post("/api/comments/" + encodeURIComponent(c.id), body).then(() => {
          if (a === "toggle-resolved") { $("#thread").hidden = true; openThread = ""; }
        }).catch(saveFailed);
      }
    }
  });

  function showAt(el, clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    el.hidden = false;
    el.style.left = Math.min(clientX - r.left + 12, r.width - 292) + "px";
    el.style.top = Math.min(clientY - r.top, r.height - el.offsetHeight - 12) + "px";
  }

  function setCommenting(on) {
    commenting = on;
    canvas.classList.toggle("commenting", on);
    const b = $("[data-action=comment]");
    if (b) b.setAttribute("aria-pressed", on ? "true" : "false");
    if (!on) { $("#composer").hidden = true; draft = null; }
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
  }

  function showThread(id) {
    const c = comments.find((x) => x.id === id);
    const pop = $("#thread");
    if (!c) { pop.hidden = true; openThread = ""; return; }
    openThread = id;
    for (const p of $$(".cpin")) p.classList.toggle("active", p.dataset.comment === id);
    const msgs = [{ author: c.author, text: c.text }].concat(c.replies || [])
      .map((m) => "<p class=msg><b>" + esc(m.author) + "</b>" + esc(m.text) + "</p>").join("");
    pop.innerHTML = msgs + "<textarea aria-label=Reply placeholder=Reply></textarea><div class=row>" +
      "<button class=btn data-action=close-thread>Close</button>" +
      "<button class=btn data-action=toggle-resolved>" + (c.resolved ? "Reopen" : "Resolve") + "</button>" +
      "<button class='btn primary' data-action=reply>Reply</button></div>";
    const pin = $$(".cpin").find((p) => p.dataset.comment === id);
    const f = frames().find((x) => x.dataset.slug === c.slug);
    if (pin) { const r = pin.getBoundingClientRect(); showAt(pop, r.right, r.top); }
    else if (f) { const r = f.getBoundingClientRect(); showAt(pop, r.left, r.top); }
    else showAt(pop, 300, 80);
  }

  function post(url, body) {
    return fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      .then((r) => r.ok ? r.json() : r.text().then((t) => Promise.reject(new Error(t || "HTTP " + r.status))));
  }

  // A save that fails must say so: otherwise a drag, comment or edit looks saved when it isn't.
  let toastTimer = 0;
  function saveFailed(error) {
    let t = $("#toast");
    if (!t) {
      t = document.createElement("div");
      t.id = "toast";
      t.setAttribute("role", "alert");
      document.body.appendChild(t);
    }
    t.textContent = "Couldn't save: " + ((error && error.message) || "the preview server didn't answer");
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
  }


  // ---- Menus -------------------------------------------------------------------------------
  function openMenu(items, clientX, clientY) {
    const menu = $("#menu");
    menu.innerHTML = items.map((it, i) => it.href
      ? "<button role=menuitem data-menu-href=\"" + esc(it.href) + "\">" + esc(it.label) + "</button>"
      : "<button role=menuitem data-menu-item=\"" + i + "\">" + esc(it.label) + "</button>").join("");
    menu._items = items;
    menu.hidden = false;
    menu.style.left = Math.min(clientX, innerWidth - 200) + "px";
    menu.style.top = Math.min(clientY, innerHeight - menu.offsetHeight - 8) + "px";
    const first = menu.querySelector("button");
    if (first) first.focus();
  }
  function closeMenu() { $("#menu").hidden = true; }

  function frameMenu(slug, clientX, clientY, point) {
    const expanded = layout.expanded.indexOf(slug) >= 0;
    const frame = allFrames().find((f) => f.dataset.slug === slug);
    select(slug);
    const items = [];
    // A page with an app layout can show inside it; a spec component can show all its states.
    if (frame && frame.dataset.shell) {
      const inShell = layout.alone.indexOf(slug) < 0;
      items.push({ label: inShell ? "Show page alone" : "Show in app layout", run: () => toggleShell(slug) });
    } else if (!frame || !frame.classList.contains("app")) {
      items.push({ label: expanded ? "Show live components" : "Show all states", run: () => toggleExpanded(slug) });
    }
    openMenu(items.concat([
      { label: "Zoom to frame", run: () => select(slug, true) },
      ...(frame && frame.classList.contains("app") ? [{ label: "Hide frame", run: () => hideFrame(slug) }] : []),
      { label: "Comment here", run: () => {
        if (!point) return;
        draft = { slug: slug, x: point.x, y: point.y };
        showAt($("#composer"), clientX, clientY);
        $("#composer textarea").value = "";
        setTimeout(() => $("#composer textarea").focus(), 0);
      } },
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

  function renderInspector() {
    const el = $("#inspector");
    if (!el) return;
    const spec = data.specs[selected];
    const theme = data.theme;
    const app = !spec && selected ? frames().find((f) => f.dataset.slug === selected && f.classList.contains("app")) : null;
    if (app) {
      const list = liveFindings.get(selected) || [];
      const info = (data.app || {})[selected] || {};
      el.innerHTML = "<h2>" + esc(app.dataset.name) + " <span class=dim>" + (info.route ? "page" : info.stories ? "stories" : "from your project") + "</span></h2>" +
        "<p class=note>Rendered from <code>" + esc(app.dataset.file) + "</code>" + (info.stories ? " using <code>" + esc(info.stories) + "</code>" : "") + " with your project's CSS. Edit the source, or ask the agent to, and it updates here.</p>" +
        (info.props && Object.keys(info.props).length ? "<h3>Variants</h3>" + Object.keys(info.props).map((k) => field(k, "<span class=chips>" + info.props[k].map((v) => "<span class=chip>" + esc(v) + "</span>").join("") + "</span>")).join("") : "") +
        (info.parts && info.parts.length ? "<h3>Parts</h3><p class=note>" + info.parts.map(esc).join(", ") + "</p>" : "") +
        "<h3>Checks</h3>" + (list.length ? "<ol class=findings>" + list.map((f) => "<li class=error>" + esc(f) + "</li>").join("") + "</ol>" : "<p class=note>✓ Text contrast passes, and it renders.</p>");
      el.dataset.target = selected;
      return;
    }
    if (!spec) {
      const hasApp = frames().some((f) => f.classList.contains("app"));
      el.innerHTML = "<h2>Theme</h2><p class=note>" + (hasApp
        ? "For components designed in Diatomic. Your project's own components use your CSS: edit it, or ask the agent to."
        : "Select a frame to edit a component. Changes save to diatomic/ and every frame updates.") + "</p>" +
        "<h3>Color</h3>" + field("Brand", "<span class=color><input type=color data-k=seed value=\"" + esc(theme.seed) + "\" aria-label=\"Brand color\">" + text("seed", theme.seed) + "</span>") +
        "<h3>Shape</h3>" + field("Radius", slider("radius", theme.radius, 0, 24, 1, "px")) +
        "<h3>Motion</h3>" + field("Duration", slider("motionDuration", theme.motionDuration, 0, 600, 10, "ms")) +
        field("Easing", easingSelect("motionEasing", theme.motionEasing)) +
        "<details class=more><summary>Type and spacing</summary>" +
        field("Grid", slider("spacingBase", theme.spacingBase, 2, 12, 1, "px")) +
        field("Body text", slider("typeBase", theme.typeBase, 12, 22, 1, "px")) +
        field("Type ratio", slider("typeRatio", theme.typeRatio, 1.05, 1.6, 0.005)) +
        field("Font", text("fontFamily", theme.fontFamily)) +
        "<p class=note>The agent takes sizes from these. You rarely need to change them.</p></details>";
      el.dataset.target = "theme";
      return;
    }
    const kind = data.kinds[spec.kind];
    const m = spec.motion || {};
    const expanded = layout.expanded.indexOf(selected) >= 0;
    let content = field(spec.kind === "card" ? "Title" : spec.kind === "input" ? "Label" : "Text", text("label", spec.label));
    if (spec.kind === "input") content += field("Placeholder", text("placeholder", spec.placeholder)) + field("Help", text("description", spec.description));
    if (spec.kind === "card") content += field("Body", text("description", spec.description));
    if (spec.kind === "button") content += field("Icon", "<select data-k=icon>" + ["none", "leading", "trailing", "only"].map((o) => "<option" + (spec.icon === o ? " selected" : "") + ">" + o + "</option>").join("") + "</select>");
    el.innerHTML = "<h2>" + esc(spec.name) + " <span class=dim>" + spec.kind + "</span></h2>" +
      (spec.source ? "<p class=note>From " + esc(spec.source.file) + "</p>" : "") +
      "<label class=switch><input type=checkbox data-k=expanded" + (expanded ? " checked" : "") + "> Show all states on the canvas</label>" +
      "<h3>Content</h3>" + content +
      "<h3>Variants</h3>" + field("Intent", chips("intent", kind.intents, spec.variants.intent)) +
      field("Size", chips("size", kind.sizes, spec.variants.size)) +
      field("States", chips("states", kind.states, spec.states)) +
      "<h3>Motion</h3>" + field("Duration", slider("m.duration", m.duration != null ? m.duration : theme.motionDuration, 0, 600, 10, "ms")) +
      field("Easing", easingSelect("m.easing", m.easing || "", theme.motionEasing)) +
      field("Press scale", slider("m.pressScale", m.pressScale != null ? m.pressScale : (spec.kind === "button" ? 0.98 : 1), 0.8, 1.05, 0.005)) +
      field("Hover lift", slider("m.hoverLift", m.hoverLift != null ? m.hoverLift : (spec.kind === "card" ? 2 : 0), 0, 8, 1, "px")) +
      "<p class=note><button class=btn data-action=reset-motion>Use theme motion</button></p>" +
      "<p class=\"note bad\" id=inspector-error></p>";
    el.dataset.target = selected;
  }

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

  function restorePanels() {
    for (const p of $$(".panel")) {
      const open = sessionStorage.getItem("dt-panel-" + p.dataset.panel);
      if (open === "0") { p.classList.add("closed"); }
      const t = p.querySelector(".panel-toggle");
      if (t) t.setAttribute("aria-expanded", p.classList.contains("closed") ? "false" : "true");
    }
  }

  function init(first) {
    restorePanels();
    syncArrange();
    applyOpen();
    place();
    if (first && !view) fit(frames());
    else apply();
    select(frames().some((f) => f.dataset.slug === selected) ? selected : "");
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
  }

  // Frames of the project's own components keep their iframe when its address is unchanged, so
  // a reload for a comment or a drag doesn't re-render every component.
  function swapFrames(next) {
    if (!next) return;
    const world = $("#world");
    const old = new Map();
    for (const f of Array.from(world.children)) old.set(f.dataset.slug, f);
    const kept = new Set();
    for (const nf of Array.from(next.children)) {
      const cur = old.get(nf.dataset.slug);
      const a = cur && cur.querySelector("iframe"), b = nf.querySelector("iframe");
      if (a && b && a.dataset.src === b.dataset.src) {
        // Same component build: update the title and pins around the frame, keep the frame.
        cur.querySelector(".frame-title").innerHTML = nf.querySelector(".frame-title").innerHTML;
        for (const p of Array.from(cur.querySelectorAll(".cpin"))) p.remove();
        for (const p of Array.from(nf.querySelectorAll(".cpin"))) cur.querySelector(".frame-body").appendChild(p);
        kept.add(cur);
        showLiveFindings(cur);
      }
    }
    for (const f of Array.from(world.children)) if (!kept.has(f)) f.remove();
    for (const nf of Array.from(next.children)) {
      const cur = old.get(nf.dataset.slug);
      if (!(cur && kept.has(cur))) world.appendChild(document.importNode(nf, true));
    }
  }

  // Each live frame reports its size and findings once its component renders.
  const liveFindings = new Map();
  let replaceTimer = 0;
  let keepSlug = "";
  const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const EASE = "cubic-bezier(0.2, 0, 0, 1)";

  // Size a live frame to its content. The iframe takes its new size at once, so the content
  // inside never sees an in-between window, and the frame around it eases from the old size to
  // the new one. Returns whether the size changed.
  function resizeFrame(frame, iframe, width, height) {
    const w = Math.max(240, Math.min(2400, (width || 0) + 2));
    const h = Math.max(40, Math.min(4000, height || 0));
    const ow = parseFloat(iframe.style.width) || iframe.offsetWidth;
    const oh = parseFloat(iframe.style.height) || iframe.offsetHeight;
    if (Math.abs(ow - w) < 1 && Math.abs(oh - h) < 1) return false;
    const body = iframe.parentElement;
    const before = body.getBoundingClientRect();
    iframe.style.width = w + "px";
    iframe.style.height = h + "px";
    if (!calm() && frame.offsetParent && before.height > 0 && !drag) {
      const after = body.getBoundingClientRect();
      body.animate(
        [
          { width: before.width / view.z + "px", height: before.height / view.z + "px", overflow: "hidden" },
          { width: after.width / view.z + "px", height: after.height / view.z + "px", overflow: "hidden" },
        ],
        { duration: 200, easing: EASE },
      );
    }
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

  // Change the view with a short ease, unless the person asked for less motion.
  function glide(next) {
    view = next;
    if (calm()) { apply(); return; }
    world.style.transition = "transform 240ms " + EASE;
    canvas.style.transition = "background-position 240ms " + EASE + ", background-size 240ms " + EASE;
    apply();
    clearTimeout(glide.timer);
    glide.timer = setTimeout(() => { world.style.transition = ""; canvas.style.transition = ""; }, 260);
  }
  window.addEventListener("message", (e) => {
    const msg = e.data;
    if (!msg || (msg.type !== "diatomic:frame" && msg.type !== "diatomic:focus")) return;
    const iframe = $$("iframe.live-frame").find((f) => f.contentWindow === e.source);
    if (!iframe) return;
    if (msg.type === "diatomic:focus") { select(iframe.closest(".frame").dataset.slug, true); return; }
    // A page that loaded after the device toggle changed takes the chosen size.
    if (iframe.closest(".frame").dataset.kind === "page" && msg.width !== deviceSize().width) sendDevice(iframe);
    if (msg.mode && msg.mode !== mode) sendMode(iframe);
    const frame = iframe.closest(".frame");
    const resized = resizeFrame(frame, iframe, msg.width, msg.height);
    liveFindings.set(frame.dataset.slug, (msg.errors || []).concat(msg.findings || []));
    showLiveFindings(frame);
    // The person opened or closed something in this frame: keep it in view once it settles.
    if (resized && msg.interactive) keepSlug = frame.dataset.slug;
    // Frames that grew push the auto-placed ones along.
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
        if (autoFit) fit(frames());
        else if (keepSlug) keepInView(keepSlug);
        keepSlug = "";
      });
    }, 60);
    if (frame.dataset.slug === selected) renderInspector();
  });

  // ---- Device size ---------------------------------------------------------------------------
  // Pages show in a desktop, tablet or mobile window, chosen in the header; kept per project in
  // this browser. The frame resizes its page and reports the new size, so media queries apply.
  const DEVICES = { desktop: { width: 1280, height: 800 }, tablet: { width: 768, height: 1024 }, mobile: { width: 390, height: 844 } };
  const DEVICE_KEY = "dt-device:" + (data.project || "");
  let device = DEVICES[localStorage.getItem(DEVICE_KEY)] ? localStorage.getItem(DEVICE_KEY) : "desktop";
  function deviceSize() { return DEVICES[device]; }
  function sendDevice(iframe) {
    const size = deviceSize();
    iframe.style.width = size.width + 2 + "px";
    iframe.style.height = size.height + "px";
    if (iframe.contentWindow) iframe.contentWindow.postMessage({ type: "diatomic:device", width: size.width, height: size.height }, "*");
  }
  function applyDevice() {
    for (const b of $$("[data-device]")) b.setAttribute("aria-pressed", b.dataset.device === device ? "true" : "false");
    for (const f of $$(".frame[data-kind=page] iframe.live-frame")) sendDevice(f);
    clearTimeout(replaceTimer);
    replaceTimer = setTimeout(() => { place(); if (autoFit) fit(frames()); }, 60);
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-device]");
    if (!b || !DEVICES[b.dataset.device]) return;
    device = b.dataset.device;
    localStorage.setItem(DEVICE_KEY, device);
    applyDevice();
  });
  for (const b of $$("[data-device]")) b.setAttribute("aria-pressed", b.dataset.device === device ? "true" : "false");

  // ---- Light and dark ------------------------------------------------------------------------
  // Frames show in light or dark mode, kept per project: the frame's color-scheme is what its
  // page sees as prefers-color-scheme (frame-core adds the .dark class for class-based themes).
  // Diatomic's own interface has its own dark theme, kept for every project.
  const MODE_KEY = "dt-mode:" + (data.project || "");
  let mode = localStorage.getItem(MODE_KEY) === "dark" ? "dark" : "light";
  function sendMode(iframe) {
    if (iframe.contentWindow) iframe.contentWindow.postMessage({ type: "diatomic:mode", mode: mode, contrast: data.contrast }, "*");
  }
  function applyMode() {
    document.body.dataset.mode = mode;
    for (const f of $$("iframe.live-frame")) sendMode(f);
    for (const b of $$("[data-mode]")) if (b.tagName === "BUTTON") b.setAttribute("aria-pressed", b.dataset.mode === mode ? "true" : "false");
  }
  function applyUiTheme() {
    const dark = document.documentElement.dataset.ui === "dark";
    const b = $("[data-action=ui-theme]");
    if (b) { b.setAttribute("aria-pressed", dark ? "true" : "false"); b.title = dark ? "Light interface" : "Dark interface"; b.setAttribute("aria-label", b.title); }
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-mode]");
    if (b) { mode = b.dataset.mode === "dark" ? "dark" : "light"; localStorage.setItem(MODE_KEY, mode); applyMode(); return; }
    if (e.target.closest("[data-action=ui-theme]")) {
      const dark = document.documentElement.dataset.ui !== "dark";
      if (dark) document.documentElement.dataset.ui = "dark"; else delete document.documentElement.dataset.ui;
      localStorage.setItem("dt-ui", dark ? "dark" : "light");
      applyUiTheme();
    }
  });
  applyMode();
  applyUiTheme();

  function showLiveFindings(frame) {
    const list = liveFindings.get(frame.dataset.slug) || [];
    const ol = frame.querySelector("[data-live-findings]");
    if (ol) ol.innerHTML = list.map((f) => "<li class=error>" + esc(f) + "</li>").join("");
    const n = frame.querySelector("[data-live-count]");
    if (n) { n.hidden = list.length === 0; n.textContent = String(list.length); }
    updateStatus();
  }

  function updateStatus() {
    const st = $("#status");
    if (!st) return;
    let total = Number(st.dataset.specErrors || 0);
    for (const list of liveFindings.values()) total += list.length;
    const rest = Array.from(st.querySelectorAll(".err")).map((e) => " · " + e.outerHTML).join("");
    st.innerHTML = (total
      ? "<button type=button class=problems data-next-problem title='Show the next frame with problems'><b class=count>" + total + "</b> " + (total === 1 ? "problem" : "problems") + "</button>"
      : "✓ No problems found") + rest;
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
    select(withProblems[problemIndex].dataset.slug, true);
  }
  document.addEventListener("click", (e) => {
    if (e.target.closest && e.target.closest("[data-next-problem]")) nextProblem();
  });

  // ---- Live editing --------------------------------------------------------------------------
  // Frames the agent is changing, or whose files just changed, light up in the agent's colour.
  const editing = new Map();
  const WRITERS = ["write", "edit", "component_save", "theme_set", "comment_reply", "project_import"];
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

  // Live reload: swap the sidebar, header and frames, keep the view, selection and panels.
  function reload() {
    if (drag) { pending = true; return; }
    pending = false;
    fetch(location.pathname).then((r) => r.text()).then((html) => {
      const d = new DOMParser().parseFromString(html, "text/html");
      for (const id of ["side", "status", "layout-data"]) {
        const next = d.getElementById(id), cur = document.getElementById(id);
        if (next && cur) cur.innerHTML = next.innerHTML;
      }
      const spec = d.getElementById("status");
      if (spec) $("#status").dataset.specErrors = spec.dataset.specErrors || "0";
      swapFrames(d.getElementById("world"));
      applyEditing();
      data = JSON.parse($("#layout-data").textContent);
      layout = data.layout;
      comments = data.comments;
      init(false);
      const active = document.activeElement;
      if (!(active && active.closest && active.closest("#inspector"))) renderInspector();
      if (openThread) showThread(openThread);
    });
  }

  if (document.body.dataset.live === "true") {
    let es;
    const connect = () => {
      es = new EventSource("/events");
      es.onmessage = reload;
      es.addEventListener("agent", (e) => onAgent(JSON.parse(e.data)));
      es.addEventListener("changed", (e) => { const slugs = JSON.parse(e.data).slugs; openFrames(slugs); markEditing(slugs, "Updated", 2200); });
      // EventSource fires its own "open" event, with no data, when it connects.
      es.addEventListener("open", (e) => { if (!e.data) return; const slugs = JSON.parse(e.data).slugs || []; openFrames(slugs); if (slugs[0]) select(slugs[0], true); });
      es.onerror = () => { es.close(); setTimeout(connect, 1000); };
    };
    connect();
  }

  canvas.addEventListener("contextmenu", (e) => {
    const frame = e.target.closest(".frame");
    if (!frame) return;
    e.preventDefault();
    const body = frame.querySelector(".frame-body").getBoundingClientRect();
    frameMenu(frame.dataset.slug, e.clientX, e.clientY, { x: (e.clientX - body.left) / view.z, y: (e.clientY - body.top) / view.z });
  });
  canvas.addEventListener("dblclick", (e) => {
    const frame = e.target.closest(".frame");
    if (frame) select(frame.dataset.slug, true);
  });
  $("#inspector").addEventListener("input", onInspectorInput);
  $("#inspector").addEventListener("change", (e) => { if (e.target.tagName === "SELECT" || e.target.type === "checkbox") onInspectorInput(e); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });

  window.addEventListener("resize", apply);
  init(true);
})();`;
