/**
 * The MCP App view for component_render: Claude, ChatGPT and other clients with MCP Apps show it
 * in the chat, in a sandboxed iframe. One self-contained HTML page that loads nothing from the
 * network. It speaks the MCP Apps protocol (2026-01-26) over postMessage by hand, since it needs
 * only the handshake, the tool result, the host's theme and its own size.
 * Spec: https://github.com/modelcontextprotocol/ext-apps
 */

export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

const STYLE = String.raw`
:root { color-scheme: light; --fg: #1a1a1a; --muted: #5f6368; --bg: #fff; --line: #d9dbe0; --sunk: #f3f4f6; --bad: #b42318; --good: #1b6e3c; }
:root[data-theme="dark"] { color-scheme: dark; --fg: #f1f1f1; --muted: #b0b4ba; --bg: #1f1f1f; --line: #3d4045; --sunk: #2b2d30; --bad: #ff9b8f; --good: #7fd6a0; }
* { box-sizing: border-box; }
html, body { margin: 0; background: transparent; }
body { padding: 16px; color: var(--color-text-primary, var(--fg)); font: 14px/1.45 var(--font-sans, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif); }
header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin-bottom: 12px; }
h1 { margin: 0; font-size: 16px; font-weight: 600; overflow-wrap: anywhere; }
.status { color: var(--good); }
.status[data-bad] { color: var(--bad); }
.sizes { display: flex; margin-left: auto; padding: 2px; gap: 2px; border-radius: 8px; background: var(--color-background-secondary, var(--sunk)); }
.sizes button { min-width: 64px; min-height: 28px; padding: 0 10px; border: 0; border-radius: 6px; background: none; color: inherit; font: inherit; font-size: 13px; cursor: pointer; }
.sizes button[aria-pressed="true"] { background: var(--color-background-primary, var(--bg)); box-shadow: 0 0 0 1px var(--color-border-primary, var(--line)); }
.sizes button:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
.stage { border: 1px solid var(--color-border-primary, var(--line)); border-radius: 10px; padding: 4px 16px 16px; color: #1a1a1a; }
.stage[data-dark] { color: #f1f1f1; }
h2 { margin: 12px 0 8px; font-size: 13px; font-weight: 600; }
.row { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, var(--cell)), 1fr)); gap: 16px 20px; }
figure { margin: 0; min-width: 0; }
figure > div { display: flex; align-items: center; min-height: 48px; padding: 4px; }
figcaption { padding: 0 4px; font-size: 12px; opacity: .8; }
figcaption b { font-weight: 600; }
.stage input::placeholder { color: var(--ph); opacity: 1; }
.findings { margin: 12px 0 0; padding: 0; list-style: none; }
.findings li { padding: 8px 0; border-top: 1px solid var(--color-border-primary, var(--line)); overflow-wrap: anywhere; }
.findings li:first-child { border-top: 0; }
.findings small { display: block; color: var(--color-text-secondary, var(--muted)); font-size: 12px; }
@media (max-width: 480px) { body { padding: 8px; } .stage { padding: 4px 10px 12px; } .row { gap: 14px 8px; } .sizes { margin-left: 0; } }
.note { margin: 0; color: var(--color-text-secondary, var(--muted)); }
`;

