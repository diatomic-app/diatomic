/**
 * The MCP App view for component_show: one of the project's own components, running in the chat.
 * The component's page (see frameDocument in @diatomic-app/design) runs in a second sandboxed
 * frame inside this one, so its CSS can't reach the view's controls and its code can't talk to
 * the MCP client. It speaks the MCP Apps protocol (2026-01-26) by hand, like component-view.ts.
 */

/** Where a tool result carries the component's page: for the view only, never the model. */
export const FRAME_META = "diatomic/frame";
/** The tool the view calls for a page too big for its tool result, or that didn't come with it. */
export const FRAME_TOOL = "component_frame";

const STYLE = String.raw`
:root { color-scheme: light; --fg: #1a1a1a; --muted: #5f6368; --bg: #fff; --line: #d9dbe0; --sunk: #f3f4f6; --bad: #b42318; }
:root[data-theme="dark"] { color-scheme: dark; --fg: #f1f1f1; --muted: #b0b4ba; --bg: #1f1f1f; --line: #3d4045; --sunk: #2b2d30; --bad: #ff9b8f; }
* { box-sizing: border-box; }
html, body { margin: 0; background: transparent; }
body { padding: 12px; color: var(--color-text-primary, var(--fg)); font: 14px/1.45 var(--font-sans, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif); }
[hidden] { display: none !important; }
header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-bottom: 10px; }
header div:first-child { min-width: 0; margin-right: auto; }
h1 { margin: 0; font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
small { display: block; color: var(--color-text-secondary, var(--muted)); font-size: 12px; overflow-wrap: anywhere; }
.group { display: flex; padding: 2px; gap: 2px; border-radius: 8px; background: var(--color-background-secondary, var(--sunk)); }
.group button { min-height: 28px; padding: 0 10px; border: 0; border-radius: 6px; background: none; color: inherit; font: inherit; font-size: 13px; cursor: pointer; }
.group button:hover { background: color-mix(in srgb, currentColor 8%, transparent); }
.group button[aria-pressed="true"] { background: var(--color-background-primary, var(--bg)); box-shadow: 0 1px 2px rgb(0 0 0 / .16); }
.group button:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
.stage { overflow: hidden; border: 1px solid var(--color-border-primary, var(--line)); border-radius: 10px; background: #fff; }
.stage[data-mode="dark"] { background: #0b0b0d; }
iframe { display: block; border: 0; width: 100%; height: 120px; transform-origin: 0 0; }
ul { margin: 10px 0 0; padding: 0; list-style: none; font-size: 13px; }
li { padding: 4px 0; overflow-wrap: anywhere; }
li[data-bad] { color: var(--bad); }
.note { margin: 0; color: var(--color-text-secondary, var(--muted)); }
`;

