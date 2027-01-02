import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exportComponentCss, exportDtcg } from "./export.js";
import { renderGallery } from "./gallery.js";
import type { LiveBuild, LiveComponent } from "./live/build.js";
import { startPreview } from "./preview.js";
import { normalizeSpec } from "./spec.js";
import { tokensFor } from "./theme.js";
import {
  addComment,
  flagPrototype,
  initWorkspace,
  loadComments,
  loadLayout,
  loadPrototypes,
  loadWorkspace,
  normalizeLayout,
  saveLayout,
  saveTheme,
  unflagPrototype,
  updateComment,
} from "./workspace.js";

async function workspace(): Promise<string> {
  const root = join(await mkdtemp(join(tmpdir(), "diatomic-canvas-")), "diatomic");
  await initWorkspace(root);
  return root;
}

function post(
  url: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; text: string }> {
  return new Promise((done, fail) => {
    const req = request(
      new URL(path, url),
      { method: "POST", headers: { "content-type": "application/json", ...headers } },
      (res) => {
        let text = "";
        res.on("data", (d) => {
          text += d;
        });
        res.on("end", () => done({ status: res.statusCode ?? 0, text }));
      },
    );
    req.on("error", fail);
    req.end(JSON.stringify(body));
  });
}

describe("canvas page", () => {
  it("has the frames panel, the component panel and a frame per component", async () => {
    const root = await workspace();
    await addComment(root, { slug: "button", x: 10, y: 20, text: "Too <b>bold</b>" });
    const html = renderGallery(await loadWorkspace(root), { live: true });
    expect(html).toContain('id="find"');
    expect(html).toContain('data-group="components"');
    expect(html).toContain('data-select="icon-button"');
    expect(html).toContain('<span id="status" data-spec-errors="0" data-total="5">5 frames</span>');
    expect(html).toContain('id="inspector"');
    // One icon per right-hand panel: the component and the chat.
    expect(html).toMatch(/data-dock="component" aria-controls="inspector"/);
    expect(html).toMatch(/data-dock="ask" aria-controls="ask-panel"/);
    expect(html).toContain('id="stepper"');
    // With nothing selected, the component panel shows a link to Brand, comments and layout (colour/font controls live on the Brand page).
    const overview = html.slice(html.indexOf('<template id="overview">'));
    for (const part of ["<h3>Brand</h3>", "<h3>Comments", "<h3>Layout</h3>", "data-arrange"])
      expect(overview).toContain(part);
    expect(html).toContain('id="brand-page"');
    expect(html).toContain('data-view="brand"');
    expect(html).toContain('data-brand-k="seed"');
    expect(html).toContain('data-brand-k="fontFamily"');
    expect(html.match(/class="frame"/g)).toHaveLength(5);
    expect(html).toContain('data-slug="icon-button"');
    expect(html).toContain('class="cpin"');
    expect(html).toContain("Too &#60;b&#62;bold");
    expect(html).not.toContain("<b>bold</b>");
    expect(html).toContain('data-live="true"');
  });

  it("names the project and branch in the header, escaped", async () => {
    const ws = await loadWorkspace(await workspace());
    const html = renderGallery(ws, { projectName: "<acme>", branch: "feat/x" });
    expect(html).toContain("<title>Diatomic · &#60;acme&#62;</title>");
    expect(html).toContain('<span class="proj-name">&#60;acme&#62;</span>');
    expect(html).toContain('<span class="proj-branch">feat/x</span>');
    expect(renderGallery(ws)).not.toContain('class="proj-name"');
  });

  it("opens on the opening screen, with the project's frames closed and their iframes not created", async () => {
    const ws = await loadWorkspace(await workspace());
    const card: LiveComponent = {
      slug: "card",
      name: "Card",
      file: "src/card.tsx",
      props: {},
      parts: [],
      framework: "react",
    };
    const html = renderGallery(ws, {
      projectName: "<acme>",
      project: { components: [card], styles: [], version: 1 } as unknown as LiveBuild,
      frameOrigin: "http://127.0.0.1:4801",
    });
    expect(html).toContain('<main class="canvas opening"');
    expect(html).toContain("<span>Opening &#60;acme&#62;</span>");
    expect(html).toContain('<div class="frame app" hidden data-slug="card"');
    expect(html).toContain('<template data-live><iframe class="live-frame"');
  });

  it("renders agent connection status in the ask box and accepts valid script syntax", async () => {
    const ws = await loadWorkspace(await workspace());
    const offlineHtml = renderGallery(ws);
    expect(offlineHtml).toContain("Agent offline · copies prompt");
    expect(offlineHtml).toContain("Agent connected");
    const scriptStart = offlineHtml.lastIndexOf("<script>") + "<script>".length;
    const scriptEnd = offlineHtml.lastIndexOf("</script>");
    expect(() => new Function(offlineHtml.slice(scriptStart, scriptEnd))).not.toThrow();

    const connectedHtml = renderGallery(ws, { agent: { connected: true, busy: false } });
    expect(connectedHtml).toContain('"agent":{"connected":true,"busy":false}');
  });

  it("takes every duration from the motion tokens, which reduced motion sets to zero", async () => {
    const html = renderGallery(await loadWorkspace(await workspace()));
    expect(html).toContain(
      "@media (prefers-reduced-motion:reduce){:root{--m-small:0s;--m-frame:0s;--m-view:0s}}",
    );
    const css = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
    // The pulsing dots have their own reduced-motion rule.
    const timed = [...css.matchAll(/transition(?:-duration)?:([^;}]*)/g)].map((m) => m[1]);
    expect(timed.length).toBeGreaterThan(5);
    for (const value of timed) expect(value).not.toMatch(/(?<![\w-])(?!0s)[\d.]+m?s\b/);
  });

  it("keeps the side menu displayed on focus and avoids title/panel overlap", async () => {
    const html = renderGallery(await loadWorkspace(await workspace()));
    expect(html).toContain("function focusFrame(slug)");
    expect(html).toContain("let focusArriving");
    expect(html).toContain("component_examples_save");
    expect(html).not.toContain('if (panels.side) setPanel("side", false)');
    expect(html).toContain("if (!awaitingSize) fit([f], 1, true)");
    // A frame opened far off screen still loads, and the view follows it when others push it.
    expect(html).toContain('iframe.loading = "eager"');
    expect(html).toContain("followFocus();");
    expect(html).toContain("layout.frames[lastDragged] = pos(drag.frame)");
    expect(html).toContain("x0 < b.x + b.w + 24");
    expect(html).toContain(
      'html.no-side .side,html[data-dock=""] .dock{visibility:hidden;pointer-events:none;',
    );
    expect(html).toContain("@media (max-width:960px)");
    expect(html).toContain("overflow:hidden;overflow:clip");
    expect(html).toContain("max-width:calc(100% - 16px)");
    const scriptStart = html.lastIndexOf("<script>") + "<script>".length;
    const scriptEnd = html.lastIndexOf("</script>");
    const script = html.slice(scriptStart, scriptEnd);
    expect(() => new Function(script)).not.toThrow();
    expect(script.match(/\bfunction setPicking\(/g)).toHaveLength(1);
    expect(script).toContain("let selections = [];");
    expect(script).toContain("id=pick-chips");
    expect(html).toContain('id="find-clear"');
    expect(html).toContain('id="find-empty"');
    expect(html).toContain("--accent-soft:var(--accent-tint)");
    expect(html).toContain("--line2:");
  });

  it("includes @-mention autocomplete and component reference labels in chat and selection bar", async () => {
    const html = renderGallery(await loadWorkspace(await workspace()));
    expect(html).toContain("id=mention-pop");
    expect(html).toContain("function formatMention(");
    expect(html).toContain("function referencedComponentsText(");
    expect(html).toContain("Reference in chat with ");
    expect(html).toContain("Referenced components: ");
    expect(html).toContain("@ to reference");
    expect(html).toContain(".mention-pop{");
    const scriptStart = html.lastIndexOf("<script>") + "<script>".length;
    const scriptEnd = html.lastIndexOf("</script>");
    expect(() => new Function(html.slice(scriptStart, scriptEnd))).not.toThrow();
  });

  it("serves a slim partial HTML payload for live reloads without CSS or client script", async () => {
    const root = await workspace();
    const ws = await loadWorkspace(root);
    const full = renderGallery(ws, { live: true });
    const partial = renderGallery(ws, { live: true, partial: true });
    expect(partial.length).toBeLessThan(full.length / 2);
    for (const id of ["side", "world", "brand-page", "overview", "layout-data"]) {
      expect(partial).toContain(`id="${id}"`);
    }
    expect(partial).not.toContain("<style>");
    expect(partial).not.toContain("CANVAS_SCRIPT");
    expect(partial).not.toContain("function focusFrame(");

    const server = await startPreview({ root, port: 0, project: false });
    try {
      const res = await fetch(new URL("/?partial=1", server.url));
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain('id="world"');
      expect(body).not.toContain("<style>");
      expect(body).not.toContain("function focusFrame(");
    } finally {
      await server.close();
    }
  });
});