const SCRIPT = String.raw`(() => {
  const app = document.getElementById("app");
  const sizeNames = { sm: "Small", md: "Medium", lg: "Large" };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const el = (tag, props, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };
  const note = (text) => app.replaceChildren(el("p", { className: "note", textContent: text }));

  // MCP Apps: JSON-RPC 2.0 messages to and from the host frame.
  const send = (message) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
  const notify = (method, params = {}) => send({ method, params });
  const INIT = 1;

  let data;
  let size;

  function context(ctx) {
    if (!ctx) return;
    if (ctx.theme) document.documentElement.dataset.theme = ctx.theme;
    for (const [key, value] of Object.entries(ctx.styles?.variables ?? {}))
      if (key.startsWith("--") && value) document.documentElement.style.setProperty(key, value);
  }

  function isDark(hex) {
    const n = Number.parseInt(String(hex).slice(1), 16);
    return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 < 128;
  }

  function result(params) {
    if (params?.isError) {
      const text = (params.content ?? []).map((c) => c.text ?? "").join("\n");
      return note(text || "The component couldn't be rendered.");
    }
    const d = params?._meta?.["diatomic/view"] ?? params?.structuredContent;
    if (!Array.isArray(d?.instances)) return note("There is no component to show.");
    data = {
      ...d,
      findings: d.findings ?? [],
      instances: d.instances.map((i) => {
        const [intent, size, state] = i.id.split("/");
        return { ...i, intent, size, state };
      }),
    };
    const sizes = new Set(data.instances.map((i) => i.size));
    size = sizes.has("md") ? "md" : [...sizes][0];
    draw();
  }

  function draw() {
    const errors = data.findings.filter((f) => f.severity === "error").length;
    const sizes = [...new Set(data.instances.map((i) => i.size))];
    const status = el("span", {
      className: "status",
      textContent: errors
        ? errors + (errors === 1 ? " accessibility problem" : " accessibility problems")
        : "Accessibility checks pass",
    });
    if (errors) status.dataset.bad = "";
    const header = el("header", {}, el("h1", { textContent: data.title ?? data.component }), status);
    if (sizes.length > 1) {
      const group = el("div", { className: "sizes" });
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "Size");
      for (const s of sizes) {
        const button = el("button", { type: "button", textContent: sizeNames[s] ?? s });
        button.setAttribute("aria-pressed", String(s === size));
        button.onclick = () => {
          size = s;
          draw();
          app.querySelector('.sizes [aria-pressed="true"]')?.focus();
        };
        group.append(button);
      }
      header.append(group);
    }

    const stage = el("div", { className: "stage" });
    const surface =
      typeof data.surface === "string" && /^#[0-9a-fA-F]{3,8}$/.test(data.surface)
        ? data.surface
        : "#ffffff";
    stage.style.background = surface;
    if (isDark(surface)) stage.dataset.dark = "";
    const shown = data.instances.filter((i) => i.size === size);
    // With one state, as for badges, the intents share a row instead.
    const oneState = new Set(shown.map((i) => i.state)).size === 1;
    const intents = oneState ? [undefined] : [...new Set(shown.map((i) => i.intent))];
    for (const intent of intents) {
      const row = el("div", { className: "row" });
      for (const i of shown.filter((x) => oneState || x.intent === intent)) {
        const bad = data.findings.some((f) => f.instance === i.id && f.severity === "error");
        // Pictures of states, not controls: inert keeps them out of the tab order.
        const picture = el("div", { innerHTML: i.html, inert: true });
        const caption = el("figcaption", {}, cap(oneState ? i.intent : i.state));
        if (bad) caption.append(" · ", el("b", { textContent: "Problem" }));
        row.append(el("figure", {}, picture, caption));
      }
      if (intents.length > 1) stage.append(el("h2", { textContent: cap(intent) }));
      else row.style.paddingTop = "12px";
      stage.append(row);
    }

    const parts = [header, stage];
    if (data.findings.length) {
      // The same problem in many states is one line.
      const byMessage = new Map();
      for (const f of data.findings)
        byMessage.set(f.message, [...(byMessage.get(f.message) ?? []), f.instance]);
      const list = el("ul", { className: "findings" });
      for (const [message, where] of byMessage) {
        const places = where.filter((w) => w !== "*").map((w) => w.replaceAll("/", " "));
        const item = el("li", { textContent: message });
        if (places.length) item.append(el("small", { textContent: places.join(", ") }));
        list.append(item);
      }
      parts.push(list);
    }
    app.replaceChildren(...parts);

    // Columns as wide as the widest instance, so states line up under each other.
    let widest = 80;
    for (const child of app.querySelectorAll("figure > div > *")) {
      child.style.flex = "none";
      widest = Math.max(widest, child.offsetWidth);
      child.style.flex = "";
    }
    stage.style.setProperty("--cell", widest + 8 + "px");
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const m = event.data;
    if (m?.jsonrpc !== "2.0") return;
    if (m.id === INIT && !m.method) {
      if (m.error) return note("The preview couldn't connect to this app.");
      context(m.result?.hostContext);
      notify("ui/notifications/initialized");
      let last = "";
      const report = () => {
        const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
        const width = Math.ceil(window.innerWidth);
        if (last === width + "x" + height) return;
        last = width + "x" + height;
        notify("ui/notifications/size-changed", { width, height });
      };
      new ResizeObserver(report).observe(document.documentElement);
      report();
    } else if (m.method === "ui/notifications/tool-result") result(m.params);
    else if (m.method === "ui/notifications/tool-cancelled") note("Rendering was cancelled.");
    else if (m.method === "ui/notifications/host-context-changed") context(m.params);
    else if (m.method && m.id !== undefined) {
      if (m.method === "ping" || m.method === "ui/resource-teardown") send({ id: m.id, result: {} });
      else send({ id: m.id, error: { code: -32601, message: "Method not found" } });
    }
  });

  send({
    id: INIT,
    method: "ui/initialize",
    params: {
      protocolVersion: "2026-01-26",
      appInfo: { name: "diatomic-component", version: "1.0.0" },
      appCapabilities: { availableDisplayModes: ["inline"] },
    },
  });
})();`;

export const COMPONENT_VIEW_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>Diatomic component preview</title>
<style>${STYLE}</style>
</head>
<body>
<main id="app"><p class="note">Rendering the component…</p></main>
<script>${SCRIPT}</script>
</body>
</html>
`;