const SCRIPT = String.raw`(() => {
  const $ = (id) => document.getElementById(id);
  const frame = $("frame");
  const stage = $("stage");
  // Pages render at a real window's size and are scaled to fit, so their layout is the real one.
  const DEVICES = { Desktop: [1280, 800, "desktop"], Tablet: [768, 1024, "tablet"], Mobile: [390, 844, "mobile"] };
  // Clients stop a view at about 800px tall, so taller components scroll inside their frame.
  const MAX_HEIGHT = 640;

  const send = (message) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
  const notify = (method, params = {}) => send({ method, params });
  const waiting = new Map();
  let nextId = 1;
  const request = (method, params) =>
    new Promise((done, fail) => {
      const id = nextId++;
      waiting.set(id, { done, fail });
      send({ id, method, params });
    });

  let host = {};
  let shown;
  let mode = "light";
  let picked = false;
  let device = "Desktop";
  let measured = 120;
  let told = "";

  const note = (text) => {
    $("note").textContent = text;
    $("note").hidden = !text;
    $("view").hidden = Boolean(text);
  };

  function buttons(id, label, names, current, pick) {
    const group = $(id);
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    group.replaceChildren(
      ...names.map((name) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = name;
        button.setAttribute("aria-pressed", String(name === current()));
        button.onclick = () => {
          pick(name);
          for (const b of group.children) b.setAttribute("aria-pressed", String(b.textContent === current()));
        };
        return button;
      }),
    );
  }

  function setMode(next) {
    mode = next;
    stage.dataset.mode = mode;
    frame.contentWindow?.postMessage({ type: "diatomic:mode", mode }, "*");
  }

  function layout() {
    if (!shown) return;
    if (!shown.route) {
      frame.style.height = Math.min(measured, MAX_HEIGHT) + "px";
      return;
    }
    const [width, height] = DEVICES[device];
    const scale = Math.min(1, stage.clientWidth / width);
    frame.style.width = width + "px";
    frame.style.height = height + "px";
    frame.style.transform = "scale(" + scale + ")";
    frame.style.marginLeft = Math.max(0, (stage.clientWidth - width * scale) / 2) + "px";
    stage.style.height = Math.min(height * scale, MAX_HEIGHT) + 2 + "px";
  }

  function setDevice(name) {
    device = name;
    const [width, height, key] = DEVICES[name];
    frame.contentWindow?.postMessage({ type: "diatomic:device", device: key, width, height }, "*");
    layout();
  }

  function report(m) {
    if (!shown?.route) measured = Math.max(48, Math.ceil(m.height) || 0);
    layout();
    const errors = Array.isArray(m.errors) ? m.errors : [];
    const findings = Array.isArray(m.findings) ? m.findings : [];
    const line = (text, bad) => {
      const item = document.createElement("li");
      item.textContent = text;
      if (bad) item.dataset.bad = "";
      return item;
    };
    $("findings").replaceChildren(...errors.map((e) => line(e, true)), ...findings.map((f) => line(f)));
    // Tell the agent what went wrong in the frame, once: it only knows the build worked.
    const problems = [...errors, ...findings].join("\n").slice(0, 2000);
    if (!problems || problems === told || !host.updateModelContext) return;
    told = problems;
    request("ui/update-model-context", {
      content: [{ type: "text", text: "Diatomic's preview of " + shown.component + " reports:\n" + problems }],
    }).catch(() => {});
  }

  async function result(params) {
    const text = (params?.content ?? []).map((c) => c.text ?? "").join("\n");
    if (params?.isError) return note(text || "The component couldn't be rendered.");
    const data = params?.structuredContent;
    if (!data?.id) return note(text || "There is no component to show.");
    let html = params._meta?.["${FRAME_META}"]?.html;
    if (!html) {
      note("Loading " + data.component + "…");
      try {
        const got = await request("tools/call", { name: "${FRAME_TOOL}", arguments: data.request });
        html = got?._meta?.["${FRAME_META}"]?.html ?? got?.structuredContent?.html;
        if (got?.isError || !html) throw new Error((got?.content ?? []).map((c) => c.text ?? "").join("\n"));
      } catch (error) {
        return note("This app couldn't load the component. " + (error?.message ?? ""));
      }
    }
    shown = data;
    note("");
    $("title").textContent = data.component;
    $("file").textContent = data.file;
    if (data.mode) {
      mode = data.mode;
      picked = true;
    }
    buttons("modes", "Colour mode", ["Light", "Dark"], () => (mode === "dark" ? "Dark" : "Light"), (name) => {
      picked = true;
      setMode(name.toLowerCase());
    });
    $("devices").hidden = !data.route;
    if (data.route) buttons("devices", "Window size", Object.keys(DEVICES), () => device, setDevice);
    stage.dataset.mode = mode;
    frame.title = "Preview of " + data.component;
    frame.srcdoc = mode === "dark" ? html.replace("<html", '<html data-start="dark"') : html;
    layout();
  }

  function context(ctx) {
    if (!ctx) return;
    if (ctx.theme) {
      document.documentElement.dataset.theme = ctx.theme;
      if (!picked && ctx.theme !== mode) {
        setMode(ctx.theme === "dark" ? "dark" : "light");
        for (const b of $("modes").children)
          b.setAttribute("aria-pressed", String(b.textContent.toLowerCase() === mode));
      }
    }
    for (const [key, value] of Object.entries(ctx.styles?.variables ?? {}))
      if (key.startsWith("--") && value) document.documentElement.style.setProperty(key, value);
  }

  window.addEventListener("message", (event) => {
    const m = event.data;
    if (event.source === frame.contentWindow) {
      // The component's own code can post here too, so take only what a report holds.
      if (m?.type === "diatomic:frame") report(m);
      return;
    }
    if (event.source !== window.parent || m?.jsonrpc !== "2.0") return;
    if (m.id !== undefined && !m.method) {
      const wait = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) wait?.fail(new Error(m.error.message));
      else wait?.done(m.result);
    } else if (m.method === "ui/notifications/tool-result") void result(m.params);
    else if (m.method === "ui/notifications/tool-cancelled") note("Rendering was cancelled.");
    else if (m.method === "ui/notifications/host-context-changed") context(m.params);
    else if (m.method && m.id !== undefined) {
      if (m.method === "ping" || m.method === "ui/resource-teardown") send({ id: m.id, result: {} });
      else send({ id: m.id, error: { code: -32601, message: "Method not found" } });
    }
  });

  request("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: "diatomic-live-component", version: "1.0.0" },
    appCapabilities: { availableDisplayModes: ["inline"] },
  }).then(
    (r) => {
      host = r?.hostCapabilities ?? {};
      context(r?.hostContext);
      notify("ui/notifications/initialized");
      let last = "";
      const size = () => {
        layout();
        const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
        const width = Math.ceil(window.innerWidth);
        if (last === width + "x" + height) return;
        last = width + "x" + height;
        notify("ui/notifications/size-changed", { width, height });
      };
      new ResizeObserver(size).observe(document.documentElement);
      size();
    },
    () => note("The preview couldn't connect to this app."),
  );
})();`;

// A srcdoc frame inherits this policy, so it allows what the component's page needs inline.
const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'";

export const LIVE_VIEW_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<title>Diatomic live component</title>
<style>${STYLE}</style>
</head>
<body>
<p id="note" class="note" role="status">Rendering the component…</p>
<main id="view" hidden>
<header><div><h1 id="title"></h1><small id="file"></small></div><div id="devices" class="group" hidden></div><div id="modes" class="group"></div></header>
<div id="stage" class="stage"><iframe id="frame" sandbox="allow-scripts"></iframe></div>
<ul id="findings" aria-label="Findings"></ul>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