describe("layout and comments on disk", () => {
  it("drops malformed layout entries", () => {
    expect(
      normalizeLayout({
        arrange: "spiral",
        frames: { ok: { x: 1.6, y: 2 }, "../x": { x: 1, y: 1 }, bad: { x: "1", y: 2 } },
        alone: ["page-home", "../x", 3],
      }),
    ).toEqual({
      arrange: "grid",
      frames: { ok: { x: 2, y: 2 } },
      expanded: [],
      alone: ["page-home"],
    });
  });

  it("adds, replies to and resolves comments", async () => {
    const root = await workspace();
    const c = await addComment(root, { slug: "card", x: 5, y: 5, text: " Needs more padding " });
    expect(c.text).toBe("Needs more padding");
    await updateComment(root, c.id, { reply: "Done", author: "Diatomic", resolved: true });
    const [saved] = await loadComments(root);
    expect(saved).toMatchObject({
      resolved: true,
      replies: [{ author: "Diatomic", text: "Done" }],
    });
    await expect(addComment(root, { slug: "card", text: "" })).rejects.toThrow(/needs text/);
    await expect(addComment(root, { slug: "../x", text: "hi" })).rejects.toThrow(/slug/);
  });
});

describe("broken or busy workspace files", () => {
  it("never overwrites a broken comments, layout or theme file", async () => {
    const root = await workspace();
    for (const file of ["comments.json", "layout.json", "theme.json"])
      await writeFile(join(root, file), "{ half written", "utf8");
    await expect(addComment(root, { slug: "card", text: "hi" })).rejects.toThrow(/valid JSON/);
    await expect(saveTheme(root, { radius: 4 })).rejects.toThrow(/valid JSON/);
    expect(await readFile(join(root, "comments.json"), "utf8")).toBe("{ half written");
    expect(await readFile(join(root, "theme.json"), "utf8")).toBe("{ half written");
    // The preview still loads, and says which files are broken.
    const ws = await loadWorkspace(root);
    expect(ws.comments).toEqual([]);
    expect(ws.fileErrors.map((e) => e.split(":")[0])).toEqual([
      "theme.json",
      "layout.json",
      "comments.json",
    ]);
    expect(renderGallery(ws)).toContain("comments.json");
  });

  it("keeps every comment when many are added at once", async () => {
    const root = await workspace();
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => addComment(root, { slug: "card", text: `c${i}` })),
    );
    expect(await loadComments(root)).toHaveLength(20);
  });

  it("keeps theme fields when two changes land at once", async () => {
    const root = await workspace();
    await Promise.all([saveTheme(root, { radius: 3 }), saveTheme(root, { spacingBase: 6 })]);
    expect((await loadWorkspace(root)).theme).toMatchObject({ radius: 3, spacingBase: 6 });
  });
});

