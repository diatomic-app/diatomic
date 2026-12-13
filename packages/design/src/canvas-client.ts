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
  const GAP = 80, MAX_ROW = 2400, MIN_Z = 0.1, MAX_Z = 4;
  let data = JSON.parse($("#layout-data").textContent);
  let layout = data.layout;
  let comments = data.comments;
  let commenting = false;
  let draft = null;
  let openThread = "";
  let view = JSON.parse(sessionStorage.getItem("dt-view") || "null");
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

  function frames() { return $$(".frame"); }
  function pos(f) { return { x: parseFloat(f.style.left) || 0, y: parseFloat(f.style.top) || 0 }; }

  // Frames with a saved position go there; the rest flow by the chosen arrangement.
  function place() {
    let x = 0, y = 0, rowH = 0, cx = 0, cy = 0;
    const saved = Object.values(layout.frames);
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
    for (const f of frames()) f.classList.toggle("selected", f.dataset.slug === selected);
    for (const b of $$("[data-select]")) b.setAttribute("aria-current", b.dataset.select === selected ? "true" : "false");
    const info = $("#selection");
    const f = frames().find((x) => x.dataset.slug === selected);
    if (info) info.textContent = f ? f.dataset.name + " · " + f.dataset.kind : "";
    if (focus && f) fit([f], 1);
  }

  function save() {
    fetch("/api/layout", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(layout) })
      .then((r) => r.ok ? r.json() : null)
      .then((l) => { if (l) layout = l; })
      .catch(() => {});
  }

  function submitDraft() {
    const text = $("#composer textarea").value.trim();
    if (!draft || !text) return;
    post("/api/comments", { slug: draft.slug, x: draft.x, y: draft.y, text: text })
      .then(() => setCommenting(false))
      .catch(() => {});
  }

  function typing(t) {
    return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  }

  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
    else { view.x -= e.deltaX; view.y -= e.deltaY; apply(); }
  }, { passive: false });

  canvas.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".pop")) return;
    const title = e.target.closest(".frame-title");
    const frame = e.target.closest(".frame");
    if (e.target.closest(".cpin")) return;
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
    const t = e.target.closest("[data-action],[data-select],[data-arrange],[data-comment],.panel-toggle");
    if (!t) return;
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
        }).catch(() => {});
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
      .then((r) => r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status)));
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
    place();
    if (first && !view) fit(frames());
    else apply();
    select(frames().some((f) => f.dataset.slug === selected) ? selected : "");
  }

  // Live reload: swap the sidebar, header and frames, keep the view, selection and panels.
  function reload() {
    if (drag) { pending = true; return; }
    pending = false;
    fetch(location.pathname).then((r) => r.text()).then((html) => {
      const d = new DOMParser().parseFromString(html, "text/html");
      for (const id of ["side", "world", "status", "layout-data"]) {
        const next = d.getElementById(id), cur = document.getElementById(id);
        if (next && cur) cur.innerHTML = next.innerHTML;
      }
      data = JSON.parse($("#layout-data").textContent);
      layout = data.layout;
      comments = data.comments;
      init(false);
      if (openThread) showThread(openThread);
    });
  }

  if (document.body.dataset.live === "true") {
    let es;
    const connect = () => {
      es = new EventSource("/events");
      es.onmessage = reload;
      es.onerror = () => { es.close(); setTimeout(connect, 1000); };
    };
    connect();
  }

  window.addEventListener("resize", apply);
  init(true);
})();`;