describe("preview API", () => {
  it("saves layout and comments from the page, and refuses other origins", async () => {
    const root = await workspace();
    const server = await startPreview({ root, port: 0 });
    try {
      const layout = await post(server.url, "/api/layout", {
        arrange: "row",
        frames: { card: { x: 100, y: 50 } },
      });
      expect(layout.status).toBe(200);
      expect(await loadLayout(root)).toEqual({
        arrange: "row",
        frames: { card: { x: 100, y: 50 } },
        expanded: [],
        alone: [],
      });

      const made = await post(server.url, "/api/comments", {
        slug: "card",
        x: 1,
        y: 2,
        text: "Hi",
        target: { kind: "component", name: " Button ", file: "src/Button.tsx", line: 0, evil: 1 },
      });
      const comment = JSON.parse(made.text);
      expect(comment).toMatchObject({ slug: "card", text: "Hi", author: "you" });
      expect(comment.target).toEqual({
        kind: "component",
        name: "Button",
        file: "src/Button.tsx",
      });
      const resolved = await post(server.url, `/api/comments/${comment.id}`, { resolved: true });
      expect(JSON.parse(resolved.text).resolved).toBe(true);

      const evil = await post(server.url, "/api/layout", {}, { origin: "https://evil.example" });
      expect(evil.status).toBe(403);
      const rebind = await post(server.url, "/api/layout", {}, { host: "evil.example" });
      expect(rebind.status).toBe(403);
      const missing = await post(server.url, "/api/comments/nope", { resolved: true });
      expect(missing.status).toBe(400);

      const noAgent = await post(server.url, "/api/prompt", { prompt: "Make it rounder" });
      expect(noAgent.status).toBe(503);
    } finally {
      await server.close();
    }
  });

  it("dispatches prompts to a connected agent and rejects empty ones", async () => {
    const root = await workspace();
    const received: Array<{ prompt: string; slug?: string; name?: string; file?: string }> = [];
    const server = await startPreview({
      root,
      port: 0,
      onPrompt: (input) => {
        received.push(input);
      },
    });
    try {
      const bad = await post(server.url, "/api/prompt", { prompt: "   " });
      expect(bad.status).toBe(400);

      const ok = await post(server.url, "/api/prompt", {
        prompt: "Make the primary button taller",
        slug: "button",
        name: "Button",
        file: "src/Button.tsx",
      });
      expect(ok.status).toBe(202);
      expect(JSON.parse(ok.text)).toEqual({ ok: true, queued: false });
      await new Promise((r) => setTimeout(r, 20));
      expect(received).toEqual([
        {
          prompt: "Make the primary button taller",
          slug: "button",
          name: "Button",
          file: "src/Button.tsx",
        },
      ]);
    } finally {
      await server.close();
    }
  });

  it("stores picked element selections and attaches them to agent prompts", async () => {
    const root = await workspace();
    const received: Array<{ prompt: string; selections?: unknown[] }> = [];
    const server = await startPreview({
      root,
      port: 0,
      project: false,
      onPrompt: (input) => {
        received.push(input);
      },
    });
    try {
      const added = await post(server.url, "/api/selections", {
        action: "add",
        element: {
          slug: "button",
          frameName: "Button",
          frameFile: "src/Button.tsx",
          tag: "button",
          component: "Button",
          label: "Delete",
          selector: "button.bg-destructive",
          variant: "destructive",
          source: { fileName: "src/Button.tsx", lineNumber: 42 },
        },
      });
      expect(added.status).toBe(200);
      const list = JSON.parse(added.text) as Array<{ id: string; component?: string }>;
      expect(list).toHaveLength(1);
      expect(list[0]?.component).toBe("Button");

      const got = await fetch(new URL("/api/selections", server.url));
      expect(got.status).toBe(200);
      expect(await got.json()).toHaveLength(1);

      const asked = await post(server.url, "/api/prompt", { prompt: "Make it pill-shaped" });
      expect(asked.status).toBe(202);
      await new Promise((r) => setTimeout(r, 20));
      expect(received[0]?.prompt).toContain("<selected_elements>");
      expect(received[0]?.prompt).toContain('Button <button> "Delete"');
      expect(received[0]?.prompt).toContain("src/Button.tsx:42");
      expect(received[0]?.selections).toHaveLength(1);

      const removed = await post(server.url, "/api/selections", {
        action: "remove",
        id: list[0]?.id,
      });
      expect(JSON.parse(removed.text)).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it("saves canvas drawings, includes them in prompts, and clears them", async () => {
    const root = await workspace();
    const received: { prompt: string }[] = [];
    const server = await startPreview({
      root,
      port: 0,
      onPrompt: (input) => {
        received.push(input);
      },
    });
    try {
      const added = await post(server.url, "/api/drawings", {
        action: "add",
        drawing: {
          slug: "button",
          frameName: "Button",
          frameFile: "src/Button.tsx",
          width: 320,
          height: 200,
          note: "Move this badge right",
          strokes: [
            {
              color: "#ef4444",
              width: 3,
              points: [
                { x: 10, y: 20 },
                { x: 40, y: 50 },
              ],
            },
          ],
        },
      });
      expect(added.status).toBe(200);
      const list = JSON.parse(added.text) as { id: string; note?: string }[];
      expect(list).toHaveLength(1);
      expect(list[0]?.note).toBe("Move this badge right");

      const got = await fetch(new URL("/api/drawings?slug=button", server.url));
      expect(got.status).toBe(200);
      expect(await got.json()).toHaveLength(1);

      const asked = await post(server.url, "/api/prompt", { prompt: "Adjust per my sketch" });
      expect(asked.status).toBe(202);
      await new Promise((r) => setTimeout(r, 20));
      expect(received[0]?.prompt).toContain("<canvas_drawings>");
      expect(received[0]?.prompt).toContain("Move this badge right");

      const cleared = await fetch(new URL("/api/drawings?slug=button", server.url), {
        method: "DELETE",
      });
      expect(cleared.status).toBe(200);
      expect(await cleared.json()).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it("offers agents, stop and undo to the preview page only", async () => {
    const root = await workspace();
    const calls: unknown[] = [];
    const offer = { agents: [{ id: "a", name: "A" }], models: [], efforts: [], customModel: true };
    const server = await startPreview({
      root,
      port: 0,
      onPrompt: () => {},
      agents: {
        describe: async (id) => ({ ...offer, ...(id ? { shown: id } : {}) }),
        select: async (selection) => {
          if (selection.agent !== "a") throw new Error("That agent isn't installed.");
          calls.push(selection);
          return { ...offer, active: selection.agent };
        },
        async fetchModels(input) {
          calls.push({ fetchModels: input });
          return { models: [{ id: "gpt-test", name: "GPT Test (gpt-test)" }] };
        },
        async login(input) {
          calls.push({ login: input });
          return {
            ...offer,
            active: "diatomic",
            auth: { provider: input.provider, source: "saved", providers: [] },
          };
        },
        async logout(provider) {
          calls.push({ logout: provider ?? null });
          return {
            ...offer,
            auth: { source: "none", providers: [] },
          };
        },
      },
      onStop: () => calls.push("stop"),
      onUndo: async (id) => {
        calls.push(id);
        return { restored: ["a.txt"], skipped: [] };
      },
    });
    try {
      const list = await fetch(new URL("/api/agents?agent=a", server.url));
      expect(await list.json()).toMatchObject({ shown: "a", agents: [{ id: "a" }] });
      const elsewhere = await fetch(new URL("/api/agents", server.url), {
        headers: { origin: "http://example.com" },
      });
      expect(elsewhere.status).toBe(403);
      const modelsElsewhere = await fetch(new URL("/api/agents/models", server.url), {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://example.com" },
        body: JSON.stringify({ provider: "openai", apiKey: "test-key" }),
      });
      expect(modelsElsewhere.status).toBe(403);
      const modelsRes = await post(server.url, "/api/agents/models", {
        provider: "openai",
        apiKey: " test-key ",
      });
      expect(modelsRes.status).toBe(200);
      expect(JSON.parse(modelsRes.text)).toEqual({
        models: [{ id: "gpt-test", name: "GPT Test (gpt-test)" }],
      });
      const loginElsewhere = await fetch(new URL("/api/agents/login", server.url), {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://example.com" },
        body: JSON.stringify({ provider: "openai", apiKey: "test-key" }),
      });
      expect(loginElsewhere.status).toBe(403);
      const loginRes = await post(server.url, "/api/agents/login", {
        provider: "openai",
        apiKey: " test-key ",
      });
      expect(loginRes.status).toBe(200);
      expect(JSON.parse(loginRes.text)).toMatchObject({
        active: "diatomic",
        auth: { provider: "openai", source: "saved" },
      });
      const logoutRes = await post(server.url, "/api/agents/logout", {});
      expect(logoutRes.status).toBe(200);
      expect(JSON.parse(logoutRes.text)).toMatchObject({ auth: { source: "none" } });
      await post(server.url, "/api/agents", { agent: "a", model: " m ", effort: "" });
      await post(server.url, "/api/prompt/stop", {});
      const undo = await post(server.url, "/api/prompt/undo", { id: "c1" });
      expect(JSON.parse(undo.text)).toEqual({ restored: ["a.txt"], skipped: [] });
      expect(calls).toEqual([
        { fetchModels: { provider: "openai", apiKey: "test-key" } },
        { login: { provider: "openai", apiKey: "test-key" } },
        { logout: null },
        { agent: "a", model: "m", effort: "" },
        "stop",
        "c1",
      ]);
      expect((await post(server.url, "/api/agents", { agent: "b" })).status).toBe(400);
      expect((await post(server.url, "/api/agents/login", {})).status).toBe(400);
      expect((await post(server.url, "/api/prompt/undo", {})).status).toBe(400);
    } finally {
      await server.close();
    }
  });

  it("serves the Brand page, infers/studies brand guidelines, and exports brand.md", async () => {
    const root = await workspace();
    const server = await startPreview({ root, port: 0, project: false });
    try {
      const page = await fetch(new URL("/brand", server.url));
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain('data-view="brand"');
      expect(html).toContain("Overall brand design");

      const inferred = await post(server.url, "/api/brand/infer", {});
      expect(inferred.status).toBe(200);
      const { brand } = JSON.parse(inferred.text);
      expect(brand.rules.length).toBeGreaterThanOrEqual(6);

      const mdRes = await fetch(new URL("/export/brand.md", server.url));
      expect(mdRes.status).toBe(200);
      expect(await mdRes.text()).toContain("Brand Guidelines");

      const studied = await post(server.url, "/api/brand/study", {
        name: "Acme",
        text: "# Acme\nPrimary brand color: #2563eb\nFont: Inter\nRadius: 10px",
      });
      expect(studied.status).toBe(200);
      expect(JSON.parse(studied.text).brand.name).toBe("Acme");
    } finally {
      await server.close();
    }
  });

  it("flags prototypes in its own sidebar section and shows recently modified frames at the top", async () => {
    const root = await workspace();
    await flagPrototype(root, {
      slug: "card",
      name: "Card",
      note: "Exploring compact card spacing",
    });
    expect(await loadPrototypes(root)).toHaveLength(1);

    const ws = await loadWorkspace(root);
    const html = renderGallery(ws, {
      recentEdits: [{ slug: "button", by: "agent" }],
    });
    expect(html).toContain('data-group="recent"');
    expect(html).toContain("Recently modified");
    expect(html).toContain('data-group="prototypes"');
    expect(html).toContain("Prototypes");
    expect(html).toContain('data-prototype="true"');
    expect(html).toContain(
      '<span class="tag proto" title="Exploring compact card spacing">Prototype</span>',
    );
    // Recently modified comes before Prototypes, which comes before Components.
    expect(html.indexOf('data-group="recent"')).toBeLessThan(
      html.indexOf('data-group="prototypes"'),
    );
    expect(html.indexOf('data-group="prototypes"')).toBeLessThan(
      html.indexOf('data-group="components"'),
    );

    const server = await startPreview({ root, port: 0, project: false });
    try {
      const flagged = await post(server.url, "/api/prototypes", {
        action: "flag",
        slug: "button",
        name: "Button",
      });
      expect(flagged.status).toBe(200);
      expect((JSON.parse(flagged.text) as Array<{ slug: string }>).map((p) => p.slug)).toContain(
        "button",
      );

      const unflagged = await post(server.url, "/api/prototypes", {
        action: "unflag",
        slug: "card",
      });
      expect(unflagged.status).toBe(200);
      expect(
        (JSON.parse(unflagged.text) as Array<{ slug: string }>).map((p) => p.slug),
      ).not.toContain("card");
    } finally {
      await server.close();
    }

    const removed = await unflagPrototype(root, "button");
    expect(removed.removed).toBe(true);
    expect(await loadPrototypes(root)).toEqual([]);
  });
});

describe("live components and motion", () => {
  it("renders live components by default and every state when expanded", async () => {
    const root = await workspace();
    let html = renderGallery(await loadWorkspace(root));
    expect(html).toContain('class="dt-button dt-button" data-intent="primary" data-size="sm"');
    expect(html).toContain("transition: background-color 150ms");
    expect(html).not.toContain(">Hover</th>");
    await saveLayout(root, { arrange: "grid", frames: {}, expanded: ["button"] });
    html = renderGallery(await loadWorkspace(root));
    expect(html).toContain(">Hover</th>");
    expect(html).toContain(
      'data-slug="button" data-name="Button" data-kind="button" data-expanded="true"',
    );
  });

  it("writes motion into component CSS and tokens", async () => {
    const spec = normalizeSpec({
      name: "Card",
      kind: "card",
      label: "Plan",
      motion: { duration: 240, easing: "ease-out", hoverLift: 4 },
    });
    const css = exportComponentCss(spec, tokensFor());
    expect(css).toContain("transform 240ms ease-out");
    expect(css).toContain("translateY(-4px)");
    expect(css).toContain("prefers-reduced-motion");
    const button = exportComponentCss(
      normalizeSpec({ name: "B", kind: "button", label: "x", states: ["default"] }),
      tokensFor({ motionDuration: 0 }),
    );
    expect(button).toContain(":active:not(:disabled) {\n  transform: scale(0.98)");
    expect(button).not.toContain("transition: background");
    const dtcg = exportDtcg(tokensFor()) as Record<string, Record<string, unknown>>;
    expect(dtcg.motion?.easing).toEqual({ $type: "cubicBezier", $value: [0.2, 0, 0, 1] });
    expect(() => tokensFor({ motionEasing: "ease; } body { color: red" })).toThrow(/easing/);
    expect(() =>
      normalizeSpec({ name: "B", kind: "button", label: "x", motion: { pressScale: 3 } }),
    ).toThrow(/pressScale/);
  });
});
